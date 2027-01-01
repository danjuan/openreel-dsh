import { Blob as NodeBlob, Buffer } from "node:buffer";
import { createClip, type MediaItem } from "@openreel/core";
import * as preroll from "@openreel/core/media/aac-preroll";
import { ALL_FORMATS, BufferSource, Input } from "mediabunny";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { captionSourceDuration, extractCaptionAudio, extractCaptionBatch, planCaptionBatches } from "./caption-audio";
import { captionBatchCount } from "./caption-limits";
import { encodeCaptionFlac } from "./flac";

// jsdom's Blob is missing the streaming interface used by MediaBunny.
beforeEach(() => { vi.stubGlobal("Blob", NodeBlob); });
afterEach(() => { vi.unstubAllGlobals(); });

const clip = { ...createClip("dialogue", "audio", 9, 0.0625), inPoint: 0.125, outPoint: 0.25, speed: 2 };
const signal = new AbortController().signal;

function stereoWav(duration = 0.5, rate = 48_000, pause?: [number, number]): MediaItem {
  const frames = rate * duration;
  const data = new DataView(new ArrayBuffer(44 + frames * 4));
  data.setUint32(0, 0x52494646); // RIFF
  data.setUint32(4, data.byteLength - 8, true);
  data.setUint32(8, 0x57415645); // WAVE
  data.setUint32(12, 0x666d7420); // fmt
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 2, true);
  data.setUint32(24, rate, true);
  data.setUint32(28, rate * 4, true);
  data.setUint16(32, 4, true);
  data.setUint16(34, 16, true);
  data.setUint32(36, 0x64617461); // data
  data.setUint32(40, frames * 4, true);
  for (let i = 0; i < frames; i++) {
    const selected = i >= rate / 8 && i < rate / 4;
    data.setInt16(44 + i * 4, selected ? 10_000 : -30_000, true);
    data.setInt16(46 + i * 4, selected ? 2_000 : -30_000, true);
  }
  if (pause) new Uint8Array(data.buffer, 44).fill(0, pause[0] * rate * 4, pause[1] * rate * 4);
  return {
    id: clip.mediaId, name: "dialogue.wav", type: "audio", blob: new Blob([data]),
    fileHandle: null, thumbnailUrl: null, waveformData: null,
    metadata: {
      duration, width: 0, height: 0, frameRate: 0, codec: "pcm",
      channels: 2, sampleRate: rate, fileSize: data.byteLength, hasAudio: true,
    },
  };
}

it("includes only the trimmed source at its original speed, mixed to mono", async () => {
  const bytes = await extractCaptionAudio(clip, stereoWav(), signal);
  const input = new Input({ formats: ALL_FORMATS, source: new BufferSource(bytes) });
  try {
    const track = await input.getPrimaryAudioTrack();
    expect(track).toMatchObject({ codec: "flac", sampleRate: 16_000, numberOfChannels: 1 });
    expect(await track?.computeDuration()).toBe(0.125);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    expect(view.getBigUint64(18) & ((1n << 36n) - 1n)).toBe(2000n);
    // One verbatim frame. No samples from the loud adjacent material may leak in.
    const pcm = Array.from({ length: 2000 }, (_, i) => view.getInt16(51 + i * 2));
    expect(Math.min(...pcm)).toBeGreaterThanOrEqual(5999);
    expect(Math.max(...pcm)).toBeLessThanOrEqual(6001);
  } finally {
    input.dispose();
  }
});

it("maps both clip boundaries into the decoder clock without shifting batch timing", async () => {
  const media = stereoWav();
  const expected = await extractCaptionAudio(clip, media, signal);
  const batch = { start: 0.03125, end: 0.09375 };
  const expectedBatch = await extractCaptionAudio(clip, media, signal, batch);
  const offset = 1920 / 48000;
  const shifted = { ...clip, inPoint: clip.inPoint - offset, outPoint: clip.outPoint - offset };
  expect(await extractCaptionAudio(shifted, media, signal)).not.toEqual(expected);
  const correction = vi.spyOn(preroll, "aacPrerollRemainder").mockResolvedValue(offset);
  try {
    expect(await extractCaptionAudio(shifted, media, signal)).toEqual(expected);
    expect(await extractCaptionAudio(shifted, media, signal, batch)).toEqual(expectedBatch);
  } finally {
    correction.mockRestore();
  }
});

it("counts source seconds, keeps exact five minutes intact, and avoids short tails", async () => {
  const media = stereoWav(605, 8_000);
  const plan = (duration: number) => planCaptionBatches({
    ...clip, outPoint: clip.inPoint + duration, duration: duration / 2,
  }, media, signal);
  expect(await plan(300)).toEqual([{ start: 0, end: 300 }]);
  const fractional = { ...clip, inPoint: 212.003, outPoint: 512.003, duration: 150 };
  expect(captionBatchCount(fractional.outPoint - fractional.inPoint)).toBe(1);
  expect(await planCaptionBatches(fractional, media, signal)).toEqual([{ start: 0, end: 300 }]);
  expect(await plan(300.001)).toEqual([{ start: 0, end: 292 }, { start: 290, end: 300.001 }]);
  expect(await plan(598)).toEqual([{ start: 0, end: 300 }, { start: 298, end: 598 }]);
  expect(captionBatchCount(3600)).toBe(13);
  expect(captionBatchCount(0.125)).toBe(1);
});

it("centers the overlap in a quiet pause in the trimmed source and can decode just a saved window", async () => {
  const media = stereoWav(605, 8_000, [299, 300]);
  const long = { ...clip, inPoint: 3.5, outPoint: 603.5, duration: 300 };
  expect(captionSourceDuration(long, media)).toBe(600);
  const plan = await planCaptionBatches(long, media, signal);
  expect(plan).toEqual([{ start: 0, end: 297 }, { start: 295, end: 592 }, { start: 590, end: 600 }]);
  const tail = await extractCaptionAudio(long, media, signal, plan[2]);
  expect(new DataView(tail.buffer, tail.byteOffset).getBigUint64(18) & ((1n << 36n) - 1n)).toBe(160_000n);
  const parts = await extractCaptionBatch(long, media, signal, { start: 295.5, end: 295.625 });
  expect(parts).toHaveLength(1);
  const [silent] = parts;
  expect(silent.audio).toEqual(encodeCaptionFlac(new Float32Array(2000)));
  expect(silent.hasSignal(0, 0.125)).toBe(false);
});

it("filters only digital silence and keeps very quiet samples at batch-relative times", async () => {
  const media = stereoWav(0.5, 16_000, [0, 0.5]);
  const data = new DataView(await media.blob!.arrayBuffer());
  const selected = { ...clip, outPoint: 0.5, duration: 0.1875 };
  const batch = { start: 0.125, end: 0.33 };
  // With the in-point applied, this window begins 250 ms into the file.
  for (const [ms, value] of [[2, 2], [5, -2], [125, -3], [203, 3]]) {
    const offset = 44 + (250 + ms) * 16 * 4;
    data.setInt16(offset, value, true);
    data.setInt16(offset + 2, value, true);
  }
  const source = { ...media, blob: new Blob([data]) };
  const parts = await extractCaptionBatch(selected, source, signal, batch);
  expect(parts).toHaveLength(1);
  const [{ audio, hasSignal }] = parts;
  expect(audio).toEqual(await extractCaptionAudio(selected, source, signal, batch));
  expect(hasSignal(0, 0.12)).toBe(false);
  expect(hasSignal(0.12, 0.13)).toBe(true);
  expect(hasSignal(0.13, 0.2)).toBe(false);
  expect(hasSignal(0.13, 0.205)).toBe(true); // Final partial 10 ms window.
});

// 10 ms levels measured across two synthetic utterances that the service
// segmented mid-vowel. Use stereo PCM with no dependency on a TTS engine.
const fades = [
  [-15, -15, -16, -17, -17, -16, -16, -18, -16, -19, -18, -19, -21, -24, -27, -35, -43, -52, -59, -65, -72, -76],
  [-15, -16, -16, -16, -18, -19, -17, -17, -19, -17, -18, -17, -19, -18, -21, -19, -22, -23, -27, -33, -37, -41, -49, -71, -76],
];

async function ending(levels: number[], seconds = 5, lastSample = 0, firstSpeechEnd = 0) {
  const media = stereoWav(seconds, 16_000, [firstSpeechEnd, seconds]);
  const wav = new DataView(await media.blob!.arrayBuffer());
  const write = (frame: number, sample: number) => {
    wav.setInt16(44 + 4 * frame, sample, true);
    wav.setInt16(46 + 4 * frame, sample, true);
  };
  levels.forEach((db, i) => {
    const amplitude = Math.round(32768 * 10 ** (db / 20));
    for (let j = 0; j < 160; j++) write((197 + i) * 160 + j, j % 2 ? amplitude : -amplitude);
  });
  if (lastSample) write((wav.byteLength - 44) / 4 - 1, lastSample);
  const selected = { ...clip, inPoint: 0, outPoint: seconds, duration: seconds / 2 };
  const [part] = await extractCaptionBatch(selected, { ...media, blob: new Blob([wav]) }, signal, { start: 0, end: seconds });
  return part;
}

it.each([0, 1])("retains the end of a continuous, fading syllable at boundary %i", async i => {
  const part = await ending(fades[i]);
  expect(part.hasSignal(2, 2.1)).toBe(true);
  expect(part.tailEnd?.(2)).toBe(i === 0 ? 2.14 : 2.19);
  expect(part.tailEnd?.(1.8)).toBeUndefined();
  expect(part.tailEnd?.(2.4)).toBeUndefined();
});

it("distinguishes a reply after a pause even if its fade straddles the cue boundary", async () => {
  const part = await ending(fades[0], 20, 0, 1);
  expect(part.pauses).toEqual([{ start: 1, end: 1.97 }]);
  expect(part.hasSignal(1.6, 1.75)).toBe(false);
  expect(part.hasSignal(2, 2.14)).toBe(true);
  expect(part.tailEnd?.(2)).toBe(2.14);
});

it("preserves quiet responses, new onsets, abrupt cuts and final partial windows", async () => {
  const [fade] = fades;
  for (const levels of [
    fade.map(level => level - 25), [...fade.slice(0, 6), -38, -34, ...fade],
    [...fade, -Infinity, -Infinity, -65], [...fade.slice(0, 8), -Infinity],
    [-18, -18, -18, -38, ...fade], [...Array(20).fill(-15), ...fade],
  ]) {
    expect((await ending(levels)).tailEnd?.(2)).toBeUndefined();
  }
  expect((await ending(fade, 3)).tailEnd?.(2)).toBeUndefined();
  const quiet = await ending(fade, 5.005, 3);
  expect(quiet.hasSignal(5, 5.005)).toBe(true);
  expect(quiet.tailEnd?.(2)).toBeUndefined();
});

it("partitions frequent dialogue at pauses without losing, repeating or leaking any source samples", async () => {
  const rate = 16_000;
  const media = stereoWav(66, rate);
  const wav = new DataView(await media.blob!.arrayBuffer());
  const selected = { ...clip, inPoint: 1.125, outPoint: 64.125, duration: 31.5 };
  const batch = { start: 0.875, end: 63 };
  // Source seconds 2–64.125. Keep the loud audio outside the selection as a guard.
  const pcm = new Float32Array((batch.end - batch.start) * rate);
  for (let i = 0; i < pcm.length; i++) {
    // Vary every audible sample. Each four-second cycle starts with a pause.
    const value = i % (4 * rate) < rate ? 0 : 2_000 + i % 19_999;
    const offset = 44 + (2 * rate + i) * 4;
    wav.setInt16(offset, value, true);
    wav.setInt16(offset + 2, value, true);
    pcm[i] = value / 32768;
  }
  const parts = await extractCaptionBatch(selected, { ...media, blob: new Blob([wav]) }, signal, batch);
  expect(parts.map(part => part.start)).toEqual([0, 20.3, 40.3]);
  for (const [i, part] of parts.entries()) {
    const start = Math.round(part.start * rate);
    const end = i + 1 < parts.length ? Math.round(parts[i + 1].start * rate) : pcm.length;
    expect(Buffer.compare(part.audio, encodeCaptionFlac(pcm.subarray(start, end)))).toBe(0);
    expect(part.hasSignal(0, 0.3)).toBe(false);
    expect(part.hasSignal(1, 2)).toBe(true);
  }
});

it.each([
  { duration: 30, pause: [19, 21] as [number, number] },
  { duration: 45, pause: undefined },
  { duration: 45, pause: [19.75, 20.25] as [number, number] },
  { duration: 45, pause: [0, 45] as [number, number] },
])("keeps a single request for a short or unbroken window of $duration seconds, pause $pause", async ({ duration, pause }) => {
  const media = stereoWav(duration, 16_000, pause);
  const selected = { ...clip, inPoint: 0, outPoint: duration, duration: duration / 2 };
  const parts = await extractCaptionBatch(selected, media, signal, { start: 0, end: duration });
  expect(parts.map(part => part.start)).toEqual([0]);
  expect(Buffer.compare(parts[0].audio, await extractCaptionAudio(selected, media, signal))).toBe(0);
});

it("never creates extra silence-only requests inside one long pause", async () => {
  const media = stereoWav(90, 16_000, [18, 78]);
  const selected = { ...clip, inPoint: 0, outPoint: 90, duration: 45 };
  const parts = await extractCaptionBatch(selected, media, signal, { start: 0, end: 90 });
  expect(parts.map(part => part.start)).toEqual([0, 20]);
  expect(parts[0].hasSignal(0, 18)).toBe(true);
  expect(parts[1].hasSignal(0, 58)).toBe(false);
  expect(parts[1].hasSignal(58, 70)).toBe(true);
});

it.each([[285, 301], [293, 295]])("keeps two requests even when quiet from %i to %i", async (from, to) => {
  const media = stereoWav(600, 8_000, [from, to]);
  const long = { ...clip, inPoint: 0, outPoint: 597.75, duration: 597.75 / 2 };
  expect(await planCaptionBatches(long, media, signal)).toEqual([
    { start: 0, end: 300 }, { start: 298, end: 597.75 },
  ]);
});

it("aborts planning and rejects invalid saved cuts before decoding", async () => {
  const media = stereoWav();
  const long = { ...clip, inPoint: 0, outPoint: 310, duration: 155 };
  const stop = new AbortController();
  const pending = planCaptionBatches(long, media, stop.signal);
  stop.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  for (const batch of [
    { start: -1, end: 0.1 }, { start: 0, end: 300.001 }, { start: 8, end: 7 },
    { start: 0, end: Number.NaN }, { start: 301, end: 311 },
  ]) {
    await expect(extractCaptionAudio(long, media, signal, batch)).rejects.toThrow("Could not read audio");
  }
});

it("writes multibyte frame numbers and the last partial block within the service size limit", async () => {
  const bytes = encodeCaptionFlac(new Float32Array(300 * 16_000));
  expect(bytes.length).toBeLessThan(16 * 1024 * 1024);
  const input = new Input({ formats: ALL_FORMATS, source: new BufferSource(bytes) });
  try {
    expect(await input.computeDuration()).toBeCloseTo(300);
  } finally {
    input.dispose();
  }
});

it("rejects invalid, detached and non-linear windows and respects cancellation", async () => {
  const media = stereoWav();
  for (const changes of [
    { reversed: true }, { speed: 0 }, { audioTrackIndex: 1 }, { metadata: { audioDetached: true } },
    { inPoint: -0.01 }, { outPoint: 301, duration: 301 }, { outPoint: 0.5 }, { mediaId: "different" },
  ]) {
    await expect(extractCaptionAudio({ ...clip, ...changes }, media, signal)).rejects.toThrow();
  }
  const stop = new AbortController();
  const pending = extractCaptionAudio(clip, media, stop.signal);
  stop.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});

it("does not fabricate silence for missing audio or a cut past the end of the source", async () => {
  const media = stereoWav();
  await expect(extractCaptionAudio(clip, { ...media, blob: null }, signal)).rejects.toThrow("Could not read audio");
  await expect(extractCaptionAudio(clip, { ...media, metadata: { ...media.metadata, hasAudio: false } }, signal))
    .rejects.toThrow("Could not read audio");
  await expect(extractCaptionAudio({ ...clip, inPoint: 0.5, outPoint: 0.625 }, media, signal))
    .rejects.toThrow("Could not read audio");
});
