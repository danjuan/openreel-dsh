import type { MediaItem } from "@openreel/core";
import { useProjectStore } from "../stores/project-store";
import { runMediaJobs } from "../stores/project/media-jobs";
import { generateThumbnailFromBlob } from "../utils/media-recovery";

const pageSize = 6;

function needsThumbnail(item: MediaItem) {
  return !item.isPlaceholder && item.blob && item.type !== "audio" && !item.thumbnailUrl;
}

function release(url: string | null) {
  if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
}

async function preview(item: MediaItem) {
  try {
    return await generateThumbnailFromBlob(item.blob!, item.type);
  } catch {
    // A failed preview must not prevent recovering an otherwise usable draft.
    return null;
  }
}

// Only wait for the first visible rows. A cached preview can be reused directly.
export async function restoreDraftMedia(items: readonly MediaItem[], current = () => true): Promise<MediaItem[]> {
  const restored = items.map(item =>
    item.thumbnailUrl?.startsWith("blob:") ? { ...item, thumbnailUrl: null } : item,
  );
  const visible = restored.slice(0, pageSize).filter(needsThumbnail);
  const previews = await runMediaJobs(visible, preview, current);
  previews.forEach((thumbnailUrl, index) => {
    if (!current()) release(thumbnailUrl);
    else if (thumbnailUrl) {
      const item = visible[index];
      restored[restored.indexOf(item)] = { ...item, thumbnailUrl };
    }
  });
  return restored;
}

// Only publish the preview field. A rename, trim or chat edit may have arrived
// while decoding. A replacement with the same id must keep its own thumbnail.
export async function hydrateMediaThumbnails(current: () => boolean) {
  const { getState, setState } = useProjectStore;
  const { project, actionExecutor } = getState();
  const active = () => current() && getState().project.id === project.id && getState().actionExecutor === actionExecutor;
  const pending = project.mediaLibrary.items.filter(needsThumbnail);
  for (let i = 0; i < pending.length && active(); i += pageSize) {
    const batch = pending.slice(i, i + pageSize);
    const previews = await runMediaJobs(batch, preview, active);
    const { project: latest } = getState();
    const items = latest.mediaLibrary.items.slice();
    let changed = false;
    previews.forEach((thumbnailUrl, index) => {
      if (!thumbnailUrl) return;
      const { id, sourceRevision } = batch[index];
      const target = items.findIndex(item =>
        item.id === id && item.sourceRevision === sourceRevision && needsThumbnail(item),
      );
      if (!active() || target < 0) {
        release(thumbnailUrl);
        return;
      }
      items[target] = { ...items[target], thumbnailUrl };
      changed = true;
    });
    if (changed) setState({ project: { ...latest, mediaLibrary: { ...latest.mediaLibrary, items } } });
  }
}
