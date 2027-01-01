import { checkMediaSource, mediaReferences, type MediaItem, type MediaReference, type Project } from "@openreel/core";
import { piEditorLabel, usesChinesePiEditorCopy as zh } from "../pi/editor-copy-runtime";
import { createMissingMediaItem } from "../utils/media-recovery";

function referencesById(project: Project) {
  const refs = new Map<string, MediaReference[]>();
  for (const ref of mediaReferences(project)) {
    if (!ref.mediaId || typeof ref.mediaId !== "string") throw new Error(piEditorLabel("Invalid media reference."));
    const group = refs.get(ref.mediaId);
    if (group) group.push(ref);
    else refs.set(ref.mediaId, [ref]);
  }
  return refs;
}

// Older drafts may have lost either the file or the whole library row.
// Give each missing id a single relink target without changing the saved draft.
export function recoverDraftMedia(project: Project): MediaItem[] {
  const missing = referencesById(project);
  const items = project.mediaLibrary.items.map(item => {
    missing.delete(item.id);
    return item.blob instanceof Blob && item.blob.size ? item : createMissingMediaItem(item);
  });
  for (const [id, refs] of missing) {
    items.push({
      id,
      name: (zh() ? "丢失的素材 " : "Missing media ") + id.slice(0, 8),
      type: refs.some(ref => ref.type === "video") ? "video" : refs[0].type,
      metadata: {
        duration: refs.reduce((max, ref) => Math.max(max, ref.outPoint), 0),
        width: 0, height: 0, frameRate: 0, channels: 0, sampleRate: 0, codec: "", fileSize: 0,
      },
      isPlaceholder: true, fileHandle: null, blob: null, thumbnailUrl: null, waveformData: null,
    });
  }
  return items;
}

export function assertDraftMedia(project: Project) {
  const refs = referencesById(project);
  const ids = new Set<string>();
  for (const item of project.mediaLibrary.items) {
    if (!item.id || ids.has(item.id)) throw new Error(piEditorLabel("Invalid or duplicate media ID."));
    ids.add(item.id);
    if (item.isPlaceholder || !(item.blob instanceof Blob) || !item.blob.size) {
      throw new Error(zh() ? "请先重新关联丢失的素材，再保存草稿。" : "Relink missing media before saving the draft.");
    }
    const error = checkMediaSource(item, refs.get(item.id) ?? []);
    if (error) {
      const reason = zh() && error.code === "OUT_OF_BOUNDS"
        ? `素材时长不足，至少需要 ${Number(error.details?.end).toFixed(3)} 秒。`
        : piEditorLabel(error.message);
      throw new Error(item.name + " · " + reason);
    }
    refs.delete(item.id);
  }
  if (refs.size) throw new Error(zh() ? "时间线引用了丢失的素材。已保留原草稿。" : "A clip references missing media. The saved draft was not changed.");
}
