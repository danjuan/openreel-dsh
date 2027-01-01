import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createPlugin, packageName } from '../src/client/plugin.js'
import { readScope, serveEditor } from '../src/client/connection.js'
import { apply as applyHost } from '../src/host/index.js'

const requireWeb = createRequire(new URL('../editor/apps/web/package.json', import.meta.url))
const { JSDOM } = requireWeb('jsdom')
const React = requireWeb('react')
const { createRoot } = requireWeb('react-dom/client')

// Supply the external Cordis services. Requests cross the real host broker
// and client protocol. No account, model, network or project files are used.
function harness(t) {
  const disposers = []
  const state = { selected: 'blank', tabs: [], active: null, expanded: false, workspaceId: 'space' }
  const effect = callback => { disposers.push(callback()) }
  const sidebar = {
    mounted: { getSnapshot: () => state.selected },
    openTabs: { getSnapshot: () => state.tabs },
    openTab(kind) {
      const tab = { sessionId: state.selected, tabId: 'tab-' + state.tabs.length, kind }
      state.tabs.push(tab)
      this.focus(tab.tabId, { reveal: true })
    },
    focus(id, options) {
      state.active = id
      if (options?.reveal) state.expanded = true
    },
  }
  let handler
  applyHost({
    effect,
    on() {},
    connection: { rpc: { handle(channel, fn) { assert.equal(channel, '/openreel'); handler = fn } } },
    workspaceRegistry: { resolveBySession: () => ({ id: state.workspaceId }) },
    tools: { register(tool) { state.tool = tool } },
  })
  const connection = {
    state: { subscribe: () => () => {}, getSnapshot: () => 'connected' },
    rpc: {
      async call(channel, method, payload, signal) {
        assert.equal(channel, '/openreel')
        return handler(method, payload, signal, { principal: { kind: 'owner' } })
      },
    },
  }
  let labels
  const locale = {
    register(_ns, dictionaries) { labels = dictionaries.zh },
    getSnapshot: () => ({ active: 'zh' }),
    bind: () => key => labels[key],
  }
  const client = createPlugin(React, '<html></html>')
  client.apply({
    effect, get: key => key === 'connection' && connection, locale,
    sidebarRight: sidebar,
    sidebarRightTabs: { register(type) { state.type = type } },
    slots: {
      inject: (_slot, provide) => provide(),
      register(def, Tab) { assert.equal(def.key, packageName); state.Tab = Tab },
    },
    inputTriggers: { registerSource(source) { state.source = source } },
  })
  t.after(() => disposers.reverse().forEach(dispose => dispose?.()))
  const execute = (command, signal = new AbortController().signal) => state.tool.execute(command, {
    agent: { session: { id: state.selected } }, signal,
  })
  return { state, connection, execute, translate: locale.bind() }
}

test('picking the expert opens the current workbench before Send and reuses it across panes', async t => {
  const { state } = harness(t)
  const { source } = state
  const session = { sessionId: 'blank' }
  const signal = new AbortController().signal
  assert.equal(source.trigger, '@')
  assert.equal(state.type.keepMounted, true)
  assert.equal(state.type.guide[0].title(), '视频剪辑')
  for (const query of ['', 'OpenReel', '剪辑', '视频']) {
    const [candidate] = await source.candidates(session, { query, signal })
    assert.equal(candidate.label, '剪辑专家')
  }
  assert.deepEqual(await source.candidates(session, { query: 'file.ts', signal }), [])
  assert.deepEqual(await source.candidates(session, { query: '', signal: AbortSignal.abort() }), [])
  const [candidate] = await source.candidates(session, { query: '', signal })
  const pick = () => source.onPick({ action: 'pick', session, candidate })
  assert.equal(state.tabs.length, 0)
  const { insert } = pick()
  assert.equal(state.expanded, true)
  assert.equal(state.active, 'tab-0')
  assert.equal(insert.label, '剪辑专家')
  assert.equal(await source.codec.serialize(insert.ref), '@[剪辑专家](dsh-plugin:dsh-plugin-openreel)')
  state.tabs.push({ sessionId: 'blank', kind: 'files', tabId: 'other-pane' })
  state.active = 'other-pane'
  state.expanded = false
  pick()
  assert.equal(state.active, 'tab-0')
  assert.equal(state.expanded, true)
  assert.equal(state.tabs.length, 2)
  state.selected = 'another'
  assert.equal(pick(), undefined)
  assert.equal(source.openReference({ sessionId: 'another' }), true)
  assert.equal(state.tabs.length, 3)
  assert.equal(state.active, 'tab-2')
})

test('a retained React tab suspends dispatch without discarding in-progress edits', async t => {
  const { state, execute, translate } = harness(t)
  const dom = new JSDOM('<div id="mount"></div>', { url: 'https://example.test' })
  const { document } = dom.window
  Object.assign(globalThis, { window: dom.window, document, IS_REACT_ACT_ENVIRONMENT: true })
  const root = createRoot(document.getElementById('mount'))
  t.after(async () => {
    await React.act(() => root.unmount())
    dom.window.close()
    delete globalThis.document
    delete globalThis.window
    delete globalThis.IS_REACT_ACT_ENVIRONMENT
  })
  const lifetime = new AbortController()
  const render = visible => React.act(() => {
    root.render(React.createElement(state.Tab, {
      sessionId: 'blank',
      useTabInfo: () => ({ tab: { id: 'editor', visible, signal: lifetime.signal } }),
      t: translate,
    }))
  })
  await render(true)
  const frame = document.querySelector('iframe')
  const review = Promise.withResolvers()
  let draft
  const bridges = []
  frame.contentWindow.openReelDsh = {
    setMcpBridge(bridge) { bridges.push(bridge) },
    async init(scope) {
      assert.deepEqual(scope, { sessionId: 'blank', workspaceId: 'space', locale: 'zh-CN' })
      draft = { revision: 1, length: 10 }
    },
    async execute(command, { signal, isActive }) {
      assert.equal(await isActive(), true)
      if (command.action === 'read') return draft
      review.resolve(signal)
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    },
    dispose() { draft = undefined },
  }
  await React.act(() => { frame.dispatchEvent(new dom.window.Event('load')) })
  assert.equal(bridges.length, 1)
  draft.length = 5
  assert.equal((await execute({ action: 'read' })).length, 5)
  const confirmation = execute({ action: 'delete', expectedRevision: 1, clipId: 'A' })
  const declined = assert.rejects(confirmation, { code: 'openreel/closed' })
  const reviewSignal = await review.promise
  await render(false)
  assert.equal(bridges[0].signal.aborted, true)
  assert.equal(reviewSignal.aborted, true)
  await declined
  await render(true)
  assert.equal(frame, document.querySelector('iframe'))
  assert.equal((await execute({ action: 'read' })).length, 5)
  await render(false)
  state.workspaceId = 'unrelated'
  await render(true)
  assert.match(document.body.textContent, /工作区已切换/)
  assert.equal(bridges.length, 2)
  assert.equal(bridges[1].signal.aborted, true)
  assert.equal(draft.length, 5)

  // An actual iframe reload replaces the API. Storage failures cannot be
  // repaired by retrying the connection to an already rejected startup.
  frame.contentWindow.openReelDsh = {
    setMcpBridge(bridge) { bridges.push(bridge) },
    async init() { throw new Error('Invalid saved draft') },
    execute() { assert.fail('A failed editor must not receive calls') },
    dispose() {},
  }
  const warn = t.mock.method(console, 'warn', () => {})
  await React.act(() => { frame.dispatchEvent(new dom.window.Event('load')) })
  assert.equal(draft, undefined)
  assert.equal(bridges.length, 2)
  assert.match(document.body.textContent, /工作台无法加载/)
  assert.ok(warn.mock.calls.length)
  assert.equal(document.querySelector('button'), null)
})

test('reject wrong scopes and ignore replies after session cancellation', async () => {
  const abort = new AbortController()
  const reply = Promise.withResolvers()
  const connection = {
    state: { getSnapshot: () => 'connected' },
    rpc: { call: async (_channel, method, payload) => {
      if (method === 'scope') return { ok: true, value: { sessionId: 'X', workspaceId: 'Y' } }
      if (payload.op === 'close') return { ok: true, value: true }
      return reply.promise
    } },
  }
  await assert.rejects(readScope(connection, 'wrong', abort.signal), /Invalid OpenReel session/)
  const scope = await readScope(connection, 'X', abort.signal)
  let applied = false
  const serving = serveEditor(connection, scope, { execute() { applied = true } }, abort.signal)
  abort.abort()
  reply.resolve({ ok: true, value: { command: { action: 'read' } } })
  await assert.rejects(serving, { name: 'AbortError' })
  assert.equal(applied, false)
})

test('cancelling a host tool while a review is open dismisses it without a user click', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { connection, execute } = harness(t)
  const tool = new AbortController()
  const panel = new AbortController()
  const review = Promise.withResolvers()
  const closed = Promise.withResolvers()
  const serving = serveEditor(connection, { workspaceId: 'space', sessionId: 'blank' }, {
    execute(_command, { signal }) {
      review.resolve()
      signal.addEventListener('abort', () => closed.resolve({ revision: 1 }), { once: true })
      return closed.promise
    },
  }, panel.signal)
  const reply = execute({ action: 'delete', clipId: 'clip', expectedRevision: 1 }, tool.signal)
  await review.promise
  tool.abort()
  await assert.rejects(reply, { name: 'AbortError' })
  t.mock.timers.tick(1500)
  await closed.promise
  panel.abort()
  await serving.catch(error => assert.equal(error.name, 'AbortError'))
})
