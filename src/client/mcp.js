// The browser only serializes a reference minted by a real menu pick. Plain
// pasted Markdown still opens the editing skill but cannot start MCP access.
export function createExpertReferences() {
  const choices = new Map()
  const panels = new Map()
  const clean = (ref) => ref.replace(/#ore-[\da-f-]{36}$/, '')
  return {
    bind(session, panel) {
      panels.set(session, panel)
      panel.signal.addEventListener(
        'abort',
        () => {
          if (panels.get(session) === panel) panels.delete(session)
        },
        { once: true },
      )
    },
    pick(session, label) {
      const ref = label + '#ore-' + crypto.randomUUID()
      choices.set(ref, session)
      if (choices.size > 256) choices.delete(choices.keys().next().value)
      return ref
    },
    codec: {
      clipboardText: clean,
      async serialize(ref, signal) {
        const label = clean(ref)
        const session = choices.get(ref)
        if (!signal || !session) return label
        const wait = AbortSignal.any([signal, AbortSignal.timeout(4000)])
        // Opening a new tab and sending immediately can beat its first render.
        while (!panels.has(session) && !wait.aborted) await new Promise((r) => setTimeout(r, 40))
        signal.throwIfAborted()
        const panel = panels.get(session)
        if (!panel || wait.aborted) return label
        try {
          const ticket = await panel.prepare(wait)
          if (ticket && choices.delete(ref)) return label + '<!--openreel:' + ticket + '-->'
        } catch {
          signal.throwIfAborted()
        }
        return label
      },
    },
  }
}

// A tab survives visibility changes. A binding lasts for one visible period.
// Stale close/heartbeat messages cannot tear down its replacement.
export function bindMcp(connection, scope, panelId, lifetime, signal) {
  const viewId = crypto.randomUUID()
  const listeners = new Set()
  let latest
  async function rpc(payload, active) {
    active.throwIfAborted()
    const response = await connection.rpc.call(
      '/openreel',
      'mcp',
      { ...payload, ...scope, panelId, viewId },
      active,
    )
    active.throwIfAborted()
    if (!response?.ok)
      throw Object.assign(new Error('MCP connection unavailable.'), { code: response?.error?.code })
    return response.value
  }
  const end = (op) => void rpc({ op }, AbortSignal.timeout(2500)).catch(() => {})
  let closed = false
  const close = () => {
    if (!closed) end('close')
    closed = true
  }
  signal.addEventListener(
    'abort',
    () => {
      if (lifetime.aborted) close()
      else if (!closed) end('pause')
    },
    { once: true },
  )
  const publish = (state) => {
    if (signal.aborted || (latest && latest.sequence > state.sequence)) return
    latest = state
    listeners.forEach((fn) => fn(state))
  }
  const ready = rpc({ op: 'attach' }, signal).then(publish)
  void ready
    .then(async () => {
      while (!signal.aborted && latest?.available) {
        const next = await rpc({ op: 'watch', sequence: latest.sequence }, signal)
        if (latest.sequence !== next.sequence) publish(next)
      }
    })
    .catch(() => {
      if (!signal.aborted) {
        close()
        publish({
          active: false,
          available: false,
          services: [],
          version: Number.MAX_SAFE_INTEGER,
          sequence: Number.MAX_SAFE_INTEGER,
        })
      }
    })
  return {
    signal,
    close,
    async prepare(stop) {
      await ready
      if (latest?.available) return rpc({ op: 'prepare' }, AbortSignal.any([signal, stop]))
    },
    subscribe(fn) {
      listeners.add(fn)
      if (latest) fn(latest)
      return () => listeners.delete(fn)
    },
    async request(payload, stop) {
      await ready
      const state = await rpc(payload, stop ? AbortSignal.any([signal, stop]) : signal)
      publish(state)
      return latest
    },
  }
}
