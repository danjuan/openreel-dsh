import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Clip, MediaItem, Project, Track } from "../types";
import { MasterTimelineClock } from "../playback/master-timeline-clock";
import { SourceAudioCache } from "./source-audio-cache";
import * as preroll from "../media/aac-preroll";
import { copyPcmWindow, mappedSourceRange, remapClipAudio, remapSamples } from "./clip-audio-time";
import { splitClipAt } from "../video/speed-engine";
import { AudioEngine } from "./audio-engine";
import { RealtimeAudioGraph } from "./realtime-audio-graph";

vi.mock("../media/extract-audio", () => ({
  extractAudioWav: async (blob: Blob) => {
    if (blob.size === 0) throw Object.assign(new Error(), { name: "NoAudioStreamError" });
    return blob;
  },
}));

function makeTrack(id: string, clip: Partial<Clip> = {}, options: Partial<Track> = {}): Track {
  return {
    id, name: id, type: "audio", muted: false, solo: false, hidden: false, locked: false,
    transitions: [], ...options, clips: [{
      id: id + "-clip", mediaId: id, trackId: id, effects: [], audioEffects: [], keyframes: [],
      startTime: 0, inPoint: 0, outPoint: 30, duration: 30, volume: 1,
      transform: {
        position: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, anchor: { x: 0.5, y: 0.5 },
        rotation: 0, opacity: 1,
      },
      ...clip,
    }],
  };
}

function project(tracks: Track[], contents?: Blob): Project {
  const items: MediaItem[] = tracks.map(({ id }) => ({
    id, type: "audio", name: id, blob: contents ?? new Blob([id]),
    fileHandle: null, thumbnailUrl: null, waveformData: null,
    metadata: {
      hasAudio: true, sampleRate: 48000, duration: 90, channels: 1, fileSize: 1,
      width: 0, height: 0, frameRate: 0, codec: "test",
    },
  }));
  return {
    id: "project", name: "check", createdAt: 0, modifiedAt: 0,
    settings: { width: 1, height: 1, frameRate: 30, sampleRate: 48000, channels: 2 },
    mediaLibrary: { items }, timeline: { duration: 30, tracks, subtitles: [], markers: [] },
  };
}

type Start = { time: number; offset: number; duration: number; rate: number; data: string };
const starts: Start[] = [];
const ramps = vi.fn();
const stopSource = vi.fn();
const param = () => ({
  value: 0, cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime: ramps,
});
const node = () => ({ connect() {}, disconnect() {} });
class Context {
  destination = {};
  currentTime = 5;
  createGain() { return { ...node(), gain: param() }; }
  createStereoPanner() { return { ...node(), pan: param() }; }
  createBufferSource() {
    return {
      ...node(), buffer: null as { data: string } | null, playbackRate: param(),
      stop: stopSource,
      start(time: number, offset: number, duration: number) {
        starts.push({ time, offset, duration, rate: this.playbackRate.value, data: this.buffer!.data });
      },
    };
  }
  async decodeAudioData(bytes: ArrayBuffer) {
    return { data: new TextDecoder().decode(bytes), duration: 90 };
  }
  async startRendering() { return {}; }
}

beforeEach(() => {
  starts.length = 0;
  ramps.mockClear();
  stopSource.mockClear();
  vi.stubGlobal("AudioContext", Context);
  vi.stubGlobal("OfflineAudioContext", Context);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("offline audio render windows", () => {
  it("applies source pre-roll once across segmented reads and clips both packet edges", async () => {
    const correction = vi.spyOn(preroll, "aacPrerollRemainder").mockResolvedValue(1916 / 44100);
    const requests: number[][] = [];
    vi.doMock("mediabunny", () => ({
      ALL_FORMATS: [], BlobSource: class {},
      Input: class {
        async getAudioTracks() { return [{ canDecode: async () => true }]; }
      },
      AudioBufferSink: class {
        async *buffers(start: number, end: number) {
          requests.push([start, end]);
          for (const index of [0, 1, 2]) {
            yield { timestamp: start + index * 1024 / 44100, duration: 1024 / 44100, buffer: { data: String(index) } };
          }
        }
      },
    }));
    try {
      const engine = new AudioEngine();
      await engine.initialize();
      const p = project([makeTrack("A", { inPoint: 2, outPoint: 32 })]);
      const media = p.mediaLibrary.items[0];
      p.mediaLibrary.items[0] = { ...media, metadata: { ...media.metadata, duration: 180 } };
      for (const t of [0, 15]) await engine.renderAudio(p, t, 512 / 44100);
      expect(correction).toHaveBeenCalledTimes(1);
      expect(requests.map(([start]) => start)).toEqual([2, 17]);
      for (const [start, end] of requests) expect(end - start).toBeCloseTo((512 + 1916) / 44100, 9);
      expect(starts.map(item => item.data)).toEqual(["1", "2", "1", "2"]);
      for (const i of [0, 2]) {
        expect(starts[i].offset).toBeCloseTo(892 / 44100, 9);
        expect(starts[i].duration).toBeCloseTo(132 / 44100, 9);
        expect(starts[i + 1].time).toBeCloseTo(132 / 44100, 9);
        expect(starts[i + 1].duration).toBeCloseTo(380 / 44100, 9);
      }
    } finally {
      correction.mockRestore();
      vi.doUnmock("mediabunny");
    }
  });

  it.each([2, 0.5])("uses source seconds at %sx including a trimmed, nonzero timeline start", async speed => {
    const engine = new AudioEngine();
    await engine.initialize();
    const p = project([makeTrack("A", { speed, inPoint: 7, outPoint: 7 + 30 * speed, startTime: 2 })]);
    await engine.renderAudio(p, 0, 15);
    await engine.renderAudio(p, 15, 15);
    await engine.renderAudio(p, 30, 15);
    expect(starts).toEqual([
      { time: 2, offset: 7, duration: 13 * speed, rate: speed, data: "A" },
      { time: 0, offset: 7 + 13 * speed, duration: 15 * speed, rate: speed, data: "A" },
      { time: 0, offset: 7 + 28 * speed, duration: 2 * speed, rate: speed, data: "A" },
    ]);
  });

  it("keeps the non-solo track silent even after the solo track ends", async () => {
    const engine = new AudioEngine();
    await engine.initialize();
    const p = project([
      makeTrack("A", { duration: 4, outPoint: 4 }, { solo: true }),
      makeTrack("B"),
    ]);
    await engine.renderAudio(p, 0, 15);
    await engine.renderAudio(p, 15, 15);
    expect(starts.map(s => s.data)).toEqual(["A"]);
  });

  it("ignores hidden tracks in both solo selection and playback", async () => {
    const engine = new AudioEngine();
    await engine.initialize();
    const p = project([makeTrack("A", {}, { hidden: true, solo: true }), makeTrack("B")]);
    await engine.renderAudio(p, 0, 15);
    expect(starts.map(s => s.data)).toEqual(["B"]);
  });

  it("does not reuse a cached buffer or missing-stream result after same-ID replacement", async () => {
    const engine = new AudioEngine();
    await engine.initialize();
    for (const content of ["A", "B", "", "C"]) {
      await engine.renderAudio(project([makeTrack("same")], new Blob([content])), 0, 1);
    }
    expect(starts.map(s => s.data)).toEqual(["A", "B", "C"]);
  });
});

it.each([[7, 3, 2, 8], [12, 0, 6, 4]])(
  "schedules the correct source interval during preview at t=%s",
  (currentTime, delay, offset, duration) => {
    const context = new Context();
    const graph = new RealtimeAudioGraph({
      currentTime, rate: 1, getAudioContext: () => context,
    } as unknown as MasterTimelineClock);
    graph.scheduleClip({
      clipId: "clip", trackId: "track", speed: 2, startTime: 10, endTime: 14, mediaOffset: 2,
      audioBuffer: { duration: 30, data: "A" } as unknown as AudioBuffer,
      volume: 1, volumeAutomation: [], pan: 0, effects: [],
    });
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({ offset, duration, rate: 2 });
    expect(Math.max(starts[0].time, context.currentTime)).toBe(context.currentTime + delay);
  },
);

describe("realtime preview rate", () => {
  function preview() {
    vi.stubGlobal("window", { setInterval: vi.fn(() => 1), clearInterval: vi.fn() });
    vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const context = new Context();
    const clock = new MasterTimelineClock({ audioContext: context as unknown as AudioContext });
    clock.setDuration(60);
    clock.seek(10);
    const graph = new RealtimeAudioGraph(clock);
    const clip = {
      clipId: "clip", trackId: "track", speed: 1.5, startTime: 10, endTime: 14, mediaOffset: 2,
      audioBuffer: { duration: 30, data: "A" } as unknown as AudioBuffer,
      volume: 1, volumeAutomation: [{ time: 2, value: 0.75 }], pan: 0, effects: [],
      fadeIn: 1, fadeOut: 1,
    };
    return { context, clock, graph, clip };
  }

  it("changes clock and active sources together without compounding intrinsic clip speed", async () => {
    const { context, clock, graph, clip } = preview();
    graph.setPreviewRate(2);
    await clock.play();
    graph.startScheduler(() => [clip]);
    expect(starts).toEqual([{ time: 5, offset: 2, duration: 6, rate: 3, data: "A" }]);
    expect(ramps).toHaveBeenCalledWith(1, 5.5);
    expect(ramps).toHaveBeenCalledWith(0.75, 6);
    expect(ramps).toHaveBeenCalledWith(0, 7);
    context.currentTime += 0.25;
    expect(clock.currentTime).toBe(10.5);
    graph.setPreviewRate(0.5);
    graph.setPreviewRate(0.5);
    expect(stopSource).toHaveBeenCalledTimes(1);
    expect(clock.currentTime).toBe(10.5);
    expect(starts).toHaveLength(2);
    expect(starts[1]).toEqual({ time: 5.25, offset: 2.75, duration: 5.25, rate: 0.75, data: "A" });
    expect(ramps).toHaveBeenCalledWith(1, 6.25);
    expect(ramps).toHaveBeenCalledWith(0.75, 8.25);
    expect(ramps).toHaveBeenCalledWith(0, 12.25);
    expect(clip.volumeAutomation[0].time).toBe(2);
    context.currentTime += 0.5;
    expect(clock.currentTime).toBe(10.75);
    graph.stopScheduler();
    clock.pause();
    graph.setPreviewRate(1);
    expect(starts).toHaveLength(2);
  });

  it("schedules pre-rendered audio in wall time without scaling its source range", async () => {
    const { clock, graph, clip } = preview();
    graph.setPreviewRate(4);
    await clock.play();
    graph.startScheduler(() => [{ ...clip, speed: 1, startTime: 10.5 }]);
    expect(starts).toEqual([{ time: 5.125, offset: 2, duration: 3.5, rate: 4, data: "A" }]);
    graph.stopScheduler();
    clock.pause();
  });
});

it("isolates in-flight decodes by Blob and stream, and clears negative entries", async () => {
  const cache = new SourceAudioCache();
  const context = new Context() as unknown as BaseAudioContext;
  const old = new Blob(["A"]);
  const current = new Blob(["B"]);
  const silent = new Blob([]);
  const first = cache.load(context, old);
  expect(cache.load(context, old, 0)).toBe(first);
  const [a, b, alternate] = await Promise.all([
    first, cache.load(context, current), cache.load(context, current, 1),
  ]);
  expect(cache.get(current)).toBe(b);
  expect(b).not.toBe(a);
  expect(cache.get(current, 1)).toBe(alternate);
  expect(alternate).not.toBe(b);
  cache.delete(current, 1);
  expect(cache.get(current, 1)).toBeUndefined();
  expect(cache.get(current)).toBe(b);
  await cache.load(context, silent);
  expect(cache.get(silent)).toBeNull();
  cache.clear();
  expect(cache.get(silent)).toBeUndefined();
  expect(cache.get(current)).toBeUndefined();
});

// Short PCM ramps let the test identify individual source samples across cuts.
const pcm = (samples: Float32Array) => ({
  numberOfChannels: 1, length: samples.length, sampleRate: 4, getChannelData: () => samples,
} as unknown as AudioBuffer);
const offline = {
  sampleRate: 4, createBuffer: (_channels: number, frames: number) => pcm(new Float32Array(frames)),
} as unknown as BaseAudioContext;

it("reverses only the selected interval, with no duplicate sample at a window boundary", async () => {
  const source = pcm(Float32Array.from({ length: 20 }, (_, i) => i));
  const clip = makeTrack("A", { reversed: true, inPoint: 1, outPoint: 3, duration: 2 }).clips[0];
  const samples = async (t: number) => Array.from((await remapClipAudio(offline, source, 0, clip, t, 1)).getChannelData(0));
  expect(mappedSourceRange(clip, 0, 1)).toEqual({ start: 2, duration: 1 });
  expect(await samples(0)).toEqual([11, 10, 9, 8]);
  expect(await samples(1)).toEqual([7, 6, 5, 4]);
  expect(source.getChannelData(0)[11]).toBe(11);
});

it("keeps nonlinear speed windows continuous and mutes only the freeze", async () => {
  const clip = makeTrack("A", {
    inPoint: 2, outPoint: 8, duration: 4,
    speedKeyframes: [
      { id: "a", time: 0, speed: 1, easing: "linear" },
      { id: "b", time: 6, speed: 3, easing: "linear" },
    ],
    freezeFrames: [{ id: "hold", clipId: "A-clip", startTime: 1, duration: 0.5, sourceTime: 4 }],
  }).clips[0];
  const source = pcm(Float32Array.from({ length: 24 }, (_, i) => i + 1));
  const samples = async (t: number, duration: number, part = clip) =>
    Array.from((await remapClipAudio(offline, source, 2, part, t, duration)).getChannelData(0));
  const all = await samples(0, 3);
  expect(all.slice(4, 6)).toEqual([0, 0]);
  expect(all[6]).toBeGreaterThan(all[3]);
  expect(all[11] - all[10]).toBeGreaterThan(all[2] - all[1]);
  expect([...await samples(0, 1.25), ...await samples(1.25, 1.75)]).toEqual(all);
  // Splitting inside a hold must resume at the running clock, even when
  // the user picked a different still image for the freeze.
  const halves = splitClipAt(clip, 1.25, "right");
  const split = [...await samples(0, 1.25, halves[0]), ...await samples(0, 1.75, halves[1])];
  expect(split).toEqual(all);
  const left = mappedSourceRange(clip, 0, 1.25);
  const right = mappedSourceRange(clip, 1.25, 1.75);
  expect(left.start + left.duration).toBeCloseTo(right.start);
});

it("keeps the exact PCM across curve cell jumps and channel reacquisition after yielding", async () => {
  const clip = makeTrack("A", {
    inPoint: 0, outPoint: 1, duration: 1, reversed: true,
    speedKeyframes: [
      { id: "a", time: 0, speed: 0.7, easing: "linear" },
      { id: "b", time: 1, speed: 1.3, easing: "linear" },
    ],
  }).clips[0];
  const sampleRate = 16000;
  const context = {
    sampleRate,
    createBuffer: (_: number, length: number) => pcm(new Float32Array(length)),
  } as unknown as BaseAudioContext;
  let channel = Float32Array.from({ length: sampleRate }, (_, i) => Math.sin(i * 0.01));
  const source = { length: sampleRate, getChannelData: () => channel, numberOfChannels: 1, sampleRate } as unknown as AudioBuffer;
  const expected = await remapClipAudio(context, source, 0, clip, 0, 1, () => undefined);
  const pause = vi.fn(async () => {
    // A simultaneous reader can move the lookup cursor to an unrelated cell.
    mappedSourceRange(clip, 0.9, 0.01);
    const previous = channel;
    channel = previous.slice();
    previous.fill(NaN);
  });
  const result = await remapClipAudio(context, source, 0, clip, 0, 1, pause);
  expect(pause.mock.calls.length).toBeGreaterThan(1);
  expect(result.getChannelData(0).every((v, i) => v === expected.getChannelData(0)[i])).toBe(true);
});

it.each([false, true])("transfers only the curve input window with exact absolute interpolation (reverse=%s)", async reversed => {
  const clip = makeTrack("A", {
    inPoint: 1.0123, outPoint: 7.3456, reversed,
    speedKeyframes: [
      { id: "a", time: 0, speed: 0.7, easing: "linear" },
      { id: "b", time: 6.3, speed: 1.3, easing: "linear" },
    ],
    freezeFrames: [{ id: "freeze", startTime: 2.4, duration: 0.1, sourceTime: 0, clipId: "A-clip" }],
  }).clips[0];
  const rate = 16000;
  const samples = Float32Array.from({ length: rate * 10 }, (_, i) => Math.sin(i * 0.1));
  const context = {
    sampleRate: 22050,
    createBuffer: (_: number, n: number) => pcm(new Float32Array(n)),
  } as unknown as BaseAudioContext;
  const input = { ...pcm(samples), sampleRate: rate };
  const expected = await remapClipAudio(context, input, 0.5, clip, 2.0234, 1);
  const actual = await remapClipAudio(context, input, 0.5, clip, 2.0234, 1, undefined, async job => {
    const copy = copyPcmWindow(job)!;
    expect(copy.clip).not.toHaveProperty("effects");
    expect(copy.firstSample).toBeGreaterThan(0);
    expect(copy.channels[0].length).toBeLessThan(rate * 2);
    const transferred = structuredClone(copy, { transfer: [copy.channels[0].buffer] });
    expect(samples.length).toBe(rate * 10);
    const dst = [new Float32Array(job.frames)];
    await remapSamples(transferred, dst);
    return dst;
  });
  expect(actual.getChannelData(0).every((v, i) => v === expected.getChannelData(0)[i])).toBe(true);
  const fallback = await remapClipAudio(context, input, 0.5, clip, 2.0234, 1, undefined, async () => null);
  expect(fallback.getChannelData(0).every((v, i) => v === expected.getChannelData(0)[i])).toBe(true);
});
