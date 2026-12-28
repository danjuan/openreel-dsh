import type { Clip } from "../types/timeline";
import { speedForClip } from "../video/speed-engine";

export function needsAudioRemap(clip: Clip): boolean {
  return Boolean(clip.reversed || clip.speedKeyframes?.length || clip.freezeFrames?.length);
}

/** The moving source range needed for this render window, in increasing order. */
export function mappedSourceRange(clip: Clip, offset: number, duration: number) {
  const clock = speedForClip(clip);
  const boundary = (time: number) => {
    // A freeze displays an arbitrary frame. Resume sound at the moving position.
    for (const hold of clock.getFreezeFrames(clip.id)) {
      if (time >= hold.startTime && time < hold.startTime + hold.duration) {
        time = hold.startTime + hold.duration;
      }
    }
    return clip.inPoint + clock.getSourceTimeAtPlaybackTime(clip.id, time);
  };
  const first = boundary(offset);
  const last = boundary(offset + duration);
  return { start: Math.min(first, last), duration: Math.abs(last - first) };
}

/** Render only the requested timeline window. Never mutate a shared decoded buffer. */
export function remapClipAudio(
  context: BaseAudioContext,
  input: AudioBuffer,
  sourceOrigin: number,
  clip: Clip,
  offset: number,
  duration: number,
): AudioBuffer {
  const clock = speedForClip(clip);
  const rate = context.sampleRate;
  const result = context.createBuffer(input.numberOfChannels, Math.max(1, Math.ceil(rate * duration)), rate);
  const src = Array.from({ length: input.numberOfChannels }, (_, i) => input.getChannelData(i));
  const dst = src.map((_, i) => result.getChannelData(i));
  const min = Math.max(0, Math.round((clip.inPoint - sourceOrigin) * input.sampleRate));
  const max = Math.min(input.length, Math.round((clip.outPoint - sourceOrigin) * input.sampleRate)) - 1;
  if (max < min) return result;
  const holds = Boolean(clip.freezeFrames?.length);
  for (let frame = 0; frame < result.length; frame++) {
    const time = offset + frame / rate;
    if (holds && clock.getFreezeFrameAtTime(clip.id, time)) continue;
    const local = clock.getSourceTimeAtPlaybackTime(clip.id, time);
    // Reverse starts at the last sample BEFORE the exclusive out point.
    const position = (clip.inPoint + local - sourceOrigin) * input.sampleRate - (clip.reversed ? 1 : 0);
    if (position < min - 1 || position > max + 1) continue;
    const sample = Math.max(min, Math.min(max, position));
    const left = Math.floor(sample);
    const right = Math.min(left + 1, max);
    const fraction = sample - left;
    for (let channel = 0; channel < src.length; channel++) {
      const data = src[channel];
      dst[channel][frame] = data[left] + (data[right] - data[left]) * fraction;
    }
  }
  return result;
}
