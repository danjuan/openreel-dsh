import type { MediaItem } from "@openreel/core";
import { useProjectStore } from "../stores/project-store";
import { toast } from "../stores/notification-store";
import { usesChinesePiEditorCopy as zh } from "../pi/editor-copy-runtime";

export function picker(videoOnly: boolean, receive: (files: File[]) => Promise<void>) {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = !videoOnly;
  input.accept = videoOnly ? ".mp4,.mov,.webm" : ".mp4,.mov,.webm,.wav,.mp3,.jpg,.jpeg,.png";
  input.onchange = () => { void receive(Array.from(input.files ?? [])); };
  input.click();
}

export async function importFiles(files: readonly File[], current: () => boolean) {
  const result: MediaItem[] = [];
  for (const file of files) {
    if (!current()) break;
    const imported = await useProjectStore.getState().importMedia(file);
    if (!current()) break;
    const item = useProjectStore.getState().getMediaItem(imported.actionId ?? "");
    if (!imported.success || !item) {
      toast.error(zh() ? "素材导入失败" : "Import failed", file.name);
    } else result.push(item);
  }
  return result;
}
