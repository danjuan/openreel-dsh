import { bindMcp } from './mcp.js'
import { readScope, serveEditor } from './connection.js'
import { createCaptionBridge } from './captions.js'

export function createEditorTab(React, html, connection, locale, references) {
  const h = React.createElement
  const subscribe = notify => connection.state.subscribe(notify)
  const connected = () => connection.state.getSnapshot() === 'connected'

  function Panel({ sessionId, visible, lifetime, t }) {
    const online = React.useSyncExternalStore(subscribe, connected)
    const [editor, setEditor] = React.useState(null)
    const [notice, setNotice] = React.useState('loading')
    const [attempt, retry] = React.useReducer(n => n + 1, 0)
    const binding = React.useRef(null)
    const [panelId] = React.useState(() => crypto.randomUUID())
    const view = React.useRef(null)
    React.useLayoutEffect(() => {
      const close = () => {
        const scope = view.current
        if (scope) void connection.rpc.call('/openreel', 'mcp', { ...scope, op: 'close', panelId },
          AbortSignal.timeout(2500)).catch(() => {})
      }
      lifetime.addEventListener('abort', close, { once: true })
      return () => {
        lifetime.removeEventListener('abort', close)
        close()
      }
    }, [lifetime, panelId])

    // The iframe lives for the tab's lifetime, not its selection. Switching
    // sessions or shrinking the right panel only suspends model operations.
    React.useLayoutEffect(() => {
      if (!editor) return
      return () => editor.dispose()
    }, [editor])

    React.useLayoutEffect(() => {
      if (!editor || !visible || lifetime.aborted) return
      if (!online) {
        setNotice('offline')
        return
      }
      const controller = new AbortController()
      const signal = AbortSignal.any([lifetime, controller.signal])
      let mcp
      async function attach() {
        const scope = await readScope(connection, sessionId, signal)
        signal.throwIfAborted()
        if (binding.current?.editor !== editor) {
          const language = locale.getSnapshot().active
          binding.current = {
            editor, workspaceId: scope.workspaceId,
            ready: editor.init({ ...scope, locale: /^zh(?:[-_]|$)/i.test(language) ? 'zh-CN' : 'en' }),
          }
        }
        if (binding.current.workspaceId !== scope.workspaceId) {
          setNotice('moved')
          return
        }
        try {
          await binding.current.ready
        } catch (error) {
          if (!signal.aborted) {
            console.warn('OpenReel editor startup failed', error?.name)
            setNotice('failed')
          }
          return
        }
        signal.throwIfAborted()
        view.current = scope
        if (editor.setMcpBridge) {
          mcp = bindMcp(connection, scope, panelId, lifetime, signal)
          references.bind(sessionId, mcp)
          editor.setMcpBridge(mcp)
        }
        editor.setCaptionBridge?.(createCaptionBridge(connection, scope, signal))
        setNotice(null)
        await serveEditor(connection, scope, editor, signal)
      }
      void attach().catch(error => {
        if (signal.aborted) return
        mcp?.close()
        controller.abort()
        console.warn('OpenReel session binding failed', error?.code || error?.name)
        setNotice(error?.code === 'openreel/workspace-changed' ? 'moved'
          : error?.code === 'openreel/busy' ? 'busy' : 'offline')
      })
      return () => controller.abort()
    }, [sessionId, visible, lifetime, editor, online, attempt, panelId])

    const onLoad = event => {
      const api = event.currentTarget.contentWindow?.openReelDsh
      if (!api?.init || !api.execute || !api.dispose) {
        setEditor(null)
        setNotice('failed')
      } else setEditor(api)
    }
    return h('div', {
      style: { display: 'flex', flexDirection: 'column', width: '100%', height: '100%', minWidth: 0, minHeight: 0 },
    },
    h('div', { role: 'status', hidden: !notice, style: { padding: '8px 12px', fontSize: 13 } },
      notice && t(notice),
      online && (notice === 'offline' || notice === 'busy') &&
        h('button', { type: 'button', onClick: retry, style: { marginInlineStart: 10, textDecoration: 'underline' } }, t('retry'))),
    h('iframe', {
      title: t('title'), srcDoc: html, onLoad, allow: 'fullscreen; autoplay',
      style: { flex: '1 1 auto', width: '100%', minHeight: 0, border: 'none', display: 'block' },
    }))
  }

  return function EditorTab({ sessionId, useTabInfo, t }) {
    const { tab } = useTabInfo()
    return h(Panel, { key: JSON.stringify([sessionId, tab.id]), sessionId, visible: tab.visible, lifetime: tab.signal, t })
  }
}
