import "../test/install-local-storage-mock";
import { ActionHistory, type MediaItem } from "@openreel/core";
import { expect, it } from "vitest";
import { useProjectStore } from "../stores/project-store";
import { recordMediaImport } from "../stores/project/media-slice";
import { captureHistory, historyMetadata, historyMedia, restoreHistory, validHistory } from "./draft-history";

function source(revision: string): MediaItem {
  return { id: "media", name: revision + ".mp4", type: "video", sourceRevision: revision,
    metadata: { duration: 1, width: 320, height: 180, frameRate: 30, codec: "h264",
      sampleRate: 48000, channels: 2, fileSize: revision.length },
    fileHandle: { kind: "file" } as FileSystemFileHandle, blob: new Blob([revision]), thumbnailUrl: "blob:preview",
    waveformData: new Float32Array([1]), filmstripThumbnails: [{ timestamp: 0, url: "blob:frame" }] };
}

it("keeps history on a private cursor until commit and restores a grouped redo", () => {
  const { project, actionHistory } = useProjectStore.getState();
  const sources = [source("a"), { ...source("b"), id: "second" }];
  const draft = captureHistory(project.id, cursor => recordMediaImport(cursor, sources, 0, 10));
  expect(actionHistory.canUndo()).toBe(false);
  expect(draft.undo).toHaveLength(2);
  const cursor = new ActionHistory();
  cursor.restoreEntries(draft.undo, []);
  expect(cursor.undoGroup()).toHaveLength(2);
  const undone = { ...draft, undo: cursor.getHistoryEntries(), redo: cursor.getRedoEntries() };
  expect(historyMedia(undone)).toHaveLength(2);
  const meta = structuredClone(historyMetadata(undone));
  expect(validHistory(meta, project.id)).toBe(true);
  for (const item of historyMedia(meta)) {
    expect(item).toMatchObject({ blob: null, thumbnailUrl: null, waveformData: null, fileHandle: null });
    expect(item.filmstripThumbnails).toBeUndefined();
  }
  expect(sources[0].blob?.size).toBe(1);
  cursor.restoreEntries(meta.undo, meta.redo);
  expect(cursor.redoGroup()).toHaveLength(2);
  expect(cursor.canRedo()).toBe(false);
  cursor.undoGroup();
  recordMediaImport(cursor, [source("new")], 0, 20);
  expect(cursor.canRedo()).toBe(false);
});

it("preserves distinct original and replacement revisions without copying source bytes", () => {
  const draft = captureHistory(useProjectStore.getState().project.id, cursor => {
    const replace = (key: string) => ({
      type: "media/replace" as const, id: key, timestamp: 15, params: { mediaId: "media", mediaItem: source(key) },
    });
    cursor.push(replace("new"), replace("old"));
  });
  expect(historyMedia(historyMetadata(draft)).map(item => [item.name, item.sourceRevision, item.blob]))
    .toEqual([["new.mp4", "new", null], ["old.mp4", "old", null]]);
});

it("ignores foreign, malformed or legacy history", () => {
  const { project, actionHistory } = useProjectStore.getState();
  const draft = captureHistory(project.id, cursor => recordMediaImport(cursor, [source("source")], 0, 15));
  expect(validHistory(undefined, project.id)).toBe(false);
  expect(validHistory({ ...draft, undo: [{ ...draft.undo[0], timestamp: NaN }] }, project.id)).toBe(false);
  restoreHistory({ ...draft, projectId: "other" });
  expect(actionHistory.canUndo()).toBe(false);
});
