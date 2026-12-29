import { validateRequest } from '../edits/request.js'

async function request(connection, method, data, signal) {
  signal.throwIfAborted()
  const response = await connection.rpc.call('/openreel', method, data, signal)
  signal.throwIfAborted()
  if (!response?.ok) {
    throw Object.assign(new Error(response?.error?.message || 'OpenReel connection failed'), {
      code: response?.error?.code,
    })
  }
  return response.value
}

export async function readScope(connection, sessionId, signal) {
  const scope = await request(connection, 'scope', { sessionId }, signal)
  if (!sessionId || scope?.sessionId !== sessionId || typeof scope.workspaceId !== 'string') {
    throw new Error('Invalid OpenReel session binding')
  }
  return { sessionId, workspaceId: scope.workspaceId }
}

async function deliver(exchange, editor, call, lifetime) {
  const { requestId, deadline, command } = call
  if (!requestId || typeof requestId !== 'string' || !Number.isSafeInteger(deadline)) {
    throw new Error('Invalid OpenReel request identity')
  }

  const action = new AbortController()
  const signal = AbortSignal.any([lifetime, action.signal])
  const isActive = async () => {
    if (signal.aborted || Date.now() >= deadline) return false
    const live = await exchange({ op: 'active', requestId }, signal)
    return live === true && !signal.aborted && Date.now() < deadline
  }
  // When the model is stopped, dismiss a pending human review even if the
  // reviewer has not clicked anything. No heartbeat runs for an idle editor.
  let timer
  async function monitor() {
    try {
      if (!await isActive()) action.abort()
      else timer = setTimeout(monitor, 1500)
    } catch (error) {
      action.abort(error)
    }
  }
  let outcome
  try {
    validateRequest(command)
    if (!await isActive()) return
    if (['delete', 'ripple_delete', 'auto_caption', 'import_media', 'operate'].includes(command.action)) {
      timer = setTimeout(monitor, 1500)
    }
    const result = await editor.execute(command, { deadline, isActive, signal,
      ...(call.captionIntent && { captionIntent: call.captionIntent }) })
    outcome = { result }
  } catch (error) {
    outcome = { error: String(error?.message || 'OpenReel edit failed').slice(0, 1024) }
  } finally {
    clearTimeout(timer)
    action.abort()
  }
  if (!lifetime.aborted) await exchange({ op: 'resolve', requestId, ...outcome }, lifetime)
}

// Each visibility period has its own client identity. A delayed close for an
// old panel must not cancel calls in the panel the user just returned to.
export async function serveEditor(connection, scope, editor, signal) {
  const clientId = crypto.randomUUID()
  const exchange = (data, requestSignal) => request(connection, 'exchange',
    { ...scope, clientId, ...data }, requestSignal)
  const close = () => {
    if (connection.state.getSnapshot() !== 'connected') return
    void exchange({ op: 'close' }, AbortSignal.timeout(3000)).catch(error => {
      if (connection.state.getSnapshot() === 'connected') {
        console.warn('OpenReel panel disconnect failed', error.code)
      }
    })
  }
  signal.throwIfAborted()
  signal.addEventListener('abort', close, { once: true })
  try {
    while (!signal.aborted) {
      const call = await exchange({ op: 'pull' }, signal)
      if (call !== null) await deliver(exchange, editor, call, signal)
    }
  } finally {
    signal.removeEventListener('abort', close)
    if (!signal.aborted) close()
  }
}
