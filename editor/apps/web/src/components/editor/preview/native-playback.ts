import { seekFrame } from "./seek-frame";

// Resolve startup readiness before taking control of the shared clock.
// A failed or superseded seek must not stop another playback path.
export async function prepareNativeStart(
  video: HTMLVideoElement,
  target: number,
  stale: () => boolean,
): Promise<boolean> {
  if (stale() || video.error) return false;
  if (!video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
      Math.abs(video.currentTime - target) <= 0.1) return true;
  return seekFrame(video, target, stale);
}

// Use RAF normally. If the compositor skips callbacks while the visible
// document can still run JS, sample the audio clock again within one 30 fps
// frame. Never issue the next request while composition is still in flight.
export function startPreviewFrameLoop(
  draw: (beforePresent: () => Promise<void>) => Promise<void>,
  onError: (error: unknown) => void,
  // Only compositions have a project frame grid. Native video is display-paced.
  interval?: () => number,
): () => void {
  let started = false;
  let nextDeadline = performance.now() + 1000 / 30;
  let stopped = false;
  let cancel: () => void;

  // One wake-up at a time. A timer covers missing RAFs, including refresh
  // rates that aren't multiples of the project rate. Hidden tabs wait for RAF.
  function scheduleAt(
    target: number, aligned: boolean, callback: (timer: boolean) => void,
    onCancel?: () => void,
  ) {
    let pending = true;
    let handle = requestAnimationFrame(() => run(false));
    const delay = target - performance.now();
    const timer = window.setTimeout(() => {
      if (!document.hidden) run(true);
    }, Math.max(0, aligned ? Math.round(delay) : delay));
    function clearWake() {
      pending = false;
      cancelAnimationFrame(handle);
      window.clearTimeout(timer);
    }
    cancel = () => { clearWake(); onCancel?.(); };
    function run(fallback: boolean) {
      if (!pending || stopped) return;
      if (aligned && !fallback && performance.now() < target - 0.5) {
        handle = requestAnimationFrame(() => run(false));
        return;
      }
      clearWake();
      callback(fallback);
    }
  }

  function schedule() {
    if (stopped) return;
    const target = nextDeadline;
    // Stay within compositionTime's tolerance for the audio clock. Preparing
    // early absorbs decode, postMessage and GPU jitter without queuing frames.
    const frameMs = interval?.() ?? 1000 / 30;
    const aligned = started && !!interval;
    // Allow for a quantized audio clock (256 samples at 44.1 kHz) plus
    // the half-millisecond timer rounding above, even at high playback rates.
    const lead = aligned ? Math.max(0, Math.min(12, frameMs * 0.75 - 6.5)) : 0;
    scheduleAt(target - lead, aligned, fallback => {
      const now = performance.now();
      nextDeadline = started && (interval || fallback)
        ? Math.max(target + frameMs, now + frameMs / 2)
        : now + frameMs;
      started = true;
      const beforePresent = () => {
        if (stopped || !lead || performance.now() >= target) return Promise.resolve();
        return new Promise<void>(resolve => {
          // Let the drawing code release its image on cancellation as well.
          scheduleAt(target, true, () => resolve(), resolve);
        });
      };
      void draw(beforePresent).then(schedule, error => {
        if (!stopped) onError(error);
      });
    });
  }
  schedule();
  return () => {
    stopped = true;
    cancel();
  };
}

// A primed cut can be drawn before the browser resolves play(). A late
// confirmation or a slow seek must never block the next timeline sample.
export function createNativeVideoSync() {
  const pendingPlay = new WeakSet<HTMLVideoElement>();
  const correcting = new WeakSet<HTMLVideoElement>();
  const waitingForClock = new WeakSet<HTMLVideoElement>();

  return (video: HTMLVideoElement, target: number, rate: number, held = false): boolean => {
    if (video.error || video.readyState < HTMLMediaElement.HAVE_METADATA) return false;
    if (held && !video.paused) video.pause();
    if (video.seeking) return false;
    // Present the first decoded frame after a correction even if the seek took
    // longer than the drift tolerance. Repeatedly seeking would starve drawing.
    const justCorrected = correcting.has(video);
    const lead = video.currentTime - target;
    // If the audio clock temporarily stops, avoid running ahead until a
    // backwards seek becomes necessary. Keep the decoded frame drawable.
    // Hysteresis prevents a play/pause cycle at the drift threshold.
    if (!held && !justCorrected && lead <= 0.1 &&
        (waitingForClock.has(video) ? lead > 0.008 : !video.paused && lead > 0.05)) {
      if (!video.paused) video.pause();
      waitingForClock.add(video);
      return video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
    }
    waitingForClock.delete(video);
    // A live clock may drift slightly. A held transition side must seek to
    // the requested boundary even when it only overshot by a single frame.
    if (!justCorrected && Math.abs(lead) > (held ? 1e-6 : 0.1)) {
      video.currentTime = target;
      correcting.add(video);
    }
    if (!held) {
      if (video.playbackRate !== rate) video.playbackRate = rate;
      if (video.paused && !pendingPlay.has(video)) {
        pendingPlay.add(video);
        const settled = () => pendingPlay.delete(video);
        // A cut, pause or eviction can legitimately abort an in-flight play.
        void video.play().then(settled, settled);
      }
    }
    if (video.seeking || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return false;
    correcting.delete(video);
    return true;
  };
}

// Native playback accepts only sorted, non-overlapping unit-rate cuts.
// Reuse a hit through the current cut and seek by start time otherwise.
export function createNativeClipLookup<T extends { clip: { startTime: number; duration: number } }>(
  clips: readonly T[],
): (time: number) => T | undefined {
  let active: T | undefined;
  return time => {
    if (active && time >= active.clip.startTime &&
        time < active.clip.startTime + active.clip.duration) return active;
    let lo = 0;
    let hi = clips.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (clips[mid].clip.startTime <= time) lo = mid + 1;
      else hi = mid;
    }
    active = clips[lo - 1];
    if (active && time < active.clip.startTime + active.clip.duration) return active;
    return undefined;
  };
}
