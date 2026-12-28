// Paused frames share a canvas. Serialize decoding and keep only the newest
// request. Ending a pointer gesture at the same time isn't a new request.
type Render = (current: () => boolean) => Promise<void>;

export function createPausedFrameQueue() {
  let version = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Render | undefined;
  let running = false;

  function cancel() {
    version++;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    pending = undefined;
  }

  async function drain() {
    if (running || !pending) return;
    running = true;
    const render = pending;
    const request = version;
    pending = undefined;
    try {
      await render(() => request === version);
    } finally {
      running = false;
      if (pending) void drain();
    }
  }

  function request(render: Render, delay = 0) {
    cancel();
    const enqueue = () => {
      timer = undefined;
      pending = render;
      void drain();
    };
    if (delay > 0) timer = setTimeout(enqueue, delay);
    else enqueue();
  }
  return { request, cancel };
}
