import { describe, expect, it, vi } from "vitest";
import type { InputVideoTrack } from "mediabunny";
import { videoTrackForRendering } from "./video-decode-color";

function fakeTrack(width: number, height: number, colorSpace?: VideoColorSpaceInit, codec = "avc") {
  const config = Object.freeze({
    codec: "avc1.4d001e", description: new Uint8Array([1, 2, 3]), codedWidth: width, codedHeight: height,
    colorSpace: colorSpace && Object.freeze(colorSpace),
  });
  const getDecoderConfig = vi.fn(async () => config);
  const track = Object.freeze({ codedWidth: width, codedHeight: height, codec, getDecoderConfig });
  return { source: track as unknown as InputVideoTrack, config, getDecoderConfig };
}

describe("video decoder color metadata", () => {
  it("uses the native SD matrix for untagged AVC without editing the cached demuxer config", async () => {
    const { source, config } = fakeTrack(480, 270);
    const track = videoTrackForRendering(source);
    const decoder = await track.getDecoderConfig();
    expect(decoder).toEqual({ ...config, colorSpace: { matrix: "smpte170m" } });
    expect(decoder?.description).toBe(config.description);
    expect(config.colorSpace).toBeUndefined();
    expect(await source.getDecoderConfig()).toBe(config);
  });

  it.each([
    { matrix: "bt709", primaries: "bt709", fullRange: false },
    { matrix: "bt470bg", transfer: "smpte170m" },
    { primaries: "bt709" },
    { transfer: "iec61966-2-1" },
    { matrix: "smpte170m", fullRange: true },
  ] as VideoColorSpaceInit[])("keeps explicit color tags %o", async (tags) => {
    const { source, config } = fakeTrack(480, 270, tags);
    expect(await videoTrackForRendering(source).getDecoderConfig()).toBe(config);
  });

  it("preserves the declared signal range when filling a missing matrix", async () => {
    const { source } = fakeTrack(270, 480, { fullRange: true });
    expect((await videoTrackForRendering(source).getDecoderConfig())?.colorSpace)
      .toEqual({ matrix: "smpte170m", fullRange: true });
  });

  it.each([
    [1280, 720, "avc"], [720, 1280, "avc"], [1920, 1080, "avc"],
    [480, 270, "vp9"], [480, 270, "hevc"],
  ] as const)("does not change %sx%s %s", (w, h, codec) => {
    const { source, getDecoderConfig } = fakeTrack(w, h, undefined, codec);
    expect(videoTrackForRendering(source)).toBe(source);
    expect(getDecoderConfig).not.toHaveBeenCalled();
  });
});
