// The parent binds scope and visibility. The iframe supplies only clip audio,
// language and a settings version. No media is routed through model messages.
export function createCaptionBridge(connection, scope, lifetime) {
  async function send(payload, signal) {
    const active = AbortSignal.any([lifetime, signal])
    active.throwIfAborted()
    const reply = await connection.rpc.call('/openreel', 'captions', { ...payload, ...scope }, active)
    active.throwIfAborted()
    if (!reply?.ok) {
      throw Object.assign(new Error('Caption request failed'), { code: reply?.error?.code })
    }
    return reply.value
  }

  return {
    signal: lifetime,
    settings: signal => send({ op: 'settings' }, signal),
    configure: (version, endpoint, signal) => send({ op: 'configure', version, endpoint }, signal),
    transcribe(version, bytes, language, signal) {
      // RPC requests are JSON. Use aligned blocks to avoid spreading a whole
      // five-minute recording onto the JS stack or padding intermediate blocks.
      const parts = []
      for (let i = 0; i < bytes.length; i += 24576) {
        parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))))
      }
      return send({ op: 'transcribe', version, language, audio: parts.join('') }, signal)
    },
  }
}
