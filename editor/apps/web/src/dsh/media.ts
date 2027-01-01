import type { MediaItem } from "@openreel/core";
import { useProjectStore } from "../stores/project-store";
import { prepareMedia, appendMedia } from "../stores/project/media-slice";
import { runMediaJobs } from "../stores/project/media-jobs";
import { toast } from "../stores/notification-store";
import { usesChinesePiEditorCopy as zh } from "../pi/editor-copy-runtime";

const formats = { video: ".mp4,.mov,.webm", audio: ".wav,.mp3", image: ".jpg,.jpeg,.png" };

export function picker(mode: "import" | MediaItem["type"], receive: (files: File[]) => Promise<void>) {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = mode === "import";
  input.accept = mode === "import" ? Object.values(formats).join(",") : formats[mode];
  input.onchange = () => {
    if (input.files?.length) void receive(Array.from(input.files));
  };
  input.click();
}

export function releasePreparedMedia(item: MediaItem) {
  for (const { url } of item.filmstripThumbnails ?? []) {
    if (url.startsWith("blob:")) URL.revokeObjectURL(url);
  }
}

export async function importFiles(files: readonly File[], current: () => boolean) {
  const { getState, setState } = useProjectStore;
  const { project, actionExecutor } = getState();
  const active = () => current() && getState().project.id === project.id && getState().actionExecutor === actionExecutor;
  const ready = await runMediaJobs(files, file => prepareMedia(file), active);
  const result: MediaItem[] = [];
  if (!active()) {
    for (const entry of ready) {
      if (entry.success) releasePreparedMedia(entry.item);
    }
    return result;
  }
  ready.forEach((entry, index) => {
    if (entry.success) result.push(entry.item);
    else toast.error(zh() ? "素材导入失败" : "Import failed",
      zh() ? `无法读取「${files[index].name}」，请检查文件格式和内容。` : files[index].name);
  });
  appendMedia(setState, getState, result, active);
  return result;
}
