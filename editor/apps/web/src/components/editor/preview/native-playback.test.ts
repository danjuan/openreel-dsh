import { afterEach, expect, it, vi } from "vitest";
import { createNativeClipLookup, createNativeVideoSync, prepareNativeStart, startPreviewFrameLoop } from "./native-playback";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function frameQueue() {
  vi.useFakeTimers();
  vi.spyOn(performance, "now").mockImplementation(() => Date.now());
  const pending: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => pending.push(fn));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  return pending;
}

it("uses the deadline during an RAF gap, ignores late callbacks and returns to RAF", async () => {
  const frames = frameQueue();
  const draw = vi.fn(async () => {});
  const stop = startPreviewFrameLoop(draw, vi.fn());
  await vi.advanceTimersByTimeAsync(175);
  expect(draw).toHaveBeenCalledTimes(5);
  for (const late of frames.slice(0, -1)) late(176);
  expect(draw).toHaveBeenCalledTimes(5);
  frames.at(-1)!(177);
  await vi.advanceTimersByTimeAsync(0);
  expect(draw).toHaveBeenCalledTimes(6);
  stop();
  frames.at(-1)!(182);
  expect(draw).toHaveBeenCalledTimes(6);
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps at most one composition pending and cannot restart after disposal", async () => {
  const frames = frameQueue();
  let end!: () => void;
  const draw = vi.fn(() => new Promise<void>(resolve => { end = resolve; }));
  const stop = startPreviewFrameLoop(draw, vi.fn());
  frames[0](10);
  await vi.advanceTimersByTimeAsync(200);
  expect(draw).toHaveBeenCalledTimes(1);
  stop();
  end();
  await vi.advanceTimersByTimeAsync(0);
  expect(frames).toHaveLength(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("does not poll hidden tabs, and stops after an unrecoverable draw error", async () => {
  const frames = frameQueue();
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const error = new Error("context lost");
  const draw = vi.fn(async () => { throw error; });
  const failed = vi.fn();
  const stop = startPreviewFrameLoop(draw, failed);
  await vi.advanceTimersByTimeAsync(1000);
  expect(draw).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  frames[0](1100);
  await vi.advanceTimersByTimeAsync(0);
  expect(failed).toHaveBeenCalledWith(error);
  expect(frames).toHaveLength(1);
  stop();
});

function primed() {
  const video = document.createElement("video");
  Object.defineProperty(video, "readyState", { value: 2, writable: true });
  video.currentTime = 2;
  return video;
}

it("accepts a primed start without seeking and refuses a stale or failed video", async () => {
  vi.useFakeTimers();
  const video = primed();
  expect(await prepareNativeStart(video, 2, () => false)).toBe(true);
  expect(await prepareNativeStart(video, 2, () => true)).toBe(false);
  Object.defineProperty(video, "error", { value: new Error("decode") });
  expect(await prepareNativeStart(video, 2, () => false)).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it("gives a stalled first seek a bounded wait before falling back", async () => {
  vi.useFakeTimers();
  const video = primed();
  Object.defineProperty(video, "seeking", { value: true });
  const ready = prepareNativeStart(video, 4, () => false);
  await vi.advanceTimersByTimeAsync(500);
  expect(await ready).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it("shows the primed frame immediately, including when play is pending or interrupted", async () => {
  vi.useFakeTimers();
  const sync = createNativeVideoSync();
  const video = primed();
  let abort!: () => void;
  const play = vi.spyOn(video, "play").mockImplementation(() =>
    new Promise<void>((_, reject) => { abort = () => reject(new Error("abort")); }));
  expect(sync(video, 2, 1)).toBe(true);
  expect(sync(video, 2.03, 1)).toBe(true);
  expect(play).toHaveBeenCalledTimes(1);
  abort();
  await vi.advanceTimersByTimeAsync(0);
  expect(sync(video, 2.06, 2)).toBe(true);
  expect(video.playbackRate).toBe(2);
  expect(play).toHaveBeenCalledTimes(2);
});

it("seeks a held transition to the last retained picture even within live playback tolerance", () => {
  const sync = createNativeVideoSync();
  const video = primed();
  const play = vi.spyOn(video, "play").mockResolvedValue(undefined);
  expect(sync(video, 1.999998, 1, true)).toBe(true);
  expect(video.currentTime).toBe(1.999998);
  expect(play).not.toHaveBeenCalled();
  expect(sync(video, 2.02, 1)).toBe(true);
  expect(video.currentTime).toBe(1.999998);
  expect(play).toHaveBeenCalledOnce();
});

it("does not restart a delayed seek, display undecoded data or block a new cut", () => {
  vi.useFakeTimers();
  const sync = createNativeVideoSync();
  const a = primed();
  const b = primed();
  const seek = vi.fn(() => {
    Object.defineProperty(a, "seeking", { value: true, configurable: true });
  });
  Object.defineProperty(a, "currentTime", { get: () => 2, set: seek });
  expect(sync(a, 2.2, 1, true)).toBe(false);
  expect(sync(a, 2.4, 1, true)).toBe(false);
  expect(sync(b, 2, 1, true)).toBe(true);
  Object.defineProperty(a, "seeking", { value: false });
  Object.defineProperty(a, "readyState", { value: 1 });
  expect(sync(a, 2.5, 1, true)).toBe(false);
  Object.defineProperty(a, "readyState", { value: 2 });
  expect(sync(a, 2.6, 1, true)).toBe(true);
  expect(seek).toHaveBeenCalledTimes(1);
});

it("paces composition from frame start without another RAF wait after a deadline", async () => {
  const frames = frameQueue();
  const draw = vi.fn(async () => {});
  const stop = startPreviewFrameLoop(async ready => {
    await ready();
    await draw();
  }, vi.fn(), () => 40);
  frames[0](0);
  await vi.advanceTimersByTimeAsync(15);
  frames[1](15);
  await vi.advanceTimersByTimeAsync(24);
  expect(draw).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(draw).toHaveBeenCalledTimes(2);
  frames[2](41);
  await vi.advanceTimersByTimeAsync(40);
  expect(draw).toHaveBeenCalledTimes(3);
  stop();
  expect(vi.getTimerCount()).toBe(0);
});

it("locates cuts, gaps and backwards seeks without a scan per frame", () => {
  const clips = Array.from({ length: 1000 }, (_, i) => ({
    clip: { startTime: i * 2 + 1, duration: i === 2 ? 1 : 2 },
  }));
  const reads = vi.fn();
  const find = createNativeClipLookup(new Proxy(clips, {
    get(target, name, receiver) {
      if (name !== "length") reads();
      return Reflect.get(target, name, receiver);
    },
  }));
  expect(find(1900)).toBe(clips[949]);
  expect(reads.mock.calls.length).toBeLessThan(14);
  reads.mockClear();
  expect(find(1900.9)).toBe(clips[949]);
  expect(reads).not.toHaveBeenCalled();
  expect(find(1901)).toBe(clips[950]);
  expect(find(6)).toBeUndefined();
  expect(find(6.99)).toBeUndefined();
  expect(find(5)).toBe(clips[2]);
  expect(find(0)).toBeUndefined();
  expect(find(2001)).toBeUndefined();
  expect(createNativeClipLookup([])(2)).toBeUndefined();
});

it("holds a small lead without a backward seek while the audio clock is stalled", () => {
  const sync = createNativeVideoSync();
  const video = primed();
  const seek = vi.fn();
  let paused = false;
  Object.defineProperty(video, "paused", { get: () => paused });
  Object.defineProperty(video, "currentTime", { get: () => 2.06, set: seek });
  const pause = vi.spyOn(video, "pause").mockImplementation(() => { paused = true; });
  const play = vi.spyOn(video, "play").mockResolvedValue();
  expect(sync(video, 2, 1)).toBe(true);
  expect(sync(video, 2, 1)).toBe(true);
  expect(sync(video, 2.03, 1)).toBe(true);
  expect(pause).toHaveBeenCalledTimes(1);
  expect(play).not.toHaveBeenCalled();
  expect(sync(video, 2.06, 1)).toBe(true);
  expect(play).toHaveBeenCalledTimes(1);
  expect(seek).not.toHaveBeenCalled();
});


it("absorbs variable render cost before fixed presentation deadlines without a queue", async () => {
  const frames = frameQueue();
  const start = Date.now();
  const prepared: number[] = [], painted: number[] = [];
  const stop = startPreviewFrameLoop(async ready => {
    prepared.push(Date.now() - start);
    await new Promise(resolve => setTimeout(resolve, prepared.length % 2 ? 2 : 10));
    await ready();
    painted.push(Date.now() - start);
  }, vi.fn(), () => 40);
  frames[0](0);
  await vi.advanceTimersByTimeAsync(125);
  expect(prepared).toEqual([0, 28, 68, 108]);
  expect(painted).toEqual([2, 40, 80, 120]);
  stop();
  expect(vi.getTimerCount()).toBe(0);
});

it("releases a prepared frame on pause without waiting for the next refresh", async () => {
  const frames = frameQueue();
  const released = vi.fn();
  const stop = startPreviewFrameLoop(async ready => {
    await ready();
    released();
  }, vi.fn(), () => 40);
  frames[0](0);
  await vi.advanceTimersByTimeAsync(29);
  expect(released).toHaveBeenCalledOnce();
  stop();
  await vi.advanceTimersByTimeAsync(0);
  expect(released).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
  frames.at(-1)!(40);
  expect(released).toHaveBeenCalledTimes(2);
});

it("keeps the grid at high playback rates without preparing before an audio quantum", async () => {
  const frames = frameQueue();
  const start = Date.now();
  const prepared: number[] = [];
  const stop = startPreviewFrameLoop(async ready => {
    prepared.push(Date.now() - start);
    await ready();
  }, vi.fn(), () => 1000 / 240);
  frames[0](0);
  await vi.advanceTimersByTimeAsync(3);
  frames.at(-1)!(3);
  expect(prepared).toEqual([0]);
  await vi.advanceTimersByTimeAsync(14);
  expect(prepared).toEqual([0, 4, 8, 13, 17]);
  stop();
  expect(vi.getTimerCount()).toBe(0);
});
