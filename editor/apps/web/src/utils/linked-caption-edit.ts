import type { Clip, Project, TextClip } from "@openreel/core";

export interface LinkedCaptionEditStore {
  project: Project;
  getAllTextClips: () => TextClip[];
  updateOverlayClipTiming: (
    clipId: string,
    updates: { startTime?: number; duration?: number },
  ) => unknown;
  deleteTextClip: (clipId: string) => boolean;
}

const EPSILON = 0.001;

// Pure timing operations also used to stage reviewed edits before committing.
export function shiftedCaptionStart(caption: Pick<TextClip, "startTime">, delta: number): number {
  return Math.max(0, caption.startTime + delta);
}

export function croppedCaption(caption: TextClip, start: number, end: number) {
  const startTime = Math.max(caption.startTime, start);
  const clippedEnd = Math.min(caption.startTime + caption.duration, end);
  return { startTime, duration: clippedEnd - startTime };
}

export function getLinkedCaptions(
  store: Pick<LinkedCaptionEditStore, "project" | "getAllTextClips">,
  sourceClip: Clip,
): TextClip[] {
  const sourceTrack = store.project.timeline.tracks.find(
    (track) => track.id === sourceClip.trackId,
  );
  const start = sourceClip.startTime;
  const end = sourceClip.startTime + sourceClip.duration;

  return store.getAllTextClips().filter((caption) => {
    if (caption.metadata?.captionSourceClipId === sourceClip.id) return true;
    if (!sourceTrack?.groupId) return false;
    const captionTrack = store.project.timeline.tracks.find(
      (track) => track.id === caption.trackId,
    );
    if (captionTrack?.groupId !== sourceTrack.groupId) return false;
    const captionEnd = caption.startTime + caption.duration;
    return caption.startTime < end - EPSILON && captionEnd > start + EPSILON;
  });
}

export function moveLinkedCaptions(
  store: LinkedCaptionEditStore,
  sourceClip: Clip,
  newStartTime: number,
): number {
  const delta = newStartTime - sourceClip.startTime;
  if (Math.abs(delta) < EPSILON) return 0;
  const captions = getLinkedCaptions(store, sourceClip);
  for (const caption of captions) {
    store.updateOverlayClipTiming(caption.id, {
      startTime: shiftedCaptionStart(caption, delta),
    });
  }
  return captions.length;
}

export function trimLinkedCaptions(
  store: LinkedCaptionEditStore,
  sourceClip: Clip,
  newStartTime: number,
  newEndTime: number,
): { updated: number; removed: number } {
  let updated = 0;
  let removed = 0;
  for (const caption of getLinkedCaptions(store, sourceClip)) {
    const timing = croppedCaption(caption, newStartTime, newEndTime);
    if (timing.duration < 0.1) {
      if (store.deleteTextClip(caption.id)) removed += 1;
      continue;
    }
    if (
      Math.abs(timing.startTime - caption.startTime) >= EPSILON ||
      Math.abs(timing.startTime + timing.duration - (caption.startTime + caption.duration)) >= EPSILON
    ) {
      store.updateOverlayClipTiming(caption.id, timing);
      updated += 1;
    }
  }
  return { updated, removed };
}
