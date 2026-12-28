import { expect, it, vi } from "vitest";
import { PlaybackDecoder, compositionTime } from "./playback-decoder";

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
