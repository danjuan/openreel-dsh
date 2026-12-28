import { afterEach, expect, it, vi } from "vitest";
import { createNativeVideoSync, prepareNativeStart, startPreviewFrameLoop } from "./native-playback";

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
  const stop = startPreviewFrameLoop(draw, vi.fn(), () => 40);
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
