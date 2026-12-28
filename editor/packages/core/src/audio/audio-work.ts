// Web Audio buffers are shared with the preview cache. Work in place on the
// destination and yield real browser tasks instead of cloning a whole source.
export function audioWorkSlice(signal?: AbortSignal) {
  let deadline = performance.now() + 3;
  async function resume() {
    const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
    if (scheduler?.yield) await scheduler.yield();
    else await new Promise<void>(resolve => setTimeout(resolve, 0));
    signal?.throwIfAborted();
    deadline = performance.now() + 3;
  }

  return () => {
    signal?.throwIfAborted();
    return performance.now() >= deadline ? resume() : undefined;
  };
}
