import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { createMcpStore } from '../src/host/mcp-store.js'
import { createMcp } from '../src/host/mcp.js'
import { createExpertReferences } from '../src/client/mcp.js'
import { validateRequest } from '../src/edits/request.js'
import { validateMcpRequest } from '../src/host/mcp-policy.js'

const chip = '@[剪辑专家](dsh-plugin:dsh-plugin-openreel)'
const config = {
  type: 'streamable-http',
  name: 'Demo',
  url: 'https://example.invalid/mcp',
  secret: 'Bearer test-only',
}
const peer = { principal: { kind: 'owner' } }
const owner = (text, kind = 'user') => ({
  role: 'user',
  id: randomUUID(),
  source: { kind, rpcId: randomUUID() },
  content: [{ type: 'text', text }],
})
function fixture(t) {
  const records = new Map(),
    events = new Map(),
    registries = new Map()
  const credentials = {
    readRecord: async (key) => structuredClone(records.get(key)),
    modifyRecord: async (key, fn) => {
      const value = await fn(structuredClone(records.get(key)))
      records.set(key, value)
      return value
    },
  }
  const store = createMcpStore(credentials, 'test-profile')
  const server = { calls: [], closed: 0, description: 'initial', onChange: () => {}, fail: false }
  const transport = {
    validate() {},
    async connect(target, { onChange }) {
      if (server.fail) throw new Error(config.secret)
      assert.deepEqual(target.headers, { Authorization: config.secret })
      server.onChange = onChange
      return {
        tools: [{ name: 'lookup', description: server.description, inputSchema: { type: 'object' } }],
        async call(tool, args, signal) {
          server.calls.push([tool, args])
          if (args.slow) await delay(5000, undefined, { signal })
          return {
            content: [
              { type: 'text', text: 'ok' },
              { type: 'audio', data: 'never forward' },
            ],
          }
        },
        async close() {
          server.closed++
        },
      }
    },
  }
  const ctx = { on: (name, fn) => events.set(name, fn), tools: { include() {} } }
  const scope = (_, agent) => ({
    ctx: {
      get: () => ({
        include(registry) {
          registries.set(agent, registry)
          return () => registries.delete(agent)
        },
      }),
    },
    async dispose() {},
  })
  const workspaces = new Map([
    ['A', 'one'],
    ['B', 'two'],
  ])
  const host = createMcp(ctx, (id) => ({ workspaceId: workspaces.get(id) }), { store, transport, scope })
  t.after(() => host.dispose())
  function panel(id, connection = peer) {
    const agent = { session: { id, header: {} } }
    const view = {
      sessionId: id,
      workspaceId: workspaces.get(id),
      panelId: randomUUID(),
      viewId: randomUUID(),
    }
    const send = (op, params = {}, signal = new AbortController().signal) =>
      host.handle({ ...view, ...params, op }, signal, connection)
    const get = () => registries.get(agent)?.get('openreel_mcp', agent)
    const invoke = (request, tool = get(), who = agent) =>
      tool.execute(request, { agent: who, signal: AbortSignal.timeout(5000) })
    const claim = (message, admit = true) => {
      const payload = { agent, message }
      events.get('agent/inbox/inserted')(payload)
      events.get('agent/inbox/claimed')(payload)
      return host.beforeStep(
        { agent, messages: [message] },
        admit ? { kind: 'enter', messages: [message] } : { kind: 'reject' },
      )
    }
    const activate = async () => {
      const refs = createExpertReferences()
      refs.bind(id, { signal: new AbortController().signal, prepare: () => send('prepare') })
      const ref = refs.pick(id, chip)
      assert.equal(refs.codec.clipboardText(ref), chip)
      const text = await refs.codec.serialize(ref, AbortSignal.timeout(2000))
      assert.notEqual(text, chip)
      assert.equal(await refs.codec.serialize(ref, AbortSignal.timeout(2000)), chip)
      assert.equal(claim(owner(text)).messages[0].content[0].text, chip)
      assert.equal((await send('state')).active, true)
      return text
    }
    return { agent, send, view, claim, get, invoke, activate }
  }
  return { panel, store, records, credentials, registries, server, workspaces, host }
}
async function setup(t) {
  const f = fixture(t),
    a = f.panel('A')
  await a.send('attach')
  const state = await a.send('save', { version: 0, config })
  assert.ok(!JSON.stringify(state).includes(config.secret))
  assert.equal(state.services[0].enabled, false)
  const serviceId = state.services[0].id
  const enabled = await a.send('enable', { version: 1, serviceId, enabled: true })
  assert.equal(enabled.services[0].tools[0].permission, 'ask')
  await a.activate()
  const change = (permission, version = 2) =>
    a.send('permission', { version, serviceId, tool: 'lookup', permission })
  const request = { action: 'call', serviceId, tool: 'lookup', args: { query: 'sunset' } }
  return { ...f, a, change, request, serviceId }
}
test('MCP requires a live owner chip, a delivered message and the same visible editor', async (t) => {
  const { panel, registries, host, workspaces } = fixture(t)
  const a = panel('A'),
    b = panel('B')
  await a.send('attach')
  await b.send('attach')
  a.claim(owner(chip))
  a.claim(owner(chip, 'skill-invocation'))
  assert.equal(a.get(), undefined)
  const text = chip + '<!--openreel:' + (await a.send('prepare')) + '-->'
  a.claim(owner(text), false)
  a.claim(owner(text))
  assert.equal(a.get(), undefined)
  const guest = owner(chip + '<!--openreel:' + (await a.send('prepare')) + '-->')
  guest.source.principal = { kind: 'guest' }
  a.claim(guest)
  assert.equal(a.get(), undefined)
  const token = await a.activate()
  const tool = a.get()
  assert.equal(tool.name, 'openreel_mcp')
  const registry = registries.get(a.agent)
  for (const other of [
    undefined,
    b.agent,
    { session: { id: 'A', header: { origin: 'subagent' } } },
    { session: { id: 'A', header: { origin: 'side' } } },
  ]) {
    assert.deepEqual(registry.getAll(other), [])
    if (other) await assert.rejects(a.invoke({ action: 'list' }, tool, other))
  }
  a.claim(owner('more results'))
  assert.equal(host.authorized(a.agent), true)
  await a.send('pause')
  await assert.rejects(a.invoke({ action: 'list' }, tool))
  a.view.viewId = randomUUID()
  assert.equal((await a.send('attach')).active, true)
  await assert.rejects(a.invoke({ action: 'list' }, tool))
  await a.send('exit')
  a.claim(owner(token))
  assert.equal(a.get(), undefined)
  await a.activate()
  await a.send('close')
  assert.equal((await a.send('attach')).active, false)
  await a.activate()
  workspaces.set('A', 'two')
  assert.equal(a.get(), undefined)
  assert.equal(host.authorized(a.agent), false)
})
test('MCP rejects connection details or credentials in the public display name', async (t) => {
  const { panel, store } = fixture(t)
  const a = panel('A')
  await a.send('attach')
  for (const name of [config.url, config.secret, 'studio test-only', 'example.invalid']) {
    await assert.rejects(a.send('save', { version: 0, config: { ...config, name } }))
  }
  assert.deepEqual((await store.read()).services, [])
})
test('MCP revokes an active or suspended editor as soon as its DSH peer disconnects', async (t) => {
  const { panel, host } = fixture(t)
  for (const pause of [false, true]) {
    const controller = new AbortController()
    const a = panel('A', { ...peer, signal: controller.signal })
    await a.send('attach')
    await a.activate()
    const tool = a.get()
    if (pause) await a.send('pause')
    controller.abort()
    assert.equal(host.authorized(a.agent), false)
    assert.equal(a.get(), undefined)
    await assert.rejects(a.invoke({ action: 'list' }, tool))
    await assert.rejects(a.send('attach'))
    const b = panel('A')
    assert.equal((await b.send('attach')).active, false)
    await b.send('close')
  }
})
test('MCP grants share only the profile, rotate safely and reject stale service writes', async (t) => {
  const { a, panel, store, credentials, change, serviceId, server } = await setup(t)
  const b = panel('B')
  assert.equal((await b.send('attach')).services.length, 1)
  assert.equal(b.get(), undefined)
  assert.equal((await createMcpStore(credentials, 'other-profile').read()).services.length, 0)
  await change('auto')
  await assert.rejects(b.send('remove', { serviceId, version: 2 }))
  await assert.rejects(
    a.send('save', {
      version: 3,
      config: { ...config, id: serviceId, url: 'https://new.invalid/', secret: undefined },
    }),
  )
  await b.activate()
  assert.equal((await b.invoke({ action: 'list' })).services[0].tools[0].permission, 'auto')
  const stale = b.get()
  const disabled = await a.send('enable', { version: 3, serviceId, enabled: false })
  assert.equal(disabled.services[0].enabled, false)
  assert.deepEqual(await b.invoke({ action: 'list' }, stale), { services: [] })
  assert.ok(server.closed >= 3)
  await b.send('remove', { serviceId, version: 4 })
  assert.equal(JSON.stringify(await store.read()).includes(config.secret), false)
})
async function approval(a) {
  for (let i = 0; i < 50; i++) {
    const state = await a.send('state')
    if (state.approval) return state.approval
    await delay(2)
  }
  assert.fail('Missing MCP review')
}
test('MCP confirmation is one-shot and scoped to the connection, tool definition and editor', async (t) => {
  const { a, request, server, change } = await setup(t)
  for (const allow of [false, true]) {
    const task = a.invoke(request)
    const { id, args } = await approval(a)
    assert.deepEqual(args, request.args)
    assert.equal(server.calls.length, 0)
    await a.send('review', { id, allow })
    await assert.rejects(a.send('review', { id, allow: true }))
    if (allow) assert.deepEqual((await task).content, [{ type: 'text', text: 'ok' }])
    else await assert.rejects(task)
  }
  assert.equal(server.calls.length, 1)
  const pending = a.invoke(request)
  const old = await approval(a)
  server.onChange()
  await assert.rejects(pending)
  await assert.rejects(a.send('review', { id: old.id, allow: true }))
  const late = a.invoke(request)
  await approval(a)
  await change('deny')
  await assert.rejects(late)
  await assert.rejects(a.invoke(request))
  assert.deepEqual(await a.invoke({ action: 'list' }), { services: [] })
  assert.equal(server.calls.length, 1)
})
test('MCP never replays a paused request or preserves auto after a changed definition', async (t) => {
  const { a, request, server, change, serviceId } = await setup(t)
  await change('auto')
  const slow = a.invoke({ ...request, args: { slow: true } })
  const cancelled = assert.rejects(slow)
  await delay(10)
  await a.send('pause')
  await cancelled
  a.view.viewId = randomUUID()
  await a.send('attach')
  assert.equal(server.calls.length, 1)
  server.description = 'changed'
  const updated = await a.send('refresh', { version: 3, serviceId })
  assert.equal(updated.services[0].tools[0].permission, 'ask')
  await change('deny', 4)
  server.description = 'next'
  const denied = await a.send('refresh', { version: 5, serviceId })
  assert.equal(denied.services[0].tools[0].permission, 'deny')
  server.fail = true
  await assert.rejects(
    a.send('refresh', { version: 6, serviceId }),
    (e) => !e.message.includes(config.secret),
  )
  assert.equal(server.calls.length, 1)
})
test('MCP calls and editor operations cannot supply destinations, local authority or approvals', () => {
  for (const value of [
    { url: 'test' },
    { path: 'test' },
    { api_key: 'abc' },
    { command: 'run' },
    { approved: true },
    { secret: 'value' },
    { key: 'https://example.invalid/' },
    { key: '/home/test' },
    { script: 'exec' },
    { filePath: 'relative' },
    { key: 'C:\\file' },
  ]) {
    assert.throws(() =>
      validateMcpRequest({ action: 'call', serviceId: 'fake', tool: 'tool', args: { nested: [value] } }),
    )
    assert.throws(() =>
      validateRequest({ action: 'operate', operation: 'mcp.add', expectedRevision: 0, params: value }),
    )
  }
})
