import { expect, it, vi } from "vitest";
import { IncomingPlayback, PlaybackDecoder, compositionTime } from "./playback-decoder";

function fakeSink(times: number[]) {
  const frames = times.map((timestamp) => ({
    canvas: {} as OffscreenCanvas, timestamp, duration: 1 / 30,
  }));
  const closed = vi.fn();
  const canvases = vi.fn(async function* () {
    try {
      yield* frames;
    } finally {
      closed();
    }
  });
  const getCanvas = vi.fn(async (_time: number) => frames[0]);
  return { canvases, getCanvas, closed, frames };
}

it("absorbs jitter across frame boundaries without chasing a paused or jumped clock", () => {
  const sample = compositionTime(1.2, 1 / 30);
  const frames = [0.018, 0.032, 0.083, 0.099, 0.503, 0.539, 0.1, 0.1]
    .map(offset => Math.round((sample(1.2 + offset) - 1.2) * 30));
  expect(frames).toEqual([0, 1, 2, 3, 15, 16, 3, 3]);
});

it("reuses one stream for rounded PTS, VFR, duplicate and skipped frames", async () => {
  const sink = fakeSink([1, 1.033333, 1.066667, 1.15, 1.17]);
  const decoder = new PlaybackDecoder(sink);
  for (const [index, frame] of [0, 1, 2, 2, 2, 3, 4].entries()) {
    expect(await decoder.read(1 + index / 30, true)).toBe(sink.frames[frame]);
  }
  expect(sink.canvases).toHaveBeenCalledTimes(1);
  expect(sink.getCanvas).not.toHaveBeenCalled();
  decoder.dispose();
});

it("releases the stream on seek, non-linear retiming and disposal", async () => {
  const sink = fakeSink([1, 2, 3]);
  const decoder = new PlaybackDecoder(sink);
  expect(await decoder.read(0.99, true)).toBeNull();
  expect(await decoder.read(1.8, true)).toBe(sink.frames[0]);
  await decoder.read(1.6, true);
  await decoder.read(1.7, false);
  expect(sink.getCanvas).toHaveBeenCalledWith(1.7);
  await decoder.read(1.8, true);
  decoder.dispose();
  expect(await decoder.read(2, true)).toBeNull();
  await vi.waitFor(() => expect(sink.closed).toHaveBeenCalledTimes(4));
});

it("recovers a delayed cut without reopening every primed stream", async () => {
  const sink = fakeSink(Array.from({ length: 40 }, (_, i) => i / 30));
  const decoder = new PlaybackDecoder(sink);
  await decoder.read(0, true);
  expect(await decoder.read(13 / 30, true)).toBe(sink.frames[13]);
  expect(await decoder.read(39 / 30, true)).toBe(sink.frames[39]);
  expect(sink.canvases).toHaveBeenCalledOnce();
  await decoder.read(2.5, true);
  expect(sink.canvases).toHaveBeenCalledTimes(2);
  decoder.dispose();
});

it("bounds forward catch-up when a VFR stream switches to a higher frame rate", async () => {
  const sink = fakeSink(Array.from({ length: 101 }, (_, i) => i / 120));
  const decoder = new PlaybackDecoder(sink);
  await decoder.read(0, true);
  expect(await decoder.read(0.75, true)).toBe(sink.frames[90]);
  expect(sink.canvases).toHaveBeenCalledTimes(2);
  decoder.dispose();
});

it("uses random access for the rest of the clip if streaming fails", async () => {
  const sink = fakeSink([0, 1]);
  sink.canvases.mockImplementationOnce(() => { throw new Error("unavailable"); });
  const decoder = new PlaybackDecoder(sink);
  expect(await decoder.read(0, true)).toBe(sink.frames[0]);
  expect(await decoder.read(0.1, true)).toBe(sink.frames[0]);
  expect(sink.canvases).toHaveBeenCalledTimes(1);
  expect(sink.getCanvas).toHaveBeenCalledTimes(2);
});

it("discards a late frame on pause instead of painting it into the next session", async () => {
  const sink = fakeSink([0, 1]);
  const decoder = new PlaybackDecoder(sink);
  const pending = decoder.read(0, true);
  decoder.dispose();
  expect(await pending).toBeNull();
  expect(sink.getCanvas).not.toHaveBeenCalled();
});

it("never rewinds a rounded frame during a stationary or slowly advancing audio clock", () => {
  const sample = compositionTime(0, 1 / 30);
  const times = [0.005, 0.031, 0.031, 0.031, 0.032, 0.062, 0.099, 0.01];
  expect(times.map(t => Math.round(sample(t) * 30))).toEqual([0, 1, 1, 1, 1, 2, 3, 0]);
});

it("hands off a single warmed decoder after its pending first read", async () => {
  const incoming = new IncomingPlayback();
  const sink = fakeSink([1, 1.033333, 1.066667]);
  const resource = { width: 1920, decoder: new PlaybackDecoder(sink), dispose: vi.fn() };
  const open = vi.fn(async () => resource);
  incoming.prepare("next", 1, 1920, open);
  incoming.prepare("next", 1, 1920, open);
  expect(await incoming.take("other")).toBeNull();
  const decoder = incoming.take("next");
  expect(await decoder).toBe(resource);
  incoming.clear();
  expect(await resource.decoder.read(1, true)).toBe(sink.frames[0]);
  expect(open).toHaveBeenCalledOnce();
  expect(sink.canvases).toHaveBeenCalledOnce();
  expect(resource.dispose).not.toHaveBeenCalled();
  resource.decoder.dispose();
});

it("releases replaced or cancelled warm-ups, even if the open finishes late", async () => {
  const incoming = new IncomingPlayback();
  const dispose = vi.fn();
  const sink = fakeSink([0]);
  const open = async () => ({ width: 1920, decoder: new PlaybackDecoder(sink), dispose });
  incoming.prepare("a", 0, 1920, open);
  incoming.prepare("b", 0, 1920, open);
  incoming.clear();
  expect(await incoming.take("b")).toBeNull();
  await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(2));
  expect(sink.canvases).not.toHaveBeenCalled();
});

it("allows a normal open after a failed incoming decode", async () => {
  const incoming = new IncomingPlayback();
  const sink = fakeSink([]);
  sink.canvases.mockImplementationOnce(() => { throw new Error("unavailable"); });
  sink.getCanvas.mockRejectedValueOnce(new Error("unavailable"));
  const dispose = vi.fn();
  incoming.prepare("next", 0, 1920, async () => ({ width: 1920, decoder: new PlaybackDecoder(sink), dispose }));
  expect(await incoming.take("next")).toBeNull();
  expect(dispose).toHaveBeenCalledOnce();
});

it("cancels a claimed read immediately without a second disposal after completion", async () => {
  const incoming = new IncomingPlayback();
  const decoder = new PlaybackDecoder(fakeSink([]));
  let finish!: () => void;
  vi.spyOn(decoder, "read").mockImplementation(() => new Promise(resolve => {
    finish = () => resolve(null);
  }));
  const dispose = vi.fn();
  incoming.prepare("in", 0, 1920, async () => ({ width: 1920, decoder, dispose }));
  const claimed = incoming.take("in");
  await Promise.resolve();
  incoming.clear();
  expect(dispose).toHaveBeenCalledOnce();
  finish();
  expect(await claimed).toBeNull();
  expect(dispose).toHaveBeenCalledOnce();
});

it("does not decode a full-size warm-up when the compositor needs a different scale", async () => {
  const incoming = new IncomingPlayback();
  const sink = fakeSink([0]);
  const dispose = vi.fn();
  incoming.prepare("in", 0, 1920, async () => ({ width: 3840, decoder: new PlaybackDecoder(sink), dispose }));
  expect(await incoming.take("in")).toBeNull();
  expect(sink.canvases).not.toHaveBeenCalled();
  expect(dispose).toHaveBeenCalledOnce();
});
