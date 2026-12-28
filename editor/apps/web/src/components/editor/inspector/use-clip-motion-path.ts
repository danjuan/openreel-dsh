import { useProjectStore } from "../../../stores/project-store";
import type { ClipMotionPath } from "@openreel/core";

export function useClipMotionPath(clipId: string | null) {
  const clip = useProjectStore((state) => {
    if (!clipId) return;
    const { project } = state;
    return state.getClip(clipId)
      ?? project.textClips?.find(c => c.id === clipId)
      ?? project.shapeClips?.find(c => c.id === clipId)
      ?? project.svgClips?.find(c => c.id === clipId)
      ?? project.stickerClips?.find(c => c.id === clipId);
  });
  const settings = useProjectStore(state => state.project.settings);
  const locked = useProjectStore(state =>
    !!clip && state.project.timeline.tracks.some(t => t.id === clip.trackId && t.locked),
  );
  const update = (motionPath: ClipMotionPath | undefined) => {
    if (!clip || locked) return;
    const store = useProjectStore.getState();
    if ("mediaId" in clip) void store.updateClipTransform(clip.id, { motionPath });
    else if ("text" in clip) store.updateTextTransform(clip.id, { motionPath });
    else store.updateShapeTransform(clip.id, { motionPath });
  };
  // Media offsets use project pixels. Text and graphic offsets are fractions of the canvas.
  const normalized = clip && !("mediaId" in clip);
  return {
    clip, path: clip?.transform.motionPath, update, locked,
    width: normalized ? settings.width : 1,
    height: normalized ? settings.height : 1,
  };
}
