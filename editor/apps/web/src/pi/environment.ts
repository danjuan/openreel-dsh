import type { MediaItem } from "@openreel/core";

interface PiDraftActions {
  save: () => Promise<void>;
  dropFiles: (files: readonly File[]) => Promise<MediaItem[]>;
  replaceMedia: (mediaId: string) => Promise<void>;
  separateAudio: (clipId: string) => Promise<void>;
  cloudCaptions: (clipId: string) => Promise<void>;
}

let draftActions: PiDraftActions | null = null;

export function registerPiDraftActions(actions: PiDraftActions): () => void {
  draftActions = actions;
  return () => {
    if (draftActions === actions) draftActions = null;
  };
}

function getDraftActions(): PiDraftActions {
  if (!draftActions) throw new Error("The session draft is not ready");
  return draftActions;
}

export async function savePiDraft(): Promise<void> {
  await getDraftActions().save();
}

export function dropPiDraftMedia(files: readonly File[]): Promise<MediaItem[]> {
  return getDraftActions().dropFiles(files);
}

export function replacePiDraftMedia(mediaId: string): Promise<void> {
  return getDraftActions().replaceMedia(mediaId);
}

export function separatePiDraftAudio(clipId: string): Promise<void> {
  return getDraftActions().separateAudio(clipId);
}

export function openCloudCaptions(clipId: string) {
  return getDraftActions().cloudCaptions(clipId);
}
