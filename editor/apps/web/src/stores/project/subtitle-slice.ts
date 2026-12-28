import { piEditorLabel } from "../../pi/editor-copy";
import { v4 as uuidv4 } from "uuid";
import type { StoreApi } from "zustand";
import type { ProjectState } from "../project-store";
import { useEngineStore } from "../engine-store";
import {
  calculateProjectDuration,
  recordTrackEdit,
  splitCaptionIntoSingleLineCues,
  withUniversalTracksCapability,
  type ClipMetadata,
  type Subtitle,
  type Track,
} from "@openreel/core";
import { groupTrackPair } from "./track-slice";

type Get = StoreApi<ProjectState>["getState"];
type Set = StoreApi<ProjectState>["setState"];
export const isCaptionsTrack = (track: Track) => track.role === "captions" || track.name === "Captions";

export type SubtitleSlice = Pick<
  ProjectState,
  | "addSubtitle"
  | "removeSubtitle"
  | "updateSubtitle"
  | "getSubtitle"
  | "importSRT"
  | "exportSRT"
  | "applySubtitleStylePreset"
  | "getSubtitleStylePresets"
>;

export function createSubtitleSlice(set: Set, get: Get): SubtitleSlice {
  function addCaptions(cues: Subtitle[], metadata?: ClipMetadata) {
    const { project, actionHistory } = get();
    const titleEngine = useEngineStore.getState().getTitleEngine();
    if (!titleEngine || !cues.length) return false;
    // Include edits that have not yet been mirrored into the project snapshot.
    const previous = titleEngine.getAllTextClips();
    let tracks = project.timeline.tracks;
    // Keep whole-project imports off clip groups, even when the two entry
    // points are used in reverse order. Reuse manually positioned empty rows.
    const bound = typeof metadata?.captionSourceClipId === "string";
    const globalRows = new Set(previous.filter(clip =>
      clip.metadata?.captionSource && !clip.metadata.captionSourceClipId,
    ).map(clip => clip.trackId));
    const existing = tracks.find(track => isCaptionsTrack(track) &&
      (bound ? !globalRows.has(track.id) : !track.groupId));
    if (existing?.locked) return false;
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
      if (!source) return false;
      tracks = groupTrackPair(tracks, source, captions);
    }

    try {
      const added = cues.map(({ startTime, endTime, text, style }) => titleEngine.createTextClip({
        id: `text-${uuidv4()}`, trackId: captions.id, startTime, duration: endTime - startTime, text,
        style: style ? {
          fontFamily: style.fontFamily,
          fontSize: style.fontSize,
          color: style.color,
          backgroundColor: style.backgroundColor || undefined,
        } : undefined,
        metadata: metadata && { ...metadata },
      }));
      const next = withUniversalTracksCapability({
        ...project, modifiedAt: Date.now(), timeline: { ...project.timeline, tracks },
        textClips: titleEngine.getAllTextClips(),
      });
      recordTrackEdit(actionHistory, project.timeline.tracks, tracks, piEditorLabel("Captions"), {
        added, before: project, after: next,
      });
      set({
        project: { ...next, timeline: { ...next.timeline, duration: calculateProjectDuration(next) } },
        clipRedoStack: [], templateRedoStack: [], redoJournal: [],
      });
      return true;
    } catch (error) {
      titleEngine.loadTextClips(previous);
      throw error;
    }
  }

  return {
    addSubtitle: async (subtitle, metadata) => {
      addCaptions([subtitle], metadata);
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
      options?: { sourceClipId?: string; maxWordsPerLine?: number },
    ) => {
      const { actionExecutor } = get();
      const subtitleEngine = await useEngineStore.getState().getSubtitleEngine();
      const { project } = get();
      if (get().actionExecutor !== actionExecutor) {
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
      const cues = maxWordsPerLine
        ? result.subtitles.flatMap(subtitle => splitCaptionIntoSingleLineCues(
            subtitle.text, subtitle.startTime, subtitle.endTime, maxWordsPerLine,
          ).map(cue => ({ ...subtitle, text: cue.text, startTime: cue.startTime, endTime: cue.endTime })))
        : result.subtitles;
      const success = addCaptions(cues, {
        captionSource: normalizedCaptionSource(srtContent),
        captionSourceClipId: options?.sourceClipId,
        captionMaxWordsPerLine: maxWordsPerLine,
      });
      if (!success) errorMessages.push("The captions track is locked or unavailable.");
      return { success, errors: errorMessages };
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
