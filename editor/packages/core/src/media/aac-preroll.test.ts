import { describe, expect, it, vi } from "vitest";
import type { InputAudioTrack } from "mediabunny";
import { aacPrerollRemainder } from "./aac-preroll";

const close = vi.fn();
function source({
  rate = 44100, skip = 2940, duration = 2940, next = 0, frames = 1024, decoded = 1024,
  codec = "aac", id = "mp4a", profile = "mp4a.40.2",
} = {}) {
  return {
    codec, internalCodecId: id, sampleRate: rate, timeResolution: rate,
    getDecoderConfig: async () => ({ codec: profile }),
    first: { timestamp: -skip / rate, duration: duration / rate },
    next: { timestamp: next / rate, duration: frames / rate },
    sample: { numberOfFrames: decoded, sampleRate: rate, close },
  };
}

vi.mock("mediabunny", () => ({
  EncodedPacketSink: class {
    constructor(private track: ReturnType<typeof source>) {}
    async getFirstPacket() { return this.track.first; }
    async getNextPacket() { return this.track.next; }
  },
  AudioSampleSink: class {
    constructor(private track: ReturnType<typeof source>) {}
    async getSample(timestamp: number) {
      expect(timestamp).toBe(this.track.first.timestamp);
      return this.track.sample;
    }
  },
}));

const remainder = (options: Parameters<typeof source>[0]) =>
  aacPrerollRemainder(source(options) as unknown as InputAudioTrack);

describe("AAC source time", () => {
  it("uses the edit minus the actual decoded unit, in the input clock", async () => {
    close.mockClear();
    expect(await remainder({})).toBe(1916 / 44100);
    expect(await remainder({ rate: 48000, skip: 3200, duration: 3200 })).toBe(2176 / 48000);
    expect(await remainder({ frames: 960, decoded: 960, skip: 1920, duration: 1920 })).toBe(960 / 44100);
    expect(close).toHaveBeenCalledTimes(3);
  });

  it("leaves regular, multi-packet and positive-start edits alone", async () => {
    close.mockClear();
    expect(await remainder({ skip: 0, duration: 1024 })).toBe(0);
    expect(await remainder({ skip: 1024, duration: 1024 })).toBe(0);
    expect(await remainder({ skip: 2988, duration: 1024, next: -1964 })).toBe(0);
    expect(await remainder({ skip: -512, duration: 1024 })).toBe(0);
    expect(await remainder({ next: 256 })).toBe(0);
    expect(close).not.toHaveBeenCalled();
  });

  it("never shifts non-AAC-LC, multi-frame or malformed sources", async () => {
    close.mockClear();
    expect(await remainder({ codec: "opus" })).toBe(0);
    expect(await remainder({ id: "A_AAC" })).toBe(0);
    expect(await remainder({ profile: "mp4a.40.5" })).toBe(0);
    expect(await remainder({ rate: 0 })).toBe(0);
    expect(await remainder({ skip: 441000, duration: 441000 })).toBe(0);
    expect(await remainder({ frames: 0 })).toBe(0);
    expect(await remainder({ decoded: 2048 })).toBe(0);
    expect(close).toHaveBeenCalledTimes(1);
  });
});
