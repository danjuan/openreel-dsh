// DSH_RUNTIME_ROOT=<isolated runtime> OPENREEL_PACKAGE=<unpacked plugin>
// node test/accept-mcp.mjs [path/to/identical.tgz]
// Two fresh profiles exercise the same named operations from real controls
// and model tool calls. Neither path can provide its own approval.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, digest, inspectArchive } from '../scripts/harness-package.mjs'
import { names, withMcpHarness } from './accept-mcp-fixture.mjs'

const directory = resolve(process.env.OPENREEL_PACKAGE || 'dist')
const pack = describe(directory)
const archive = process.argv[2] ? inspectArchive(resolve(process.argv[2])) : undefined
if (archive) assert.equal(archive.tree, pack.tree)
const output = resolve(process.env.OPENREEL_ACCEPT_DIR || 'output/acceptance/final', 'mcp')
mkdirSync(output, { recursive: true })
const path = join(output, 'results.json')
const expectedOperations = ['add','cancel','close','edit','enable','exit','list','open','permission','refresh','remove','test']
  .map(name => 'mcp.' + name)
const report = {
  status: 'incomplete', tree: pack.tree, archive: archive?.hash,
  client: digest(readFileSync(join(directory, 'client.js'))),
  host: digest(readFileSync(join(directory, 'host.js'))),
  runtime: JSON.parse(readFileSync(resolve(process.env.DSH_RUNTIME_ROOT,
    'node_modules/@deepseek-ai/dsh/package.json'))).version,
  model: 'loopback', service: 'loopback',
}
const save = () => writeFileSync(path, JSON.stringify(report, null, 2) + '\n')
save()

async function exercise(source, { editor, frame, page, composer, selectExpert, send, lastReply, service, proxy, restart }) {
  const manual = source === 'manual'
  const seen = new Set()
  const active = value => editor.locator('[data-testid="mcp-open"][data-mcp-active="' + value + '"]').waitFor()
  const control = id => editor.getByTestId('mcp-' + id)
  let row = control('service')
  async function capture(name) {
    // Only save public management rows and synthetic approval arguments.
    const dialog = control('dialog')
    assert.equal(await dialog.locator('input,textarea').count(), 0)
    const content = await dialog.innerText()
    assert.ok(!content.includes(service.url) && !content.includes(service.credential.slice(7)))
    // The global editor theme used to draw dialog titles in white on white.
    const contrasts = await dialog.evaluate(root => {
      const context = root.ownerDocument.createElement('canvas').getContext('2d')
      function luminance(color) {
        context.fillStyle = color
        context.fillRect(0, 0, 1, 1)
        const [r,g,b] = Array.from(context.getImageData(0, 0, 1, 1).data, c => {
          const x = c / 255
          return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
        })
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
      }
      return Array.from(root.querySelectorAll('h2,h3'), title => {
        const fg = luminance(getComputedStyle(title).color)
        const bg = luminance(getComputedStyle(title.closest('article') ?? root).backgroundColor)
        return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)
      })
    })
    assert.ok(contrasts.length >= 2 && contrasts.every(c => c >= 4.5), 'Unreadable MCP dialog title')
    await dialog.screenshot({ path:join(output, source + '-' + name + '.png') })
  }
  const tool = name => row.locator('[data-tool="' + name + '"]').getByTestId('mcp-permission')
  const revision = () => editor.locator('[data-pi-draft-revision="0"][data-pi-draft-dirty="false"]').waitFor()
  const inspect = (operation, query, visible = true) => send('检查可用功能', {
    name: 'openreel', input: { action: 'inspect', operation, query }, visible,
  })
  const business = (input, options = {}) => send('查询剪辑服务', { name: proxy, input, visible: true, ...options })
  const hidden = async input => {
    const count = service.state.calls.length
    await business(input, { visible: false, reject: true, force: true })
    assert.equal(service.state.calls.length, count)
  }
  let serviceId
  async function operate(op, params = {}) {
    const operation = 'mcp.' + op
    seen.add(operation)
    if (manual) {
      if (op === 'permission') await tool(params.tool).selectOption(params.permission)
      else await control(op).click()
      return
    }
    const input = { action: 'operate', operation, expectedRevision: 0, params }
    const result = await send('管理剪辑服务', { name: 'openreel', input, visible: true })
    assert.deepEqual([result.operation, result.revision, result.status], [operation, 0, 'view'])
    const { mcp } = result
    assert.equal(mcp.active, op !== 'exit')
    assert.equal(mcp.awaitingUser, ['add','edit','test','enable','refresh','permission','remove'].includes(op))
    return mcp
  }
  async function confirm(op, params = {}) {
    const count = service.state.calls.length
    await operate(op, { serviceId, ...params })
    await control('confirm').click()
    await control('confirm').waitFor({ state:'hidden' })
    await control('success').waitFor()
    assert.equal(service.state.calls.length, count)
    await revision()
  }
  async function list() {
    const state = await operate('list')
    await control('success').waitFor()
    await row.waitFor()
    const permissions = await row.getByTestId('mcp-tool').evaluateAll(els => els.map(el =>
      [el.dataset.tool, el.querySelector('select').value]).sort())
    const result = { enabled: await row.getAttribute('data-enabled') === 'true', permissions }
    if (!manual) {
      assert.equal(state.services.length, 1)
      const [item] = state.services
      if (serviceId) assert.equal(item.id, serviceId)
      else serviceId = item.id
      assert.equal(item.enabled, result.enabled)
      assert.deepEqual(item.tools.map(t => [t.name,t.permission]).sort(), permissions)
    }
    return result
  }

  const stages = {}
  function phase(value) {
    report.phase = source + '/' + value
    console.log(report.phase)
  }
  phase('ordinary')
  await composer.waitFor()
  await hidden({ action:'list' })
  await selectExpert()
  await active(false)
  await composer.click()
  await page.keyboard.press('Meta+a')
  await page.keyboard.press('Backspace')
  await composer.press('End')
  assert.ok(!(await composer.textContent()).includes('剪辑专家'))
  await send('仅粘贴 @[剪辑专家](dsh-plugin:dsh-plugin-openreel)', { visible:false })
  await active(false)
  assert.deepEqual((await inspect('operations','mcp.',false)).entries, [])

  phase('expert')
  await selectExpert()
  const before = await send('读取剪辑草稿', { name:'openreel', input:{ action:'read' }, visible:true, expert:true })
  assert.equal(before.revision, 0)
  await active(true)
  assert.deepEqual((await inspect('operations','mcp.')).entries.map(e => e.operation).sort(), expectedOperations)
  await operate('open')
  await control('add').waitFor()
  await operate('add')
  await control('name').waitFor()
  await operate('cancel')
  await control('name').waitFor({ state:'hidden' })
  assert.equal(await row.count(), 0)
  assert.equal(service.state.initializations, 0)
  stages.cancelled = true

  // Entering values transfers the form to its owner. Exercise native validity
  // messages separately from cancelling an untouched Agent proposal.
  await operate('add')
  await control('save').click()
  const validation = id => control(id).evaluate(field => field.validationMessage)
  assert.equal(await validation('name'), '请填写服务名称。')
  await control('name').fill('Example')
  await control('url').fill('invalid')
  await control('probe').click()
  assert.equal(await validation('name'), '')
  assert.equal(await validation('url'), '请填写有效的服务地址。')
  await control('transport').selectOption('stdio')
  await control('save').click()
  assert.equal(await validation('command'), '请填写启动命令。')
  if (!manual) {
    await send('取消服务配置', { name: 'openreel', visible: true, reject: true,
      input: { action: 'operate', operation: 'mcp.cancel', expectedRevision: 0, params: {} } })
    assert.equal(await control('name').inputValue(), 'Example')
  }
  await control('cancel').click()
  await control('name').waitFor({ state:'hidden' })
  assert.equal(service.state.initializations, 0)

  phase('add')
  await operate('add')
  await control('name').fill('PrivateStock')
  assert.equal(await control('transport').inputValue(), 'streamable-http')
  await control('url').fill(service.url)
  await control('credential').fill(service.credential)
  assert.deepEqual((await inspect('controls', 'mcp-credential')).entries, [])
  await control('save').click()
  await row.getByText('PrivateStock', { exact:true }).waitFor()
  stages.added = await list()
  assert.equal(stages.added.enabled, false)
  await operate('edit', { serviceId })
  assert.equal(await control('credential').inputValue(), '')
  await control('name').fill('ExpertStock')
  await control('save').click()
  await row.getByText('ExpertStock', { exact:true }).waitFor()
  stages.name = 'ExpertStock'
  phase('connect')
  const count = service.state.lists
  await confirm('test')
  assert.ok(service.state.lists > count)
  await confirm('enable', { enabled:true })
  stages.initial = await list()
  assert.deepEqual(stages.initial, { enabled:true, permissions:names.map(name => [name,'ask']).sort() })
  await confirm('permission', { tool:names[0], permission:'auto' })
  await confirm('permission', { tool:names[2], permission:'deny' })
  stages.configured = await list()
  assert.deepEqual(stages.configured.permissions, [[names[0],'auto'],[names[1],'ask'],[names[2],'deny']].sort())
  await capture('permissions')
  await operate('close')
  await row.waitFor({ state:'hidden' })
  phase('calls')
  const catalog = async () => {
    const result = await business({ action:'list' })
    assert.equal(result.services.length, 1)
    const [entry] = result.services
    assert.equal(entry.name, 'ExpertStock')
    assert.deepEqual(entry.tools.map(t => t.name).sort(), names.slice(0,2).sort())
    assert.ok(entry.tools.every(t => t.inputSchema.required.includes('query')))
    assert.ok(!JSON.stringify(result).includes(names[2]))
    if (serviceId) assert.equal(entry.id, serviceId)
    serviceId = entry.id
  }
  await catalog()
  const request = (tool, query) => ({ action:'call', serviceId, tool, args:{ query } })
  const auto = request(names[0], 'ocean')
  assert.ok(JSON.stringify(await business(auto)).includes('fixture-result-ocean'))
  const firstCalls = [[names[0], 'ocean']]
  assert.deepEqual(service.state.calls, firstCalls)
  await business(request(names[2],'blocked'), { reject:true })
  assert.deepEqual(service.state.calls, firstCalls)
  for (const allow of [false,true]) {
    const query = allow ? 'sunset' : 'cancelled'
    const [result] = await Promise.all([
      business(request(names[1],query), { reject:!allow }),
      (async () => {
        const button = control(allow ? 'approve' : 'reject')
        await button.waitFor()
        assert.deepEqual(service.state.calls, firstCalls)
        assert.deepEqual(JSON.parse(await control('dialog').locator('pre').innerText()), { query })
        if (allow) await capture('approval')
        await button.click()
        await button.waitFor({ state:'hidden' })
      })(),
    ])
    if (allow) assert.ok(JSON.stringify(result).includes('fixture-result-sunset'))
    else assert.deepEqual(service.state.calls, firstCalls)
  }
  const calls = [...firstCalls,[names[1],'sunset']]
  assert.deepEqual(service.state.calls, calls)

  phase('visibility')
  await page.getByRole('button', { name:'收起右侧边栏' }).click()
  await page.getByRole('button', { name:'打开右侧边栏' }).waitFor()
  await hidden(auto)
  await page.getByRole('button', { name:'打开右侧边栏' }).click()
  await active(true)
  await catalog()
  // A click can return before DSH replaces the old conversation's composer.
  // Session titles are identical after the first response, so also verify
  // the unique reply in each transcript on both sides of the switch.
  const expertReply = lastReply()
  const previousSession = page.getByRole('treeitem', { selected:false }).filter({ hasText:'Test session' })
  await page.getByRole('button', { name:'新建会话', exact:true }).first().click()
  await previousSession.waitFor()
  await expertReply.waitFor({ state:'hidden' })
  await hidden(auto)
  const otherReply = lastReply()
  await previousSession.click()
  await otherReply.waitFor({ state:'hidden' })
  await expertReply.waitFor()
  await active(true)
  await catalog()
  await page.getByRole('tab', { name:/视频剪辑/ }).getByRole('button', { name:'关闭' }).click()
  await frame.waitFor({ state:'detached' })
  await hidden(auto)
  await selectExpert()
  await active(false)
  await send('继续剪辑', { visible:true, expert:true })
  await active(true)
  await catalog()
  assert.deepEqual(service.state.calls, calls)
  stages.lifecycle = ['paused','resumed','other-session','returned','closed','reopened']

  phase('restart')
  const fresh = await restart()
  editor = fresh.editor
  row = control('service')
  await fresh.composer.waitFor()
  await hidden(auto)
  await fresh.selectExpert()
  await active(false)
  await send('重启后继续剪辑', { visible:true, expert:true })
  await active(true)
  await catalog()
  assert.deepEqual(service.state.calls, calls)
  stages.lifecycle.push('restarted','reauthorized')

  phase('changed')
  await operate('open')
  assert.deepEqual(await list(), stages.configured)
  service.state.version++
  const previous = service.state.lists
  await confirm('refresh')
  assert.ok(service.state.lists > previous)
  stages.refreshed = await list()
  assert.deepEqual(stages.refreshed.permissions, [[names[0],'ask'],[names[1],'ask'],[names[2],'deny']].sort())
  await confirm('enable', { enabled:false })
  stages.disabled = await list()
  assert.equal(stages.disabled.enabled, false)
  await business(auto, { reject:true })
  assert.deepEqual(service.state.calls, calls)
  await confirm('remove')
  await row.waitFor({ state:'hidden' })
  assert.deepEqual((await business({ action:'list' })).services, [])
  stages.removed = true

  // The approved executable is a synthetic stdio fixture. A cancelled launch
  // must leave the list empty. Its two tools arrive on different MCP pages.
  phase('stdio')
  serviceId = undefined
  await operate('add')
  await control('name').fill('LocalStudio')
  await control('transport').selectOption('stdio')
  await control('command').fill(process.execPath)
  await control('args').fill(JSON.stringify([resolve('test/mcp-transport-server.mjs')]))
  await control('secret-key').fill('PRIVATE_CREDENTIAL')
  await control('credential').fill(service.credential)
  await control('save').click()
  assert.match(await control('dialog').locator('pre').innerText(), /mcp-transport-server\.mjs/)
  await control('cancel').click()
  assert.equal(await row.count(), 0)
  await control('save').click()
  await control('confirm').click()
  await row.getByText('LocalStudio', { exact:true }).waitFor()
  const local = await list()
  assert.deepEqual(local, { enabled:false, permissions:[['search','ask'],['second','ask']] })
  await confirm('enable', { enabled:true })
  await operate('close')
  const localCatalog = await business({ action:'list' })
  assert.equal(localCatalog.services.length, 1)
  const [studio] = localCatalog.services
  assert.equal(studio.name, 'LocalStudio')
  assert.deepEqual(studio.tools.map(t => t.name).sort(), ['search','second'])
  const localRequest = {action:'call',serviceId:studio.id,tool:'search',args:{query:'coast'}}
  const [response] = await Promise.all([business(localRequest), control('approve').click()])
  assert.deepEqual(response.structuredContent, { count:1, ephemeral:true })
  assert.equal(response.content[0].text, 'coast')
  stages.stdio = response.structuredContent
  await operate('exit')
  await active(false)
  await hidden(localRequest)
  await hidden(auto)
  await revision()
  assert.deepEqual(service.state.calls, calls)
  assert.deepEqual([...seen].sort(), expectedOperations)
  stages.exited = true
  return { stages, operations:[...seen].sort() }
}

try {
  for (const source of ['manual', 'agent']) {
    report[source] = await withMcpHarness(directory, session => exercise(source, session))
  }
  assert.deepEqual(report.manual.stages, report.agent.stages)
  assert.deepEqual(report.manual.calls, report.agent.calls)
  assert.equal(describe(directory).tree, pack.tree)
  delete report.phase
  report.status = 'passed'
  console.log('Private MCP packaged chat and UI checks passed:', expectedOperations.length)
} catch (error) {
  // Never log DSH requests, the profile, server addresses or credentials.
  const at = error.stack?.split('\n').filter(s => /accept-mcp.*mjs:\d+/.test(s)).slice(0,4)
  console.error('MCP acceptance failed', report.phase, error.name, at)
  if (error.name === 'AssertionError') console.error(String(error.message).split('\n')[0].replace(/https?:\/\/\S+/g, '[URL]'))
  process.exitCode = 1
} finally {
  save()
}
