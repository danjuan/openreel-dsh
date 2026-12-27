import { afterEach, expect, it, vi } from "vitest";
import type { Clip, MediaItem, Project, Track } from "../types";
import { trackHasAudioItems, trackHasVisualItems } from "../timeline/timeline-items";
import { AudioEngine } from "./audio-engine";

vi.mock("../media/extract-audio", () => ({
  extractAudioWav: async (blob: Blob) => blob,
}));

const transform = {
  position: { x: 0, y: 0 }, scale: { x: 1, y: 1 },
  anchor: { x: 0.5, y: 0.5 }, rotation: 0, opacity: 1,
};

function media(id: string, type: MediaItem["type"], sample: number): MediaItem {
  return {
    id, name: id, type, fileHandle: null, thumbnailUrl: null, waveformData: null,
    blob: new Blob([new Uint8Array([sample])]),
    metadata: {
      duration: 1, width: 1920, height: 1080, frameRate: 30, sampleRate: 48000,
      channels: 1, fileSize: 1, codec: "test", hasVideo: type === "video", hasAudio: true,
    },
  };
}

function track(id: string, type: Track["type"], clip: Partial<Clip>): Track {
  return {
    id, type, name: id, transitions: [], locked: false, hidden: false, muted: false, solo: false,
    clips: [{
      id: id + "-clip", trackId: id, mediaId: id, startTime: 0, duration: 1, inPoint: 0, outPoint: 1,
      transform, keyframes: [], effects: [], audioEffects: [], volume: 1, ...clip,
    }],
  };
}

afterEach(() => { vi.unstubAllGlobals(); });

it("keeps the video visible and schedules only the separated WAV in the preview and export mixer", async () => {
  const scheduled: number[] = [];
  const node = () => ({ connect: () => {}, disconnect: () => {} });
  const param = () => ({
    value: 0, cancelScheduledValues: () => {}, setValueAtTime: () => {}, linearRampToValueAtTime: () => {},
  });
  class WebAudio {
    destination = {};
    createGain() { return { ...node(), gain: param() }; }
    createStereoPanner() { return { ...node(), pan: param() }; }
    createBufferSource() {
      return {
        ...node(), buffer: null as { sample: number } | null, playbackRate: param(),
        start() { if (this.buffer) scheduled.push(this.buffer.sample); },
      };
    }
    async decodeAudioData(bytes: ArrayBuffer) {
      return { duration: 1, sample: new Uint8Array(bytes)[0] };
    }
    async startRendering() { return { duration: 1 }; }
  }
  vi.stubGlobal("AudioContext", WebAudio);
  vi.stubGlobal("OfflineAudioContext", WebAudio);

  const source = track("video", "video", { volume: 4 });
  const wav = track("wav", "audio", { metadata: { separatedFromClipId: source.clips[0].id } });
  const original: Project = {
    id: "project", name: "Audio check", createdAt: 1, modifiedAt: 1,
    settings: { width: 1920, height: 1080, frameRate: 30, sampleRate: 48000, channels: 1 },
    timeline: { duration: 1, tracks: [source, wav], subtitles: [], markers: [] },
    mediaLibrary: { items: [media("video", "video", 7), media("wav", "audio", 11)] },
  };
  const mixer = new AudioEngine();
  await mixer.initialize();
  await mixer.renderAudio(original, 0, 1);
  expect(scheduled.splice(0)).toEqual([7, 11]);

  const separated: Project = {
    ...original,
    timeline: { ...original.timeline, tracks: [{
      ...source, clips: [{ ...source.clips[0], metadata: { audioDetached: true } }],
    }, wav] },
  };
  expect(trackHasVisualItems(separated, "video")).toBe(true);
  expect(trackHasAudioItems(separated, "video")).toBe(false);
  expect(trackHasAudioItems(separated, "wav")).toBe(true);
  await mixer.renderAudio(separated, 0, 1);
  expect(scheduled).toEqual([11]);
});
