// Disposable web profile with two loopback-only peers. No real model, third-party
// MCP, desktop credentials or existing editor drafts enter this test.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { injectedEditingSkill } from './chat-workflow.mjs'
import { connectHarness } from './harness-ui.mjs'
import { startModel } from './loopback-model.mjs'

export const names = ['ore_find', 'ore_render', 'ore_blocked']
const instructions = 'ORE_UNTRUSTED_SERVICE_INSTRUCTIONS'
const proxy = 'openreel_mcp'

// Strictly count actual tools/call requests, including failed or malformed
// requests. Listing/test-connection traffic cannot satisfy a business outcome.
async function mockService() {
  const credential = 'Bearer ' + randomUUID()
  const state = { calls: [], initializations: 0, lists: 0, version: 1, failures: [] }
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/mcp') return res.writeHead(405).end()
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const { id, method, params } = JSON.parse(Buffer.concat(chunks))
      if (method === 'tools/call') state.calls.push([params.name, params.arguments?.query])
      if (req.headers.authorization !== credential) {
        state.failures.push('missing credential')
        return res.writeHead(401).end()
      }
      const respond = value => res.writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ jsonrpc: '2.0', id, ...value }))
      if (method === 'initialize') {
        state.initializations++
        return respond({ result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} },
          serverInfo: { name: 'ore_fixture', version: '1.0' }, instructions } })
      }
      if (method.startsWith('notifications/')) return res.writeHead(202).end()
      if (method === 'ping') return respond({ result: {} })
      if (method === 'tools/list') {
        state.lists++
        return respond({ result: { tools: names.map(name => ({
          name, description: name + ' definition v' + (name === names[0] ? state.version : 1),
          inputSchema: { type: 'object', properties: { query: { type: 'string' } },
            required: ['query'], additionalProperties: false },
          annotations: { readOnlyHint: true },
        })) } })
      }
      if (method === 'tools/call') {
        assert.ok(names.includes(params.name))
        assert.deepEqual(Object.keys(params.arguments), ['query'])
        return respond({ result: { content: [{ type: 'text', text: 'fixture-result-' + params.arguments.query }] } })
      }
      return respond({ error: { code: -32601, message: 'Unknown method' } })
    } catch (error) {
      state.failures.push(error.name)
      res.writeHead(400).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    credential, state, url: 'http://127.0.0.1:' + server.address().port + '/mcp',
    async close() {
      const done = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await done
    },
  }
}

function assistant(service) {
  let task
  let number = 0
  const observations = []
  const next = (prompt, options = {}) => {
    const token = 'Probe' + (++number) + 'x'
    task = { ...options, token, message: token + ' ' + prompt, answer: 'Done' + token }
    return task
  }
  function scenario(request, turns, fail) {
    if (!task || !turns.some(b => b.type === 'text' && b.text.includes(task.token))) return
    const done = { type: 'text', text: task.answer }
    try {
      const requestText = JSON.stringify(request)
      assert.ok(!requestText.includes(service.url) && !requestText.includes(service.credential.slice(7)),
        'A private connection field reached the model')
      assert.ok(!requestText.includes('<!--openreel:'), 'An editor activation receipt reached the model')
      assert.ok(!requestText.includes('mcp-transport-server.mjs'), 'A private command argument reached the model')
      const declarations = JSON.stringify([request.system, request.tools])
      assert.ok(!declarations.includes(instructions), 'Private server instructions reached the global system prompt')
      assert.ok(!declarations.includes('NEVER_PUBLISH_STDIO_INSTRUCTIONS'), 'stdio instructions escaped their scope')
      assert.ok(!request.tools.some(t => names.some(name => t.name.includes(name))), 'Raw MCP tools escaped their scope')
      if (!task.started) {
        task.started = true
        const visible = request.tools.some(t => t.name === proxy)
        observations.push({ token: task.token, visible, operation: task.input?.operation ?? task.input?.action ?? 'none' })
        assert.equal(visible, task.visible, 'Unexpected dedicated tool visibility')
        if (task.expert) injectedEditingSkill(turns, task.token)
        if (!task.input) return done
        if (!task.force) assert.ok(request.tools.some(t => t.name === task.name), 'Requested tool was not declared')
        task.id = 'mcp_fixture_' + task.token
        return { type: 'tool_use', name: task.name, id: task.id, input: task.input }
      }
      if (!task.id || task.finished) return done
      const block = turns.findLast(b => b.type === 'tool_result' && b.tool_use_id === task.id)
      assert.ok(block, 'Missing tool result')
      const raw = typeof block.content === 'string' ? block.content :
        block.content.filter(b => b.type === 'text').map(b => b.text).join('')
      task.failed = Boolean(block.is_error)
      task.finished = true
      if (!task.failed) {
        try { task.result = JSON.parse(raw) } catch { task.result = raw }
      }
      return done
    } catch (error) {
      task.error = error
      return fail('Fixture assertion in ' + task.token)
    }
  }
  return { scenario, next, observations }
}

async function webUrl(server) {
  return new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(new Error('Disposable Harness startup timed out')), 45000)
    server.once('exit', () => { clearTimeout(timer); fail(new Error('Disposable Harness exited')) })
    for (const stream of [server.stdout, server.stderr]) {
      createInterface({ input: stream }).on('line', line => {
        const url = line.match(/http:\/\/127\.0\.0\.1:\d+\S*/)?.[0]
        if (url) { clearTimeout(timer); ok(new URL(url)) }
      })
    }
  })
}

export async function withMcpHarness(directory, exercise) {
  const root = resolve(process.env.DSH_RUNTIME_ROOT)
  const cli = join(root, 'node_modules/@deepseek-ai/dsh/lib/bin.js')
  const home = await mkdtemp(join(tmpdir(), 'openreel-mcp-'))
  const cwd = join(home, 'fixtures')
  const env = { HOME: home, DSH_HOME: join(home, 'dsh'), PATH: process.env.PATH, LANG: 'zh_CN.UTF-8' }
  await mkdir(cwd)
  const run = (...args) => execFileSync(process.execPath, [cli, ...args], { cwd, env, stdio: 'pipe' })
  let service, model, server, browser
  const errors = []
  async function stop() {
    await browser?.close()
    browser = undefined
    if (server && server.exitCode === null && !server.signalCode) {
      const done = once(server, 'exit')
      server.kill('SIGTERM')
      await done
    }
  }
  async function launch() {
    server = spawn(process.execPath, [cli, 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'],
      { cwd, env: { ...env, ...model.env }, stdio: ['ignore', 'pipe', 'pipe'] })
    const origin = await webUrl(server)
    return connectHarness(origin, home, errors, context => { browser = context })
  }
  try {
    run('web', '--help')
    run('plugin', '--profile', 'web', 'add', directory)
    service = await mockService()
    const peer = assistant(service)
    model = await startModel(undefined, peer.scenario)
    let ui = await launch()
    const restart = async () => {
      await stop()
      ui = await launch()
      return ui
    }
    let reply
    const send = async (prompt, options) => {
      const { page, composer } = ui
      const task = peer.next(prompt, options)
      await composer.click()
      await page.keyboard.press('End')
      await page.keyboard.insertText(' ' + task.message)
      await page.keyboard.press('Enter')
      reply = page.getByText(task.answer, { exact: true })
      await reply.or(page.getByText(/OpenReel E2E failed:/))
        .last().waitFor({ timeout: 40000 })
      if (task.error) throw task.error
      assert.equal(model.error, undefined)
      assert.equal(task.started, true)
      if (task.input) {
        assert.equal(task.finished, true)
        assert.equal(task.failed, Boolean(task.reject), 'Unexpected tool outcome in ' + task.token)
      }
      return task.result
    }
    const report = await exercise({ ...ui, send, lastReply: () => reply, service, proxy, restart })
    assert.deepEqual(service.state.failures, [])
    assert.deepEqual(errors, [])
    assert.equal(model.error, undefined)
    return { ...report, observations: peer.observations, calls: service.state.calls }
  } finally {
    await stop()
    await model?.close()
    await service?.close()
    await rm(home, { recursive: true, force: true })
  }
}
