import type { InputAudioTrack } from "mediabunny";

// An MP4 edit may skip more PCM than fits in the first AAC access unit.
// Some muxers stretch just that unit's duration to cover the entire edit.
// Starting a decoder at PTS 0 then discards one unit, not all the samples
// specified by the edit. The remainder is in source seconds, before trims,
// resampling or playback speed. Never estimate this from leading silence.
export async function aacPrerollRemainder(track: InputAudioTrack): Promise<number> {
  if (track.codec !== "aac" || track.internalCodecId !== "mp4a") return 0;
  const rate = track.sampleRate;
  if (!Number.isSafeInteger(rate) || rate <= 0 || track.timeResolution !== rate) return 0;
  const { EncodedPacketSink, AudioSampleSink } = await import("mediabunny");
  const packets = new EncodedPacketSink(track);
  const first = await packets.getFirstPacket({ metadataOnly: true });
  if (!first || first.timestamp >= 0) return 0;
  const skip = Math.round(-first.timestamp * rate);
  // Ordinary AAC-LC priming (including a multi-packet pre-roll) already
  // has the right timestamps. Also reject unbounded/malformed edits.
  if (skip <= 960 || skip > 4 * 1024 || Math.round(first.duration * rate) !== skip) return 0;
  const next = await packets.getNextPacket(first, { metadataOnly: true });
  if (!next || next.timestamp !== 0) return 0;
  const frames = Math.round(next.duration * rate);
  if ((frames !== 1024 && frames !== 960) || skip <= frames ||
      (await track.getDecoderConfig())?.codec !== "mp4a.40.2") return 0;
  // Verify that the long packet contains only one decoded frame. In
  // particular, don't remove a genuine multi-frame packet or a time gap.
  const decoded = await new AudioSampleSink(track).getSample(first.timestamp);
  if (!decoded) return 0;
  try {
    return decoded.sampleRate === rate && decoded.numberOfFrames === frames
      ? (skip - frames) / rate
      : 0;
  } finally {
    decoded.close();
  }
}
