import type { Clip } from "@openreel/core";
import { useProjectStore } from "../project-store";

export function setSmoothSlowMotion(clipId: string, enabled: boolean, quality?: Clip["interpolationQuality"]) {
  const store = useProjectStore.getState();
  const clip = store.getClip(clipId);
  if (!clip || (clip.speed ?? 1) >= 1 || store.getTrack(clip.trackId)?.locked) return false;
  const updated = { ...clip, smoothSlowMo: enabled, ...(quality !== undefined && { interpolationQuality: quality }) };
  const tracks = store.project.timeline.tracks.map(row => row.id !== clip.trackId ? row : {
    ...row, clips: row.clips.map(c => c.id === clip.id ? updated : c),
  });
  store.applyTrackEdit(tracks, "Smooth slow motion");
  return true;
}
