import { v4 as uuid } from "uuid";
import { captionSourceDuration, extractCaptionAudio, extractCaptionBatch, planCaptionBatches,
  singleRequestSeconds, type CaptionBatch, type CaptionPart } from "./caption-audio";
import { captionBatchCount, captionBatchLimit, captionOverlap } from "./caption-limits";
import { mergeCaptionBatches, splitAtPauses } from "./caption-merge";
import { captionText } from "./caption-script";
import type { Clip, MediaItem } from "@openreel/core";

// Checkpoint times use the trimmed source, never the clip position or speed.
export interface CaptionTask {
  automatic?: boolean;
  jobId?: string;
  token: string;
  updatedAt: number;
  clipId: string;
  source: string;
  language: Language;
  endpoint: string;
  batches: CaptionBatch[];
  completed: Cue[][];
  // Offset and cues are relative to the first unfinished batch. Only
  // completed requests are saved, never PCM or an in-flight response.
  partial?: { nextStart: number; cues: Cue[] };
}

export type Language = "auto" | "zh" | "en";
export type Settings = { endpoint: string | null; version: string; suggestedEndpoint?: string | null };
export type Cue = { text: string; startTime: number; endTime: number };
export type Preview = { cues: Cue[]; srt: string; version: string };
export interface SavedCaption {
  jobId: string;
  clipId: string;
  language: Language;
  totalBatches: number;
  captionCount: number;
  savedRevision: number;
}
export interface CaptionBridge {
  signal: AbortSignal;
  readInput?(inputId: string, offset: number, signal: AbortSignal): Promise<{
    name: string; type: string; size?: number; base64: string; done: boolean;
  }>;
  settings(signal: AbortSignal): Promise<Settings>;
  configure(version: string, endpoint: string | null, signal: AbortSignal): Promise<Settings>;
  transcribe(version: string, audio: Uint8Array, language: Language, signal: AbortSignal, intranetOnly?: boolean): Promise<Omit<Preview, "version">>;
}
export interface CaptionRun {
  intranetOnly?: boolean;
  jobId?: string;
  bridge: CaptionBridge;
  clip: Clip;
  media: MediaItem;
  language: Language;
  task?: CaptionTask;
  prepareDraft: () => Promise<void>;
  persist: (task?: CaptionTask, current?: () => boolean) => Promise<void>;
  signal: AbortSignal;
  isCurrent: () => Promise<boolean>;
}

export interface CaptionReview extends CaptionRun {
  replaceCount: number;
  keptCount: number;
  finish: (preview?: Preview) => void;
}

// Register only controls the owner has already made available. In particular
// neither approval (send audio / save titles) is reachable via this interface.
export interface CaptionControls {
  settings(): void;
  language: Language;
  configured: boolean;
  status: "loading" | "settings_required" | "awaiting_upload" | "running" | "review" | "retry" | "preview_ready";
  completedBatches: number;
  totalBatches: number;
  captionCount?: number;
  failure?: string;
  listen(index: number): void;
  download(): void;
  resume(): void;
  clear(stillActive: () => Promise<boolean>, current: () => boolean): Promise<boolean>;
}
export const captionControls = new WeakMap<CaptionReview, CaptionControls>();

export function sourceKey(clip: Clip, media: MediaItem) {
  return JSON.stringify([1, media.id, media.sourceRevision, media.blob?.size, clip.inPoint, clip.outPoint,
    clip.audioTrackIndex ?? 0]);
}

export function matchesTask(task: CaptionTask, clip: Clip, media: MediaItem, language: Language, endpoint: string | null) {
  // Host versions change on restart. Match the normalized endpoint and use the
  // current version for each upload, even when resuming a previous session.
  return task.clipId === clip.id && task.source === sourceKey(clip, media) &&
    task.language === language && task.endpoint === endpoint;
}

function validCues(cues: Cue[], duration: number) {
  return Array.isArray(cues) && cues.length <= 500 && cues.every(cue =>
    cue && typeof cue.text === "string" && cue.text.trim() && cue.text.length <= 4096 &&
    Number.isFinite(cue.startTime) && Number.isFinite(cue.endTime) && cue.startTime >= 0 &&
    cue.endTime > cue.startTime && cue.endTime <= duration + 1 / 16000);
}

// Never use invalid saved boundaries to choose which audio to send.
export function validTask(task: CaptionTask) {
  if (!task?.token || !task.clipId || !task.endpoint || !["auto", "zh", "en"].includes(task.language) ||
      (task.jobId !== undefined && (typeof task.jobId !== "string" || !/^[\da-f-]{36}$/i.test(task.jobId))) ||
      !Array.isArray(task.batches) || !task.batches.length || !Array.isArray(task.completed) ||
      task.completed.length > task.batches.length) return false;
  if (task.partial !== undefined) {
    const batch = task.batches[task.completed.length];
    if (!batch || !task.partial || !Number.isFinite(task.partial.nextStart) || task.partial.nextStart <= 0 ||
        task.partial.nextStart >= batch.end - batch.start || !validCues(task.partial.cues, task.partial.nextStart)) return false;
  }
  return task.batches.every((batch, i) => {
    const previous = task.batches[i - 1];
    return batch && Number.isFinite(batch.start) && Number.isFinite(batch.end) &&
      batch.end > batch.start && batch.end - batch.start <= captionBatchLimit &&
      (i === 0 ? batch.start === 0 : batch.start > previous.start && batch.start === previous.end - captionOverlap &&
        batch.end > previous.end);
  }) && task.completed.every((cues, i) => validCues(cues, task.batches[i].end - task.batches[i].start));
}

export const captionFailure = (code: string) => Object.assign(new Error(code), { code });

export async function generateCaptions(
  review: CaptionRun, settings: Settings, language: Language, saved: CaptionTask | undefined,
  progress: (task?: CaptionTask) => void,
  previewOnly = false,
): Promise<Preview> {
  const { clip, media, signal, bridge } = review;
  if (!settings.endpoint) throw captionFailure("caption-endpoint");
  const { endpoint, version } = settings;
  async function check() {
    signal.throwIfAborted();
    if (!await review.isCurrent()) throw captionFailure("caption-stale");
    signal.throwIfAborted();
  }
  async function upload(audio: Uint8Array) {
    await check();
    const response = review.intranetOnly
      ? await bridge.transcribe(version, audio, language, signal, true)
      : await bridge.transcribe(version, audio, language, signal);
    await check();
    return response;
  }
  async function record(next?: CaptionTask) {
    await check();
    await review.persist(next);
    progress(next);
  }

  const duration = captionSourceDuration(clip, media);
  if (previewOnly && (duration <= singleRequestSeconds || !saved || !validTask(saved) ||
      !matchesTask(saved, clip, media, language, endpoint) || saved.completed.length !== saved.batches.length)) {
    throw captionFailure("caption-progress");
  }
  async function recognize() {
    await check();
    if (duration <= singleRequestSeconds) return upload(await extractCaptionAudio(clip, media, signal));
    let task = saved && matchesTask(saved, clip, media, language, endpoint) ? saved : undefined;
    let first: CaptionPart[] | undefined;
    if (!task && duration <= captionBatchLimit) {
      first = await extractCaptionBatch(clip, media, signal, { start: 0, end: duration });
      // Keep the original single-response SRT, including BOM and line endings.
      if (first.length === 1) return upload(first[0].audio);
    }
    await review.prepareDraft();
    if (!task) {
      const batches = await planCaptionBatches(clip, media, signal);
      task = { token: uuid(), updatedAt: Date.now(), clipId: clip.id, source: sourceKey(clip, media),
        ...(review.jobId && { jobId: review.jobId }),
        language, endpoint, batches, completed: [] };
      await record(task);
    }
    const { batches } = task;
    if (!validTask(task) || batches.at(-1)!.end !== duration || batches.length !== captionBatchCount(duration)) {
      throw captionFailure("caption-progress");
    }
    if (task === saved) progress(task);
    for (let i = task.completed.length; i < batches.length; i++) {
      const parts = first ?? await extractCaptionBatch(clip, media, signal, batches[i]);
      const offset = task.partial?.nextStart ?? 0;
      const from = parts.findIndex(part => part.start === offset);
      if (from < 0) throw captionFailure("caption-progress");
      let cues: Cue[] = task.partial?.cues ?? [];
      for (let j = from; j < parts.length; j++) {
        const { start, audio, hasSignal, pauses, tailEnd } = parts[j];
        let response: Cue[];
        try {
          response = (await upload(audio)).cues;
        } catch (error) {
          // Only an empty SubRip response counts as no speech. Never publish
          // the preceding parts on transport errors or invalid transcripts.
          if ((error as { code?: string })?.code !== "openreel/caption-empty") throw error;
          response = [];
        }
        // Work on the request clock before saving a checkpoint. A trailing
        // line sharing the preceding sentence's fading syllable has no
        // independent audio. Keep the syllable with the preceding sentence.
        const audible = response.filter(cue => hasSignal(cue.startTime, cue.endTime));
        const last = audible.at(-1);
        const previous = audible.at(-2);
        if (last && previous && previous.endTime === last.startTime &&
            previous.endTime - previous.startTime >= 1) {
          const end = tailEnd?.(last.startTime);
          // A short reply may start just before the service boundary. Check
          // for preceding speech outside the 250 ms tail itself and reject
          // recent pauses even if background noise set the signal flags.
          if (end !== undefined && end > last.startTime && end <= last.endTime &&
              hasSignal(last.startTime - 0.4, last.startTime - 0.25) &&
              !pauses.some(p => p.end <= last.startTime && p.end > last.startTime - 0.4)) {
            audible.splice(-2, 2, { ...previous, endTime: end });
          }
        }
        const lines = audible.flatMap(cue => splitAtPauses(cue, pauses));
        cues = cues.concat(lines.map(cue => ({
          text: cue.text, startTime: start + cue.startTime, endTime: start + cue.endTime,
        })));
        const next = parts[j + 1];
        if (!validCues(cues, next?.start ?? batches[i].end - batches[i].start)) throw captionFailure("caption-srt");
        task = { ...task, token: uuid(), ...(review.jobId && { jobId: review.jobId }), updatedAt: Date.now(),
          partial: next ? { nextStart: next.start, cues } : undefined,
          completed: next ? task.completed : [...task.completed, cues] };
        await record(task);
      }
    }
    await check();
    const { completed } = task;
    const result = mergeCaptionBatches(batches.map((batch, i) => ({ ...batch, cues: completed[i] })));
    if (!result.cues.length) {
      await record();
      throw captionFailure("caption-empty");
    }
    return result;
  }

  const result = await recognize();
  const speed = clip.speed ?? 1;
  const convert = captionText(language, result.srt);
  return { version, srt: convert(result.srt), cues: result.cues.map(cue => ({
    text: convert(cue.text), startTime: cue.startTime / speed, endTime: Math.min(clip.duration, cue.endTime / speed),
  })) };
}
