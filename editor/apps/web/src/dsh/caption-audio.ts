import type { Clip, MediaItem } from "@openreel/core";
import { aacPrerollRemainder } from "@openreel/core/media/aac-preroll";
import { ALL_FORMATS, AudioSampleSink, BlobSource, Input, type AudioSample } from "mediabunny";
import { captionBatchCount, captionBatchLimit, captionOverlap, normalizeCaptionDuration } from "./caption-limits";
import { captionSampleRate, encodeCaptionFlac } from "./flac";

const decodeError = "Could not read audio from this clip.";
/** Seconds from the selected source in-point, before playback speed is applied. */
export type CaptionBatch = { start: number; end: number };

/** A decoded packet can straddle either cut. Copy just the selected frames
 * before downmixing, preserving time gaps and excluding adjacent dialogue. */
function mixPacket(sample: AudioSample, clip: Pick<Clip, "inPoint" | "outPoint">, output: Float32Array) {
  const { timestamp, sampleRate, numberOfChannels: channels } = sample;
  const first = Math.max(0, Math.ceil((clip.inPoint - timestamp) * sampleRate - 1e-6));
  const end = Math.min(sample.numberOfFrames, Math.ceil((clip.outPoint - timestamp) * sampleRate - 1e-6));
  if (end <= first) return 0;
  const pcm = new Float32Array((end - first) * channels);
  sample.copyTo(pcm, { planeIndex: 0, format: "f32", frameOffset: first, frameCount: end - first });

  // Average by overlap with each 16 kHz interval, even across packet boundaries.
  const ratio = captionSampleRate / sampleRate;
  const offset = (timestamp - clip.inPoint) * captionSampleRate;
  for (let frame = first, index = 0; frame < end; frame++) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel++) sum += pcm[index++];
    const from = offset + frame * ratio;
    const to = Math.min(output.length, from + ratio);
    for (let i = Math.max(0, Math.floor(from)); i < to; i++) {
      output[i] += (sum / channels) * (Math.min(i + 1, to) - Math.max(i, from));
    }
  }
  return Math.min(output.length, Math.ceil(offset + end * ratio - 1e-6));
}

export function captionSourceDuration(clip: Clip, media: MediaItem): number {
  if (clip.metadata?.audioDetached) throw new Error("Choose the separated audio clip for automatic captions.");
  const speed = clip.speed ?? 1;
  if (clip.reversed || clip.speedKeyframes?.length || clip.freezeFrames?.length ||
      !Number.isFinite(speed) || speed <= 0 || (clip.audioTrackIndex ?? 0) !== 0) {
    throw new Error("Automatic captions need forward clips with a constant speed and primary audio.");
  }
  const duration = normalizeCaptionDuration(clip.outPoint - clip.inPoint);
  if (!Number.isSafeInteger(Math.ceil(duration * captionSampleRate)) || clip.inPoint < 0 || duration < 0.001 ||
      !Number.isFinite(clip.duration) || duration > clip.duration * speed + 1e-6) {
    throw new Error(decodeError);
  }
  if (clip.mediaId !== media.id || media.type === "image" || media.isPlaceholder ||
      !media.blob || media.metadata.hasAudio === false) {
    throw new Error(decodeError);
  }

  return duration;
}

async function withSink<T>(media: MediaItem, signal: AbortSignal, read: (sink: AudioSampleSink, preroll: number) => Promise<T>) {
  const input = new Input({ source: new BlobSource(media.blob!), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack();
    signal.throwIfAborted();
    if (!track) throw new Error(decodeError);
    const preroll = await aacPrerollRemainder(track);
    signal.throwIfAborted();
    return await read(new AudioSampleSink(track), preroll);
  } catch {
    signal.throwIfAborted();
    throw new Error(decodeError);
  } finally {
    input.dispose();
  }
}

async function decodeWindow(sink: AudioSampleSink, clip: Clip, batch: CaptionBatch, signal: AbortSignal, preroll: number) {
  // Shift both boundaries into the decoder's clock, keeping batch times
  // and the returned subtitles relative to the original clip.
  const cut = { inPoint: clip.inPoint + batch.start + preroll, outPoint: Math.min(clip.outPoint, clip.inPoint + batch.end) + preroll };
  const output = new Float32Array(Math.ceil((batch.end - batch.start) * captionSampleRate - 1e-6));
  let length = 0;
  // Warm up compressed decoders (particularly the MP3 bit reservoir) locally.
  // mixPacket discards every frame before the in-point.
  for await (const sample of sink.samples(Math.max(0, cut.inPoint - 0.25), cut.outPoint)) {
    try {
      signal.throwIfAborted();
      length = Math.max(length, mixPacket(sample, cut, output));
    } finally {
      sample.close();
    }
  }
  signal.throwIfAborted();
  return output.subarray(0, length);
}

// Center the overlap in a pause of at least 10 quiet frames (~310 ms).
// Prefer enough silence for both edges of the overlap, then the latest cut.
function pauseEnd(samples: Float32Array, probe: CaptionBatch, earliestEnd: number) {
  const framesPerSecond = 32;
  const size = captionSampleRate / framesPerSecond;
  let quietFrames = 0;
  let bestMargin = 5;
  let end = probe.end;
  for (let offset = 0; offset + size <= samples.length; offset += size) {
    let energy = 0;
    for (let i = offset; i < offset + size; i++) energy += samples[i] ** 2;
    quietFrames = energy / size < 0.0001 ? quietFrames + 1 : 0; // -40 dBFS RMS
    const margin = Math.min(Math.floor(quietFrames / 2), framesPerSecond * captionOverlap / 2);
    if (margin < bestMargin) continue;
    const center = probe.start + (offset + size) / captionSampleRate - margin / framesPerSecond;
    const candidate = center + captionOverlap / 2;
    if (candidate < earliestEnd || candidate > probe.end) continue;
    bestMargin = margin;
    end = candidate;
  }
  return end;
}

/** Only probe the last few seconds near each possible cut. Keep the minimum
 * request count, a fixed overlap, and at least 10 seconds for the final batch. */
export async function planCaptionBatches(clip: Clip, media: MediaItem, signal: AbortSignal): Promise<CaptionBatch[]> {
  signal.throwIfAborted();
  const duration = captionSourceDuration(clip, media);
  const count = captionBatchCount(duration);
  if (count === 1) return [{ start: 0, end: duration }];
  return withSink(media, signal, async (sink, preroll) => {
    const batches: CaptionBatch[] = [];
    let start = 0;
    for (let remaining = count - 1; remaining > 0; remaining--) {
      signal.throwIfAborted();
      const latest = Math.min(start + captionBatchLimit, Math.floor(duration - 10 + captionOverlap));
      const searchSeconds = 8;
      const earliest = Math.max(latest - searchSeconds, duration - remaining * (captionBatchLimit - captionOverlap));
      const probe = { start: latest - searchSeconds - captionOverlap, end: latest };
      const end = earliest >= latest ? latest : pauseEnd(await decodeWindow(sink, clip, probe, signal, preroll), probe, earliest);
      batches.push({ start, end });
      start = end - captionOverlap;
    }
    batches.push({ start, end: duration });
    return batches;
  });
}

async function readCaptionSamples(
  clip: Clip, media: MediaItem, signal: AbortSignal, batch?: CaptionBatch,
) {
  signal.throwIfAborted();
  const duration = captionSourceDuration(clip, media);
  const cut = batch ?? { start: 0, end: duration };
  if (!Number.isFinite(cut.start) || !Number.isFinite(cut.end) ||
      cut.start < 0 || cut.end > duration || cut.end - cut.start < 0.001 || cut.end - cut.start > captionBatchLimit) {
    throw new Error(decodeError);
  }
  const samples = await withSink(media, signal, (sink, preroll) => decodeWindow(sink, clip, cut, signal, preroll));
  signal.throwIfAborted();
  if (!samples.length) throw new Error(decodeError);
  return samples;
}

export async function extractCaptionAudio(
  clip: Clip, media: MediaItem, signal: AbortSignal, batch?: CaptionBatch,
): Promise<Uint8Array> {
  return encodeCaptionFlac(await readCaptionSamples(clip, media, signal, batch));
}

// Preserve even very quiet speech in a partial 10 ms window.
const windowsPerSecond = 100;
function signalLookup(flags: Uint8Array) {
  return (startTime: number, endTime: number) => {
    const first = Math.max(0, Math.floor(startTime * windowsPerSecond + 1e-8));
    const end = Math.min(flags.length, Math.ceil(endTime * windowsPerSecond - 1e-8));
    for (let i = first; i < end; i++) if (flags[i]) return true;
    return false;
  };
}

// Long stretches of repeated speech can be omitted from an otherwise valid
// service response. Give the recognizer a fresh context at a natural pause.
// Within a batch the cuts partition the actual PCM: no padding, gaps, extra
// overlap or second pass. Keep continuous audio intact if there is no pause.
export const singleRequestSeconds = 30;
const size = captionSampleRate / windowsPerSecond;
const margin = 30; // 300 ms of quiet on each side of a cut.
const pausePower = 10 ** (-48 / 10);
type Pause = { first: number; last: number }; // Exclusive end, in 10 ms frames.

function findPauses(samples: Float32Array) {
  const pauses: Pause[] = [];
  let lastSound = -1;
  for (let i = 0; (i + 1) * size <= samples.length; i++) {
    let energy = 0;
    for (let j = i * size; j < (i + 1) * size; j++) energy += samples[j] ** 2;
    if (energy / size < pausePower) continue;
    if (lastSound >= 0 && i - lastSound - 1 >= 2 * margin) {
      pauses.push({ first: lastSound + 1, last: i });
    }
    lastSound = i;
  }
  return pauses;
}

function requestStarts(length: number, pauses: Pause[]) {
  // Aim for 20 seconds. Keep at least 15 seconds before each cut and
  // 10 seconds for the final request. Ignore leading and trailing silence.
  const starts = [0];
  const frames = Math.floor(length / size);
  let start = 0;
  while (frames - start > singleRequestSeconds * windowsPerSecond) {
    const target = start + 20 * windowsPerSecond;
    let best = Infinity;
    for (const { first, last } of pauses) {
      if (first <= start) continue; // Never cut twice in the same long silence.
      const low = Math.max(first + margin, start + 15 * windowsPerSecond);
      const high = Math.min(last - margin, frames - 10 * windowsPerSecond);
      if (low > high) continue;
      const cut = Math.max(low, Math.min(target, high));
      if (Math.abs(cut - target) < Math.abs(best - target)) best = cut;
      if (cut >= target) break;
    }
    if (!Number.isFinite(best)) break;
    starts.push(best * size);
    start = best;
  }
  return starts;
}

export type CaptionPart = {
  start: number;
  audio: Uint8Array;
  pauses: CaptionBatch[];
  hasSignal: (startTime: number, endTime: number) => boolean;
  tailEnd?: (boundary: number) => number | undefined;
};

// An end-of-request hallucination can start *inside* the last syllable.
// Keep a short power envelope only when at least two seconds of digital
// silence follow. Any later sound, even below the pause detector, counts.
function trailingEnvelope(samples: Float32Array, flags: Uint8Array) {
  const end = flags.lastIndexOf(1) + 1;
  if (!end || samples.length - end * size < 2 * captionSampleRate) return;
  const start = Math.max(0, end - 40);
  const power = new Float32Array(end - start);
  for (let i = start; i < end; i++) {
    let sum = 0;
    for (let j = i * size; j < (i + 1) * size; j++) sum += samples[j] ** 2;
    power[i - start] = sum / size;
  }
  return { start, power };
}

function tailLookup({ start, power }: { start: number; power: Float32Array }) {
  let voiceEnd = power.length;
  while (voiceEnd && power[voiceEnd - 1] < pausePower) voiceEnd--;
  return (boundary: number) => {
    const cut = Math.round(boundary * windowsPerSecond) - start;
    // A single strong syllable crosses the cut, fades in at most 250 ms
    // and leaves at most 100 ms of low-level decay. A distinct onset, a
    // pause or a quiet boundary makes the last subtitle ambiguous. Keep it.
    if (cut < 3 || voiceEnd <= cut || voiceEnd - cut > 25 || power.length - voiceEnd > 10) return;
    const edge = Math.min(...power.subarray(cut - 3, cut + 1));
    if (edge < 1e-3 || power[voiceEnd - 1] > edge / 16) return;
    let floor = edge;
    for (let i = cut; i < power.length; i++) {
      if (power[i] > floor * 4 || (i < voiceEnd && power[i] < pausePower)) return;
      floor = Math.min(floor, power[i]);
    }
    return (start + voiceEnd) / windowsPerSecond;
  };
}

function captionPart(samples: Float32Array, offset: number, pauses: Pause[]): CaptionPart {
  const flags = new Uint8Array(Math.ceil(samples.length / size));
  for (let i = 0; i < flags.length; i++) {
    const end = Math.min((i + 1) * size, samples.length);
    for (let frame = i * size; frame < end; frame++) {
      if (Math.abs(samples[frame]) > 2 / 32768) {
        flags[i] = 1;
        break;
      }
    }
  }
  const envelope = trailingEnvelope(samples, flags);
  return {
    tailEnd: envelope && tailLookup(envelope),
    start: offset / captionSampleRate, audio: encodeCaptionFlac(samples), hasSignal: signalLookup(flags),
    pauses: pauses.filter(p => p.first * size > offset && p.last * size < offset + samples.length)
      .map(p => ({ start: (p.first * size - offset) / captionSampleRate, end: (p.last * size - offset) / captionSampleRate })),
  };
}

export async function extractCaptionBatch(
  clip: Clip, media: MediaItem, signal: AbortSignal, batch: CaptionBatch,
): Promise<CaptionPart[]> {
  const samples = await readCaptionSamples(clip, media, signal, batch);
  const pauses = findPauses(samples);
  const starts = requestStarts(samples.length, pauses);
  return starts.map((offset, i) => captionPart(samples.subarray(offset, starts[i + 1]), offset, pauses));
}
