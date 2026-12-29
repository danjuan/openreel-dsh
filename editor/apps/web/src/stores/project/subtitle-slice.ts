import { piEditorLabel } from "../../pi/editor-copy";
import { captionBatchCount } from "../../dsh/caption-limits";
import { v4 as uuidv4 } from "uuid";
import type { StoreApi } from "zustand";
import type { ProjectState } from "../project-store";
import { useEngineStore } from "../engine-store";
import {
  calculateProjectDuration,
  recordTrackEdit,
  speedForClip,
  splitCaptionIntoSingleLineCues,
  TitleEngine,
  withUniversalTracksCapability,
  type Clip,
  type ClipMetadata,
  type Project,
  type Subtitle,
  type TextClip,
  type Track,
} from "@openreel/core";
import { groupTrackPair } from "./track-slice";

type Get = StoreApi<ProjectState>["getState"];
type Set = StoreApi<ProjectState>["setState"];
export const isCaptionsTrack = (track: Track) => track.role === "captions" || track.name === "Captions";

const cloudSource = "openreel-transcription";

// A clip SRT starts at the trimmed source's in-point. Use the playback
// clock so that reimporting a downloaded SRT also works after retiming.
function clipCaptionTimes(clip: Clip, cues: Subtitle[]) {
  const clock = speedForClip(clip);
  const length = Math.max(0, clip.outPoint - clip.inPoint);
  function localTime(offset: number) {
    if (!clip.speedKeyframes?.length && !clip.freezeFrames?.length) {
      const local = (clip.reversed ? length - offset : offset) / clock.getClipSpeed(clip.id);
      return Math.min(clip.duration, local);
    }
    // The moving source clock is monotone even when a freeze displays
    // another frame. Invert it to sub-microsecond precision.
    let lo = 0, hi = clip.duration;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      const value = clock.movingSourceTime(clip.id, mid);
      if (clip.reversed ? value > offset : value < offset) lo = mid;
      else hi = mid;
    }
    return hi;
  }
  return cues.flatMap(cue => {
    const start = Math.max(0, cue.startTime);
    const end = Math.min(length, cue.endTime);
    if (!(start < end)) return [];
    const from = localTime(clip.reversed ? end : start);
    const to = localTime(clip.reversed ? start : end);
    return to > from ? [{ ...cue, startTime: clip.startTime + from, endTime: clip.startTime + to }] : [];
  }).sort((a, b) => a.startTime - b.startTime);
}

// Title rendering only breaks at explicit newlines. Fit dialogue to the
// project's safe area, including scripts with no spaces between words.
function captionLayout({ width, height }: Project["settings"]) {
  const base = Math.max(1, Math.floor(Math.min(height * 0.055, width * 0.058)));
  const limit = width * 0.88;
  const context = typeof OffscreenCanvas === "undefined" ? null : new OffscreenCanvas(1, 1).getContext("2d");
  if (context) context.font = 'bold ' + base + 'px "Inter"';
  const measure = (value: string) => context?.measureText(value).width || Array.from(value).length * base;
  return (text: string) => {
    const lines = text.split("\n").flatMap(paragraph => {
      const full = measure(paragraph);
      if (full <= limit) return [paragraph];
      const target = Math.min(limit, full / Math.ceil(full / limit) + base * 0.5);
      const rows: string[] = [];
      let line = "";
      for (const token of paragraph.match(/[a-zA-Z0-9'’-]+|./gu) ?? []) {
        if (line && measure(line + token) > target) {
          rows.push(line.trimEnd());
          line = "";
        }
        if (line || token.trim()) line += token;
      }
      return line ? [...rows, line] : rows;
    });
    const widest = Math.max(1, ...lines.map(measure));
    const fontSize = Math.max(1, Math.floor(Math.min(base, base * limit / widest, height * 0.2 / (1.2 * lines.length))));
    return { text: lines.join("\n"), style: { fontSize, strokeWidth: Math.max(1, fontSize / 22) } };
  };
}

/** Preview and apply must agree on precisely which titles will be replaced. */
export function cloudCaptionImpact(project: Project, clip: Clip) {
  const { tracks, subtitles } = project.timeline;
  const source = tracks.find(track => track.id === clip.trackId);
  const rows = tracks.filter(isCaptionsTrack);
  const rowIds = new Set(rows.map(track => track.id));
  const writable = new Set(tracks.filter(track => !track.locked).map(track => track.id));
  const overlaps = (start: number, end: number) =>
    start < clip.startTime + clip.duration && end > clip.startTime;
  const replaceIds: string[] = [];
  const occupied = new Set<string>();
  const replacedRows = new Set<string>();
  let locked = !source || source.locked;
  let keptOverlapCount = subtitles.filter(cue => overlaps(cue.startTime, cue.endTime)).length;
  for (const title of project.textClips ?? []) {
    occupied.add(title.trackId);
    if (title.metadata?.captionSource === cloudSource && title.metadata.captionSourceClipId === clip.id) {
      replaceIds.push(title.id);
      replacedRows.add(title.trackId);
      if (!writable.has(title.trackId)) locked = true;
    } else if (rowIds.has(title.trackId) && overlaps(title.startTime, title.startTime + title.duration)) {
      keptOverlapCount++;
    }
  }
  // Avoid merging the source with an unrelated track group or whole-project subtitles.
  const target = rows.find(row => replacedRows.has(row.id) && (!row.groupId || row.groupId === source?.groupId))
    ?? rows.find(row => row.groupId && row.groupId === source?.groupId)
    ?? rows.find(row => !row.groupId && !occupied.has(row.id));
  return { replaceIds, keptOverlapCount, locked: locked || !!target?.locked, targetTrackId: target?.id };
}

export type SubtitleSlice = Pick<
  ProjectState,
  | "addSubtitle"
  | "removeSubtitle"
  | "updateSubtitle"
  | "getSubtitle"
  | "importSRT"
  | "prepareCloudCaptions"
  | "prepareCloudCaptionBatch"
  | "exportSRT"
  | "applySubtitleStylePreset"
  | "getSubtitleStylePresets"
>;

export function createSubtitleSlice(set: Set, get: Get): SubtitleSlice {
  type CloudEntry = Parameters<ProjectState["prepareCloudCaptionBatch"]>[0][number];
  type ManualEntry = { cues: Omit<Subtitle, "id">[]; metadata?: ClipMetadata };

  function buildCloudCaptions(project: Project, { clipId: sourceClipId, cues }: CloudEntry) {
    const source = project.timeline.tracks.flatMap(track => track.clips).find(clip => clip.id === sourceClipId);
    if (!source || !cues.length) return;
    // Each service response can contain 500 cues. The preview combines all
    // batches into one edit, even for a clip played at a different speed.
    const duration = source.outPoint - source.inPoint;
    if (!Number.isFinite(duration) || duration <= 0 || cues.length > 500 * captionBatchCount(duration)) return;
    const impact = cloudCaptionImpact(project, source);
    if (impact.locked) return;
    const captions: Omit<Subtitle, "id">[] = [];
    for (const { text, startTime, endTime } of cues) {
      if (typeof text !== "string" || !text.trim() || text.length > 4096 ||
          !Number.isFinite(startTime) || !Number.isFinite(endTime) ||
          startTime < 0 || startTime >= source.duration || endTime <= startTime || endTime > source.duration + 1e-6) return;
      captions.push({
        text: text.trim(), startTime: source.startTime + startTime,
        endTime: source.startTime + Math.min(source.duration, endTime),
      });
    }
    return buildCaptions(project, captions, { captionSource: cloudSource, captionSourceClipId: sourceClipId }, impact);
  }

  function buildCaptions(
    project: Project, cues: Omit<Subtitle, "id">[], metadata?: ClipMetadata, cloud?: ReturnType<typeof cloudCaptionImpact>,
  ) {
    if (!cues.length) return;
    const previous = project.textClips ?? [];
    let tracks = project.timeline.tracks;
    // Keep whole-project imports off clip groups, even when the two entry
    // points are used in reverse order. Reuse manually positioned empty rows.
    const bound = typeof metadata?.captionSourceClipId === "string";
    const globalRows = new Set(previous.filter(clip =>
      clip.metadata?.captionSource && !clip.metadata.captionSourceClipId,
    ).map(clip => clip.trackId));
    const existing = cloud
      ? tracks.find(track => track.id === cloud.targetTrackId)
      : tracks.find(track => isCaptionsTrack(track) && (bound ? !globalRows.has(track.id) : !track.groupId));
    if (existing?.locked) return;
    const captions: Track = existing ?? {
      id: `track-${uuidv4()}`, name: piEditorLabel("Captions"),
      type: "video", mode: "standard", role: "captions",
      clips: [], transitions: [], locked: false, hidden: false, muted: false, solo: false,
    };
    if (!existing) tracks = [captions, ...tracks];
    if (bound) {
      const source = tracks.find(track =>
        track.clips.some(clip => clip.id === metadata.captionSourceClipId),
      );
      if (!source) return;
      tracks = groupTrackPair(tracks, source, captions);
    }

    // Build new titles in isolation. A cloud save may still fail or conflict,
    // so neither live overlays nor history can change until apply().
    const builder = new TitleEngine();
    const layout = cloud && captionLayout(project.settings);
    const removed = cloud?.replaceIds.length ? new Set(cloud.replaceIds) : undefined;
    const added = cues.map(({ startTime, endTime, text, style }) => builder.createTextClip({
      id: `text-${uuidv4()}`, trackId: captions.id, startTime, duration: endTime - startTime, text,
      transform: cloud ? { position: { x: 0.5, y: 0.86 } } : undefined,
      style: style ? {
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        color: style.color,
        backgroundColor: style.backgroundColor || undefined,
      } : undefined,
      ...(layout && layout(text)),
      metadata: metadata && { ...metadata },
    }));
    const textClips = previous.filter(title => !removed?.has(title.id)).concat(added);
    return { project: { ...project, timeline: { ...project.timeline, tracks }, textClips }, added, removed };
  }

  function prepareCaptions(entries: readonly (ManualEntry | CloudEntry)[]) {
    const { actionHistory } = get();
    const titleEngine = useEngineStore.getState().getTitleEngine();
    if (!titleEngine || !entries.length) return;
    // Each clip sees the rows and bindings created by earlier clips. Publish
    // just one diff, including replacements, after the whole batch validates.
    const project = get().getFullProject();
    let draft = project;
    const added: TextClip[] = [];
    const removed = new Set<string>();
    for (const entry of entries) {
      const part = "clipId" in entry
        ? buildCloudCaptions(draft, entry)
        : buildCaptions(draft, entry.cues, entry.metadata);
      if (!part) return;
      draft = part.project;
      for (const clip of part.added) added.push(clip);
      for (const id of part.removed ?? []) removed.add(id);
    }
    const updated = withUniversalTracksCapability({ ...draft, modifiedAt: Date.now() });
    const next = { ...updated, timeline: { ...updated.timeline, duration: calculateProjectDuration(updated) } };
    const record = (history: ProjectState["actionHistory"]) =>
      recordTrackEdit(history, project.timeline.tracks, next.timeline.tracks, piEditorLabel("Captions"), {
        added, removed, before: project, after: next,
      });
    return {
      project: next,
      record,
      apply() {
        record(actionHistory);
        titleEngine.loadTextClips(next.textClips ?? []);
        set({
          project: { ...next, mediaLibrary: get().project.mediaLibrary },
          clipRedoStack: [], templateRedoStack: [], redoJournal: [],
        });
      },
    };
  }

  return {
    addSubtitle: async (subtitle, metadata) => {
      prepareCaptions([{ cues: [subtitle], metadata }])?.apply();
    },

    removeSubtitle: (subtitleId) => {
      void get().executeAction({
        type: "subtitle/remove",
        id: uuidv4(),
        timestamp: Date.now(),
        params: { subtitleId },
      });
    },

    updateSubtitle: (subtitleId, updates) => {
      const current = get().project.timeline.subtitles.find(
        (s) => s.id === subtitleId,
      );
      if (!current) return;
      void get().executeAction({
        type: "subtitle/replace",
        id: uuidv4(),
        timestamp: Date.now(),
        params: { subtitleId, subtitle: { ...current, ...updates } },
      });
    },

    getSubtitle: (subtitleId) =>
      get().project.timeline.subtitles.find((s) => s.id === subtitleId),

    importSRT: async (
      srtContent: string,
      options?: Parameters<ProjectState["importSRT"]>[1],
      current?: () => boolean,
    ) => {
      const { actionExecutor } = get();
      const subtitleEngine = await useEngineStore.getState().getSubtitleEngine();
      const { project } = get();
      if (get().actionExecutor !== actionExecutor || (current && !current())) {
        return { success: false, errors: ["Project changed during caption import."] };
      }
      const { result } = subtitleEngine.importSRT(project.timeline, srtContent);
      const errorMessages = result.errors.map(
        (err: { line: number; message: string }) =>
          `Line ${err.line}: ${err.message}`,
      );

      if (result.subtitles.length === 0) {
        return {
          success: false,
          errors:
            errorMessages.length > 0
              ? errorMessages
              : ["No valid subtitles were found in this SRT file."],
        };
      }

      const maxWordsPerLine = options?.maxWordsPerLine;
      let cues = maxWordsPerLine
        ? result.subtitles.flatMap(subtitle => splitCaptionIntoSingleLineCues(
            subtitle.text, subtitle.startTime, subtitle.endTime, maxWordsPerLine,
          ).map(cue => ({ ...subtitle, text: cue.text, startTime: cue.startTime, endTime: cue.endTime })))
        : result.subtitles;
      if (options?.timeBase === "clip") {
        const track = project.timeline.tracks.find(row => row.clips.some(clip => clip.id === options.sourceClipId));
        const source = track?.clips.find(clip => clip.id === options.sourceClipId);
        if (!source || track?.locked) return { success: false, errors: ["Choose a clip on an unlocked track."] };
        const mapped = clipCaptionTimes(source, cues);
        for (let i = mapped.length; i < cues.length; i++) errorMessages.push("Subtitle outside the selected clip.");
        if (!mapped.length) return { success: false, errors: errorMessages };
        cues = mapped;
      }
      const plan = prepareCaptions([{ cues, metadata: {
        captionSource: normalizedCaptionSource(srtContent),
        captionSourceClipId: options?.sourceClipId,
        captionMaxWordsPerLine: maxWordsPerLine,
      } }]);
      if (!plan) errorMessages.push("The captions track is locked or unavailable.");
      plan?.apply();
      return { success: !!plan, errors: errorMessages };
    },

    prepareCloudCaptions: (clipId, cues) => prepareCaptions([{ clipId, cues }]),
    prepareCloudCaptionBatch: entries => {
      const ids = new Set(entries.map(entry => entry.clipId));
      if (ids.size !== entries.length || entries.some(entry => !entry.clipId)) return;
      return prepareCaptions(entries);
    },

    exportSRT: async () => {
      const subtitleEngine = await useEngineStore
        .getState()
        .getSubtitleEngine();
      const { project } = get();
      const captionsTrackIds = new Set(
        project.timeline.tracks
          .filter(isCaptionsTrack)
          .map((track) => track.id),
      );
      const subtitles = get()
        .getAllTextClips()
        .filter(
          (clip) =>
            captionsTrackIds.has(clip.trackId) ||
            typeof clip.metadata?.captionSource === "string",
        )
        .map((clip) => ({
          id: clip.id,
          text: clip.text,
          startTime: clip.startTime,
          endTime: clip.startTime + clip.duration,
          style: {
            fontFamily: clip.style.fontFamily,
            fontSize: clip.style.fontSize,
            color: clip.style.color,
            backgroundColor: clip.style.backgroundColor ?? "transparent",
            position: "bottom" as const,
          },
        }));
      return subtitleEngine.exportSRT({ ...project.timeline, subtitles });
    },

    applySubtitleStylePreset: async (presetName: string) => {
      const { actionExecutor } = get();
      const subtitleEngine = await useEngineStore.getState().getSubtitleEngine();
      const titleEngine = useEngineStore.getState().getTitleEngine();
      const preset = subtitleEngine.getStylePreset(presetName);
      if (!titleEngine || !preset || actionExecutor !== get().actionExecutor) return false;

      const { project, actionHistory } = get();
      const tracks = project.timeline.tracks;
      const editable = new Set(tracks.filter(row => isCaptionsTrack(row) && !row.locked).map(row => row.id));
      const previous = titleEngine.getAllTextClips();
      const styled = new Set<string>();
      const { fontFamily, fontSize, color, backgroundColor } = preset;
      const textClips = previous.map(clip => {
        if (!editable.has(clip.trackId)) return clip;
        const style = clip.style;
        if (style.fontFamily === fontFamily && style.fontSize === fontSize &&
            style.color === color && style.backgroundColor === backgroundColor) return clip;
        styled.add(clip.id);
        return { ...clip, style: { ...style, fontFamily, fontSize, color, backgroundColor } };
      });
      if (!styled.size) return previous.some(clip => editable.has(clip.trackId));
      const next = { ...project, modifiedAt: Date.now(), textClips };
      recordTrackEdit(actionHistory, tracks, tracks, piEditorLabel("Captions"), {
        styled, before: { ...project, textClips: previous }, after: next,
      });
      titleEngine.loadTextClips(textClips);
      set({ project: next, clipRedoStack: [], templateRedoStack: [], redoJournal: [] });
      return true;
    },

    getSubtitleStylePresets: async () => {
      const subtitleEngine = await useEngineStore
        .getState()
        .getSubtitleEngine();
      return subtitleEngine.getStylePresets();
    },
  };
}

function normalizedCaptionSource(content: string): "srt" | "vtt" {
  return content.replace(/^\uFEFF/, "").trimStart().startsWith("WEBVTT")
    ? "vtt"
    : "srt";
}
