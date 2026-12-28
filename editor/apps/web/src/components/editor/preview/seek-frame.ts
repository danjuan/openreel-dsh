// Paused video often presents its last frame *before* seeked fires. Register
// first, and accept a drawable seeked frame on the next paint when no further
// video callback will arrive. A timeout must never publish the previous frame.
export function seekFrame(video: HTMLVideoElement, time: number, stale: () => boolean): Promise<boolean> {
  const ready = () => !stale() && !video.seeking && video.readyState >= 2 &&
    Math.abs(video.currentTime - time) < 0.001;
  if (ready()) return Promise.resolve(true);
  return new Promise(resolve => {
    let callback: number | undefined;
    let paint: number | undefined;
    const timeout = setTimeout(() => finish(ready()), 500);
    const finish = (ok: boolean) => {
      clearTimeout(timeout);
      if (paint !== undefined) cancelAnimationFrame(paint);
      if (callback !== undefined) video.cancelVideoFrameCallback?.(callback);
      video.removeEventListener("seeked", onReady);
      video.removeEventListener("loadeddata", onReady);
      video.removeEventListener("error", fail);
      resolve(ok);
    };
    const fail = () => finish(false);
    const onReady = () => {
      if (stale()) return fail();
      if (!ready() || paint !== undefined) return;
      paint = requestAnimationFrame(() => finish(ready()));
    };
    video.addEventListener("seeked", onReady);
    video.addEventListener("loadeddata", onReady);
    video.addEventListener("error", fail);
    try {
      callback = video.requestVideoFrameCallback?.((_now, frame) => {
        callback = undefined;
        if (stale()) return fail();
        if (ready() && Math.abs(frame.mediaTime - time) < 0.05) finish(true);
      });
      video.currentTime = time;
    } catch {
      fail();
    }
  });
}
