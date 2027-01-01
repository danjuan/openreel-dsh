import { createExpertReferences } from './mcp.js'
import { createEditorTab } from './tab.js'

export const packageName = 'dsh-plugin-openreel'
const kind = 'openreel'
const dictionary = {
  zh: {
    title: '视频剪辑',
    expert: '剪辑专家',
    detail: '打开 OpenReel 工作台',
    loading: '正在打开时间线…',
    failed: '工作台无法加载。请重新打开视频剪辑。',
    busy: '请先关闭此会话中另一个剪辑工作台，再重新连接。',
    offline: '对话剪辑已断开。请检查 Harness 连接。',
    moved: '工作区已切换。请保存当前进度，再关闭并重新打开工作台。',
    retry: '重新连接',
  },
  en: {
    title: 'Video editing',
    expert: 'Editing expert',
    detail: 'Open the OpenReel timeline',
    loading: 'Opening the timeline…',
    failed: 'Could not load the editor. Close and reopen Video editing.',
    busy: 'Close the other OpenReel panel for this session before reconnecting.',
    offline: 'Chat editing disconnected. Check the Harness connection.',
    moved: 'Workspace changed. Save your edits, then close and reopen the timeline.',
    retry: 'Reconnect',
  },
}

// A page kind deduplicates within one pane only. Use the live inventory to
// reveal the existing occurrence even across panes or a collapsed column.
function reveal(sidebar, sessionId) {
  if (!sessionId || sidebar.mounted.getSnapshot() !== sessionId) return false
  const existing = sidebar.openTabs.getSnapshot()
    .find(tab => tab.kind === kind && tab.sessionId === sessionId)
  if (existing) sidebar.focus(existing.tabId, { reveal: true })
  else sidebar.openTab(kind)
  return true
}

function expertSource(sidebar, t, icon, references) {
  const source = 'openreel-expert'
  const mention = () => `@[${t('expert')}](dsh-plugin:${packageName})`
  return {
    trigger: '@',
    name: source,
    order: -1,
    showGroupTitle: false,
    async candidates(_session, { query, signal, quoted }) {
      if (signal.aborted || quoted) return []
      const needle = query.trim().toLowerCase()
      if (!['openreel', '剪辑专家', '视频剪辑', 'editing expert', 'video editing']
        .some(name => name.includes(needle))) return []
      return [{ name: kind, label: t('expert'), description: t('detail'), icon }]
    },
    onPick({ candidate, session, action }) {
      if (action !== 'pick' || candidate.name !== kind) return
      if (!reveal(sidebar, session.sessionId)) return
      // The composer alone replaces the @ token. Nothing submits the draft.
      const ref = references.pick(session.sessionId, mention())
      return { insert: { source, ref, label: t('expert'), clipboardText: mention() } }
    },
    openReference(session) {
      return reveal(sidebar, session.sessionId)
    },
    codec: references.codec,
  }
}

export function createPlugin(React, html) {
  const h = React.createElement
  function ClipIcon({ size = 20, className }) {
    return h('svg', { className, width: size, height: size, 'aria-hidden': true, viewBox: '0 0 24 24',
      fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinejoin: 'round' },
    h('path', { d: 'M3 10h18v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10l-.7-4L20 2.7l.8 4zM7 5l3 3.5M13 4l3 3.5M10 13l4 2.5-4 2.5z' }))
  }

  return {
    inject: ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs', 'inputTriggers', 'connection'],
    apply(ctx) {
      ctx.effect(() => ctx.locale.register(kind, dictionary), 'OpenReel locales')
      const t = ctx.locale.bind(kind)
      const title = () => t('title')
      ctx.effect(() => ctx.sidebarRightTabs.register({
        id: packageName, kind, title, keepMounted: true,
        guide: [{ id: kind, order: 25, title, description: () => t('detail'), icon: ClipIcon }],
      }), 'OpenReel tab')
      const references = createExpertReferences()
      const Tab = createEditorTab(React, html, ctx.get('connection'), ctx.locale, references)
      ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab', key: packageName, locale: kind,
      }, Tab)), 'OpenReel editor')
      ctx.effect(() => ctx.inputTriggers.registerSource(expertSource(ctx.sidebarRight, t, ClipIcon, references)),
        'OpenReel expert reference')
    },
  }
}
