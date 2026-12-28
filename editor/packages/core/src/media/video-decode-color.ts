import type { InputVideoTrack } from "mediabunny";

// Untagged SD AVC can take two different paths in Chromium: <video>
// presents BT.601, while the WebCodecs software decoder assumes BT.709.
// Supply only the missing matrix, before any YUV-to-RGB conversion. Use
// coded dimensions, independent of rotation, zoom and export resolution.
export function videoTrackForRendering(track: InputVideoTrack): InputVideoTrack {
  if (track.codec !== "avc" || track.codedWidth > 720 || track.codedHeight > 576) {
    return track;
  }

  // MediaBunny caches both the input track and its decoder config. Give
  // rendering sinks a view retaining InputVideoTrack's prototype and never
  // mutate the original metadata, which is also used for stream copies.
  return Object.create(track, {
    getDecoderConfig: {
      async value(): Promise<VideoDecoderConfig | null> {
        const config = await track.getDecoderConfig();
        const tags = config?.colorSpace;
        if (!config || tags?.matrix || tags?.primaries || tags?.transfer) return config;
        return { ...config, colorSpace: { ...tags, matrix: "smpte170m" } };
      },
    },
  });
}
