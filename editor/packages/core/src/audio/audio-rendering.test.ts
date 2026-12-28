import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Clip, MediaItem, Project, Track } from "../types";
import type { MasterTimelineClock } from "../playback/master-timeline-clock";
import { SourceAudioCache } from "./source-audio-cache";
import { mappedSourceRange, remapClipAudio } from "./clip-audio-time";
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
const param = () => ({
  value: 0, cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {},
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
  vi.stubGlobal("AudioContext", Context);
  vi.stubGlobal("OfflineAudioContext", Context);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("offline audio render windows", () => {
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
      currentTime, getAudioContext: () => context,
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

it("reverses only the selected interval, with no duplicate sample at a window boundary", () => {
  const source = pcm(Float32Array.from({ length: 20 }, (_, i) => i));
  const clip = makeTrack("A", { reversed: true, inPoint: 1, outPoint: 3, duration: 2 }).clips[0];
  const samples = (t: number) => Array.from(remapClipAudio(offline, source, 0, clip, t, 1).getChannelData(0));
  expect(mappedSourceRange(clip, 0, 1)).toEqual({ start: 2, duration: 1 });
  expect(samples(0)).toEqual([11, 10, 9, 8]);
  expect(samples(1)).toEqual([7, 6, 5, 4]);
  expect(source.getChannelData(0)[11]).toBe(11);
});

it("keeps nonlinear speed windows continuous and mutes only the freeze", () => {
  const clip = makeTrack("A", {
    inPoint: 2, outPoint: 8, duration: 4,
    speedKeyframes: [
      { id: "a", time: 0, speed: 1, easing: "linear" },
      { id: "b", time: 6, speed: 3, easing: "linear" },
    ],
    freezeFrames: [{ id: "hold", clipId: "A-clip", startTime: 1, duration: 0.5, sourceTime: 4 }],
  }).clips[0];
  const source = pcm(Float32Array.from({ length: 24 }, (_, i) => i + 1));
  const samples = (t: number, duration: number) =>
    Array.from(remapClipAudio(offline, source, 2, clip, t, duration).getChannelData(0));
  const all = samples(0, 3);
  expect(all.slice(4, 6)).toEqual([0, 0]);
  expect(all[6]).toBeGreaterThan(all[3]);
  expect(all[11] - all[10]).toBeGreaterThan(all[2] - all[1]);
  expect([...samples(0, 1.25), ...samples(1.25, 1.75)]).toEqual(all);
  // Splitting inside a hold must resume at the running clock, even when
  // the user picked a different still image for the freeze.
  const halves = splitClipAt(clip, 1.25, "right");
  const split = halves.flatMap((part, i) =>
    Array.from(remapClipAudio(offline, source, 2, part, 0, i ? 1.75 : 1.25).getChannelData(0)),
  );
  expect(split).toEqual(all);
  const left = mappedSourceRange(clip, 0, 1.25);
  const right = mappedSourceRange(clip, 1.25, 1.75);
  expect(left.start + left.duration).toBeCloseTo(right.start);
});
