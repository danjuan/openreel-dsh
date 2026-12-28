import { v4 as uuid } from "uuid";
import type { MediaItem, Project } from "@openreel/core";
import { assertDraftMedia, recoverDraftMedia } from "./draft-media";
import { restoreDraftMedia } from "./media-queue";
import type { CaptionTask } from "./caption-batches";

export type Session = { workspaceId: string; sessionId: string; locale?: string };
export type Snapshot = { project: Project; revision: number; version: 1 | 2 };
export type Recovery = Snapshot & { copyId: string; savedAt: number; conflict: boolean };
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
  const recoveryKey = [...key, "recovery"];
  const captionKey = (clipId: string) => [...key, "captions", clipId];
  const captionRange = () => IDBKeyRange.bound([...key, "captions"], [...key, "captions", []]);
  let copyId: string | undefined;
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

  // One independent checkpoint per clip. Never copy the source blob into it.
  // Compare the token inside the transaction so a late response cannot revive
  // a discarded task or overwrite progress made in a different editor.
  function loadCaptionTasks(): Promise<CaptionTask[]> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction("projects");
      const request = tx.objectStore("projects").getAll(captionRange());
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error ?? new Error("Could not read caption progress."));
    });
  }

  function saveCaptionTask(clipId: string, previous: string | undefined, next: CaptionTask | undefined,
    current: () => boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction("projects", "readwrite");
      const store = tx.objectStore("projects");
      const id = captionKey(clipId);
      const request = store.get(id);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("Could not save caption progress."));
      request.onsuccess = () => {
        if (closed || !current() || request.result?.token !== previous) return tx.abort();
        if (next) store.put(next, id);
        else store.delete(id);
      };
    });
  }

  // Queue all source reads from the metadata request's success callback.
  // The transaction must not close between reading revisions and their blobs.
  function read(recordKey = key): Promise<Snapshot | undefined> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction("projects");
      const store = tx.objectStore("projects");
      const request = store.get(recordKey);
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

  async function restore(saved: Snapshot) {
    const items = await restoreDraftMedia(recoverDraftMedia(saved.project), () => !closed);
    return { ...saved.project, mediaLibrary: { ...saved.project.mediaLibrary, items } };
  }

  // The saved revision and the recovery copy are separate roots of the same
  // immutable media library. Update both references and collect only sources
  // that neither version still needs, in one transaction.
  function write(
    mode: "save" | "backup" | "discard", revision: number, current: () => boolean,
    project?: Project, version: Snapshot["version"] = 2, conflict = false, completed?: CaptionTask,
  ) {
    if (project) assertDraftMedia(project);
    const record = project && {
      version, revision: revision + 1,
      ...(mode === "backup" ? { copyId: uuid(), savedAt: Date.now(), conflict } : {}),
      project: {
        ...project, mediaLibrary: {
          ...project.mediaLibrary,
          items: project.mediaLibrary.items.map(item => ({
            ...item, fileHandle: null, blob: version === 1 ? item.blob : null,
            thumbnailUrl: null, waveformData: null,
            filmstripThumbnails: undefined, openReelMediaUrl: undefined,
          })),
        },
      },
    };
    return new Promise<number>((resolve, reject) => {
      const tx = db.transaction("projects", "readwrite");
      const store = tx.objectStore("projects");
      const main = store.get(key);
      const task = completed && store.get(captionKey(completed.clipId));
      const backup = store.get(recoveryKey);
      tx.oncomplete = () => {
        copyId = record?.copyId;
        resolve(record?.revision ?? revision);
      };
      tx.onabort = () => reject(tx.error ?? new Error("Could not write the draft."));
      backup.onsuccess = () => {
        try {
          const saved = snapshot(main.result);
          const recovery = backup.result as Recovery | undefined;
          if (closed || !current() || (saved?.revision ?? 0) !== revision) {
            throw new Error("Draft changed. Reload the saved draft before editing.");
          }
          // Consume the checkpoint atomically with the reviewed draft. If
          // either write fails, the entire preview is available on reopening.
          if (completed) {
            if (task?.result?.token !== completed.token) throw new Error("Caption progress changed. Reload the draft.");
            store.delete(captionKey(completed.clipId));
          }
          // A second tab can edit without incrementing the saved revision.
          // Never replace its newer local copy or collect the media it owns.
          const foreign = recovery?.copyId !== copyId;
          if (foreign && mode !== "save") {
            throw new Error("Another editor changed the local recovery copy.");
          }
          const identity = (item: MediaItem) => JSON.stringify(sourceKey(item));
          const unused = new Map<string, MediaItem>();
          const retain = (value: Snapshot | undefined, keep: boolean) => {
            if (value?.version !== 2) return;
            for (const item of value.project.mediaLibrary.items) {
              if (keep) unused.delete(identity(item));
              else unused.set(identity(item), item);
            }
          };
          retain(saved, false);
          retain(recovery, false);
          if (project && version === 2) {
            for (const item of project.mediaLibrary.items) {
              if (unused.delete(identity(item))) continue;
              const preview = item.thumbnailUrl;
              const source: StoredSource = {
                blob: item.blob!,
                thumbnailUrl: preview?.startsWith("data:image/") && preview.length <= 256 * 1024 ? preview : null,
              };
              store.put(source, sourceKey(item));
            }
          }
          if (mode !== "save") retain(saved, true);
          if (foreign) retain(recovery, true);
          for (const stale of unused.values()) store.delete(sourceKey(stale));
          if (mode === "backup") store.put(record, recoveryKey);
          else if (recovery && !foreign) store.delete(recoveryKey);
          if (mode === "save") store.put(record, key);
        } catch (error) {
          reject(error);
          tx.abort();
        }
      };
    });
  }

  return {
    close, loadCaptionTasks, saveCaptionTask,
    async load() {
      const saved = await read();
      if (saved) return { ...saved, project: await restore(saved) };
    },
    async loadRecovery() {
      const saved = await read(recoveryKey) as Recovery | undefined;
      if (!saved) return;
      if (!saved.copyId || !Number.isFinite(saved.savedAt)) throw new Error("Invalid recovery copy.");
      // Decode thumbnails only after the user chooses to restore this copy.
      const items = recoverDraftMedia(saved.project);
      const project = { ...saved.project, mediaLibrary: { ...saved.project.mediaLibrary, items } };
      copyId = saved.copyId;
      return { ...saved, project };
    },
    async backup(project: Project, revision: number, current: () => boolean, conflict: boolean) {
      await write("backup", revision, current, project, 2, conflict);
    },
    async discard(revision: number, current: () => boolean) {
      if (copyId) await write("discard", revision, current);
    },
    async commit(project: Project, revision: number, current: () => boolean, version: Snapshot["version"] = 2,
      completed?: CaptionTask) {
      return write("save", revision, current, project, version, false, completed);
    },
  };
}
