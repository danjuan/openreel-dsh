import { assertRippleTarget, planRippleTrim } from "../../../../../src/edits/index.js";
import { usesChinesePiEditorCopy as zh } from "../pi/editor-copy-runtime";
import { useProjectStore } from "../stores/project-store";
import { useTimelineStore } from "../stores/timeline-store";

export function rippleTrimMinimum(clipId: string) {
  return assertRippleTarget(useProjectStore.getState().getFullProject(), clipId);
}

// Both the timeline dialog and the named operation commit one track patch.
// Only the captions actually retimed or removed belong in its undo record.
export function applyRippleTrim(clipId: string, edge: "start" | "end", seconds: number) {
  const store = useProjectStore.getState();
  const before = store.getFullProject();
  const after = planRippleTrim(before, clipId, edge, seconds);
  const previous = new Map(before.textClips?.map(clip => [clip.id, clip]));
  const added = (after.textClips ?? []).filter(clip => {
    if (previous.get(clip.id) !== clip) return true;
    previous.delete(clip.id);
    return false;
  });
  const captions = previous.size ? { before, after, removed: new Set(previous.keys()), added } : undefined;
  useTimelineStore.getState().pause();
  store.applyTrackEdit(after.timeline.tracks, zh() ? "裁短并接上" : "Ripple trim", after.modifiedAt, captions);
}
