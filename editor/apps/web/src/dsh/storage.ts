import type { MediaItem, Project } from "@openreel/core";
import { assertDraftMedia, recoverDraftMedia } from "./draft-media";
import { restoreDraftMedia } from "./media-queue";

export type Session = { workspaceId: string; sessionId: string; locale?: string };
export type Snapshot = { project: Project; revision: number; version: 1 | 2 };
type StoredSource = { blob: Blob; thumbnailUrl: string | null };

function snapshot(value: Snapshot | undefined) {
  if (value !== undefined && ((value?.version !== 1 && value?.version !== 2) ||
      !value.project?.id || !Number.isSafeInteger(value.revision) || value.revision < 1 ||
      !Array.isArray(value.project.timeline?.tracks) ||
      !Array.isArray(value.project.mediaLibrary?.items))) {
    throw new Error("Unsupported or damaged draft. The saved data was not changed.");
  }
  return value;
}

// Keep the database schema and two-part project key. A v1 snapshot is read
// in place and migrated only on the first successful, version-checked edit.
// Three extra key parts isolate immutable sources by session, ID and version.
export async function openStorage({ workspaceId, sessionId }: Session) {
  if (typeof workspaceId !== "string" || !sessionId) throw new Error("A Harness session is required.");
  const key = [workspaceId, sessionId];
  const sourceKey = (item: MediaItem) => [...key, "media", item.id, item.sourceRevision ?? ""];
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("openreel.dsh", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("projects");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  let closed = false;
  function close() {
    closed = true;
    db.close();
  }
  db.onversionchange = close;

  // Queue all source reads from the metadata request's success callback.
  // The transaction must not close between reading revisions and their blobs.
  function read(): Promise<Snapshot | undefined> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction("projects");
      const store = tx.objectStore("projects");
      const request = store.get(key);
      let saved: Snapshot | undefined;
      tx.oncomplete = () => resolve(saved);
      tx.onabort = () => reject(tx.error ?? new Error("Could not load draft."));
      request.onsuccess = () => {
        try {
          saved = snapshot(request.result);
          if (saved?.version !== 2) return;
          const items = saved.project.mediaLibrary.items;
          items.forEach((item, index) => {
            const source = store.get(sourceKey(item));
            source.onsuccess = () => {
              const stored: StoredSource | undefined = source.result;
              items[index] = { ...item, blob: stored?.blob ?? null, thumbnailUrl: stored?.thumbnailUrl ?? null };
            };
          });
        } catch (error) {
          reject(error);
          tx.abort();
        }
      };
    });
  }

  return {
    close,
    async load() {
      const saved = await read();
      if (!saved) return;
      const items = await restoreDraftMedia(recoverDraftMedia(saved.project), () => !closed);
      return { ...saved, project: { ...saved.project, mediaLibrary: { ...saved.project.mediaLibrary, items } } };
    },
    async commit(project: Project, revision: number, current: () => boolean, version: Snapshot["version"] = 2) {
      assertDraftMedia(project);
      const items = project.mediaLibrary.items.map(item => ({
        ...item, fileHandle: null, blob: version === 1 ? item.blob : null, thumbnailUrl: null, waveformData: null,
        filmstripThumbnails: undefined, openReelMediaUrl: undefined,
      }));
      const record: Snapshot = { version, revision: revision + 1,
        project: { ...project, mediaLibrary: { ...project.mediaLibrary, items } } };
      return new Promise<number>((resolve, reject) => {
        const tx = db.transaction("projects", "readwrite");
        const store = tx.objectStore("projects");
        const request = store.get(key);
        tx.oncomplete = () => resolve(record.revision);
        tx.onabort = () => reject(tx.error ?? new Error("Could not save the draft."));
        request.onsuccess = () => {
          try {
            const saved = snapshot(request.result);
            if (closed || !current() || (saved?.revision ?? 0) !== revision) {
              throw new Error("Draft changed. Reload the saved draft before editing.");
            }
            const existing = new Map(saved?.version === 2
              ? saved.project.mediaLibrary.items.map(item => [item.id, item]) : []);
            // Explicit downgrade writes the inline v1 draft and removes its
            // separate sources in this same transaction.
            for (const item of version === 2 ? project.mediaLibrary.items : []) {
              const prior = existing.get(item.id);
              if (prior && prior.sourceRevision === item.sourceRevision) {
                existing.delete(item.id);
                continue;
              }
              // Imports get a unique ID. Replacements always get a new sourceRevision.
              const preview = item.thumbnailUrl;
              const source: StoredSource = {
                blob: item.blob!,
                thumbnailUrl: preview?.startsWith("data:image/") && preview.length <= 256 * 1024 ? preview : null,
              };
              store.put(source, sourceKey(item));
            }
            // Deletion, replacement and metadata changes are one atomic write.
            // Undo can reinsert a removed source from the in-memory media history.
            for (const stale of existing.values()) store.delete(sourceKey(stale));
            store.put(record, key);
          } catch (error) {
            reject(error);
            tx.abort();
          }
        };
      });
    },
  };
}
