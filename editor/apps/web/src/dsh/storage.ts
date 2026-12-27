import type { Project } from "@openreel/core";
import { restoreMediaItem } from "../utils/media-recovery";

export type Session = { workspaceId: string; sessionId: string; locale?: string };
export type Snapshot = { project: Project; revision: number; version: 1 };

// The same transaction guards the revision and publishes the timeline with its
// local files. A failed quota check must never replace a good saved draft.
export async function openStorage({ workspaceId, sessionId }: Session) {
  if (typeof workspaceId !== "string" || !sessionId) throw new Error("A Harness session is required.");
  const key = [workspaceId, sessionId];
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("openreel.dsh", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("projects");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  db.onversionchange = () => db.close();

  function read(store: IDBObjectStore) {
    return new Promise<Snapshot | undefined>((resolve, reject) => {
      const req = store.get(key);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const data: Snapshot | undefined = req.result;
        if (data !== undefined && (data?.version !== 1 || !data.project?.id ||
            !Number.isSafeInteger(data.revision) || data.revision < 1 ||
            !Array.isArray(data.project.timeline?.tracks) ||
            !Array.isArray(data.project.mediaLibrary?.items))) {
          reject(new Error("Unsupported or damaged draft. The saved data was not changed."));
        } else resolve(data);
      };
    });
  }

  return {
    close: () => db.close(),
    async load() {
      const saved = await read(db.transaction("projects").objectStore("projects"));
      if (!saved) return;
      const items = await Promise.all(saved.project.mediaLibrary.items.map(async item => {
        if (!(item.blob instanceof Blob)) throw new Error("Missing saved media.");
        return restoreMediaItem(item, item.blob);
      }));
      return { ...saved, project: { ...saved.project, mediaLibrary: { ...saved.project.mediaLibrary, items } } };
    },
    async commit(project: Project, revision: number, current: () => boolean) {
      const items = project.mediaLibrary.items.map(item => {
        if (!(item.blob instanceof Blob) || !item.blob.size) throw new Error("Missing local media.");
        return { ...item, fileHandle: null, thumbnailUrl: null, waveformData: null,
          filmstripThumbnails: undefined, openReelMediaUrl: undefined };
      });
      const record: Snapshot = { version: 1, revision: revision + 1,
        project: { ...project, mediaLibrary: { ...project.mediaLibrary, items } } };
      const tx = db.transaction("projects", "readwrite");
      const store = tx.objectStore("projects");
      const saved = await read(store);
      if (!current() || (saved?.revision ?? 0) !== revision) {
        throw new Error("Draft changed. Reload the saved draft before editing.");
      }
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error("Could not save the draft."));
        store.put(record, key);
      });
      return record.revision;
    },
  };
}
