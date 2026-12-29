import type { Project } from "@openreel/core";
import { cloudCaptionImpact } from "../stores/project/subtitle-slice";
import { captionSourceDuration } from "./caption-audio";
import { captionBatchCount } from "./caption-limits";
import { captionFailure, generateCaptions, validTask, type CaptionRun, type CaptionTask,
  type Cue, type Language } from "./caption-batches";
import { captionError } from "./caption-error";
import type { Call } from "./review";

export type CaptionProgress = {
  totalClips: number;
  completedClips: number;
  totalBatches: number;
  completedBatches: number;
  skippedClipIds: string[];
  saving: boolean;
};

export interface AutomaticRequest {
  clipIds: string[];
  language: Language;
  expectedRevision: number;
  jobId: string;
  call: Call;
  update: (value: CaptionProgress) => void;
  cancel: () => void;
}

type Run = Pick<CaptionRun, "bridge" | "signal" | "isCurrent"> & {
  project: Project;
  tasks: Map<string, CaptionTask>;
  save: (id: string, task?: CaptionTask) => Promise<void>;
};

// Generate in selection order. The caller applies the entire set only after
// the last response, so cancellation and service errors cannot leave half an edit.
export async function transcribeSelection(
  { clipIds, language, jobId, update }: AutomaticRequest,
  { project, bridge, signal, tasks, isCurrent, save }: Run,
) {
  const clips = new Map(project.timeline.tracks.flatMap(track => track.clips.map(clip => [clip.id, clip] as const)));
  const media = new Map(project.mediaLibrary.items.map(item => [item.id, item]));
  const selection = clipIds.map(id => {
    const clip = clips.get(id);
    const item = clip && media.get(clip.mediaId);
    if (!clip || !item?.blob || item.type === "image" || item.isPlaceholder) throw captionFailure("caption-audio");
    if (cloudCaptionImpact(project, clip).locked) throw captionFailure("caption-locked");
    const batches = item.metadata.hasAudio === false ? 0 : captionBatchCount(captionSourceDuration(clip, item));
    return { clip, item, batches };
  });
  const totalBatches = selection.reduce((sum, item) => sum + item.batches, 0);
  const skippedClipIds: string[] = [];
  const entries: { clipId: string; cues: Cue[] }[] = [];
  let completedBatches = 0;
  const progress = (partial = 0, saving = false) => update({
    totalClips: selection.length, completedClips: entries.length + skippedClipIds.length,
    totalBatches, completedBatches: completedBatches + partial, skippedClipIds: [...skippedClipIds], saving,
  });
  const check = async () => {
    signal.throwIfAborted();
    if (!await isCurrent()) throw captionFailure("caption-stale");
  };
  progress();
  await check();
  const settings = await bridge.settings(signal);
  if (!settings.endpoint) throw captionFailure("caption-intranet");
  for (const { clip, item, batches } of selection) {
    await check();
    const stored = tasks.get(clip.id);
    const task = stored && validTask(stored) ? stored : undefined;
    // A restored checkpoint for one member must never masquerade as the
    // whole selection. A new batch request can reuse each matching source.
    const checkpointId = selection.length === 1 ? jobId : undefined;
    try {
      if (!batches) throw captionFailure("caption-empty");
      const result = await generateCaptions({
        bridge, signal, clip, media: item, language, jobId: checkpointId, intranetOnly: true,
        isCurrent, prepareDraft: check,
        persist: next => save(clip.id, next && { ...next, automatic: true, jobId: checkpointId }),
      }, settings, language, task, next => progress(next?.completed.length));
      if (!result.cues.length) throw captionFailure("caption-empty");
      entries.push({ clipId: clip.id, cues: result.cues });
    } catch (error) {
      if (captionError(error).code !== "caption-empty") throw error;
      skippedClipIds.push(clip.id);
    }
    completedBatches += batches;
    progress();
  }
  if (!entries.length) throw captionFailure("caption-empty");
  await check();
  const latest = await bridge.settings(signal);
  if (settings.version !== latest.version || settings.endpoint !== latest.endpoint) throw captionFailure("caption-changed");
  await check();
  progress(0, true);
  return { entries, totalBatches };
}
