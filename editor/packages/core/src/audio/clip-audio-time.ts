import { audioWorkSlice } from "./audio-work";
import type { Clip } from "../types/timeline";
import { speedForClip } from "../video/speed-engine";

export function needsAudioRemap(clip: Clip): boolean {
  return Boolean(clip.reversed || clip.speedKeyframes?.length || clip.freezeFrames?.length);
}

type Timing = Parameters<typeof speedForClip>[0];

/** The moving source range needed for this render window, in increasing order. */
export function mappedSourceRange(clip: Timing, offset: number, duration: number) {
  const clock = speedForClip(clip);
  const boundary = (time: number) => clip.inPoint + clock.movingSourceTime(clip.id, time);
  const first = boundary(offset);
  const last = boundary(offset + duration);
  return { start: Math.min(first, last), duration: Math.abs(last - first) };
}

export interface PcmWindow {
  clip: Timing;
  offset: number;
  frames: number;
  rate: number;
  sourceOrigin: number;
  sourceRate: number;
  sourceLength: number;
  firstSample: number;
  channels: Float32Array[];
}

export type AudioRemapper = (window: PcmWindow) => Promise<Float32Array[] | null>;

/** Copy just the accessed interval. Keep global sample indices so splitting
 * into windows never changes the rounding of a fractional or reverse cut. */
export function copyPcmWindow(job: PcmWindow): PcmWindow | null {
  const { clip, offset, frames, rate, sourceOrigin, sourceRate, sourceLength, channels } = job;
  const range = mappedSourceRange(clip, offset, frames / rate);
  // One sample before a reversed out point plus one interpolation neighbor.
  const first = Math.max(0, Math.floor((range.start - sourceOrigin) * sourceRate) - 2);
  const end = Math.min(sourceLength, Math.ceil((range.start + range.duration - sourceOrigin) * sourceRate) + 2);
  const bytes = (end - first + frames) * channels.length * Float32Array.BYTES_PER_ELEMENT;
  if (end <= first || bytes > 16 * 1024 * 1024) return null;
  const { id, inPoint, outPoint, speed, reversed, speedKeyframes, freezeFrames } = clip;
  return {
    ...job, firstSample: first, channels: channels.map(data => data.slice(first, end)),
    clip: { id, inPoint, outPoint, speed, reversed, speedKeyframes, freezeFrames },
  };
}

/** Common kernel for worker previews and cooperative rendering/export. */
export async function remapSamples(
  job: PcmWindow,
  dst: Float32Array[],
  checkpoint?: ReturnType<typeof audioWorkSlice>,
  input?: AudioBuffer,
): Promise<void> {
  const { clip, rate, channels: src, offset, sourceOrigin, sourceRate, sourceLength, firstSample } = job;
  const clock = speedForClip(clip);
  const min = Math.max(0, Math.floor((clip.inPoint - sourceOrigin) * sourceRate));
  const max = Math.min(sourceLength, Math.ceil((clip.outPoint - sourceOrigin) * sourceRate)) - 1;
  if (max < min) return;
  const holds = Boolean(clip.freezeFrames?.length);
  for (let frame = 0; frame < job.frames; frame++) {
    if (checkpoint && frame % 4096 === 0) {
      const pause = checkpoint();
      if (pause) {
        await pause;
        // Another Web Audio source may have acquired the cached channel data.
        if (input) for (let i = 0; i < src.length; i++) src[i] = input.getChannelData(i);
      }
    }
    const time = offset + frame / rate;
    if (holds && clock.getFreezeFrameAtTime(clip.id, time)) continue;
    const local = clock.movingSourceTime(clip.id, time);
    // Reverse starts at the last sample BEFORE the exclusive out point.
    const position = (clip.inPoint + local - sourceOrigin) * sourceRate - (clip.reversed ? 1 : 0);
    if (position < min - 1 || position > max + 1) continue;
    const sample = Math.max(min, Math.min(max, position));
    const left = Math.floor(sample);
    const right = Math.min(left + 1, max);
    const fraction = sample - left;
    for (let channel = 0; channel < src.length; channel++) {
      const data = src[channel];
      const a = data[left - firstSample];
      dst[channel][frame] = a + (data[right - firstSample] - a) * fraction;
    }
  }
}

/** Render only the requested timeline window. Never transfer shared source PCM. */
export async function remapClipAudio(
  context: BaseAudioContext,
  input: AudioBuffer,
  sourceOrigin: number,
  clip: Clip,
  offset: number,
  duration: number,
  checkpoint = audioWorkSlice(),
  remap?: AudioRemapper,
): Promise<AudioBuffer> {
  const rate = context.sampleRate;
  const frames = Math.max(1, Math.ceil(rate * duration));
  const result = context.createBuffer(input.numberOfChannels, frames, rate);
  const source = () => Array.from({ length: input.numberOfChannels }, (_, i) => input.getChannelData(i));
  const job: PcmWindow = {
    clip, offset, frames, rate, sourceOrigin, sourceRate: input.sampleRate,
    sourceLength: input.length, firstSample: 0, channels: source(),
  };
  const dst = job.channels.map((_, i) => result.getChannelData(i));
  if (remap && frames >= 4096) {
    const mapped = await remap(job);
    if (mapped) {
      dst.forEach((channel, index) => channel.set(mapped[index]));
      return result;
    }
    job.channels = source();
  }
  await remapSamples(job, dst, checkpoint, input);
  return result;
}
