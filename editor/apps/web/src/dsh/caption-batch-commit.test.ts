import "../test/install-local-storage-mock";
import { createClip, createTrack } from "@openreel/core";
import { beforeEach, expect, it, vi } from "vitest";
import { useProjectStore } from "../stores/project-store";
import { createEmptyProject } from "../stores/project/project-helpers";
import type { CaptionTask } from "./caption-batches";
import { captureHistory, restoreHistory } from "./draft-history";
import { openStorage, type Snapshot } from "./storage";

const store = useProjectStore.getState;
const entry = (clipId: string, text = clipId) => ({ clipId, cues: [{ text, startTime: 0.5, endTime: 2.5 }] });

beforeEach(() => {
  const project = createEmptyProject("Batch captions");
  const main = createTrack("video");
  const extra = createTrack("video");
  main.clips.push({ ...createClip("a", main.id, 3, 4), id: "first" },
    { ...createClip("a", main.id, 7, 4), id: "second" });
  extra.clips.push({ ...createClip("b", extra.id, 12, 4), id: "third" });
  project.timeline.tracks.push(main, extra);
  for (const id of ["a", "b"]) project.mediaLibrary.items.push({
    id, type: "video", name: id + ".mp4", fileHandle: null, thumbnailUrl: null, waveformData: null,
    blob: new Blob([id]), metadata: { duration: 4, channels: 1, sampleRate: 48000, width: 320, height: 180,
      codec: "h264", fileSize: 1, frameRate: 30, hasAudio: true },
  });
  store().loadProject(project);
});

it("binds each clip on its own clock, publishes once and undoes the whole batch after reload", async () => {
  const before = store().getFullProject();
  const updates = vi.fn();
  const stop = useProjectStore.subscribe(state => state.project, updates);
  const plan = store().prepareCloudCaptionBatch([entry("first"), entry("second"), entry("third")])!;
  const history = structuredClone(captureHistory(before.id, plan.record));
  expect(history.undo).toHaveLength(1);
  expect(store().canUndo()).toBe(false);
  expect(store().getAllTextClips()).toEqual([]);
  expect(updates).not.toHaveBeenCalled();
  plan.apply();
  stop();
  expect(updates).toHaveBeenCalledTimes(1);
  const after = store().getFullProject();
  expect(after).toEqual(plan.project);
  const [a, b, c] = store().getAllTextClips();
  expect([a, b, c]).toMatchObject([
    { text: "first", startTime: 3.5, duration: 2, metadata: { captionSourceClipId: "first" } },
    { text: "second", startTime: 7.5, duration: 2, metadata: { captionSourceClipId: "second" } },
    { text: "third", startTime: 12.5, duration: 2, metadata: { captionSourceClipId: "third" } },
  ]);
  expect(a.trackId).toBe(b.trackId);
  expect(c.trackId).not.toBe(a.trackId);
  store().loadProject(after);
  restoreHistory(history);
  expect((await store().undo()).success).toBe(true);
  expect(store().canUndo()).toBe(false);
  expect(store().getAllTextClips()).toEqual([]);
  expect(store().project.timeline.tracks).toEqual(before.timeline.tracks);
  const redo = structuredClone(captureHistory(before.id));
  store().loadProject(store().getFullProject());
  restoreHistory(redo);
  expect((await store().redo()).success).toBe(true);
  expect(store().getAllTextClips()).toEqual([a, b, c]);
  expect(store().project.timeline.tracks).toEqual(after.timeline.tracks);
});

it("only replaces generated titles for the requested clips and restores their order in one undo", async () => {
  store().prepareCloudCaptions("first", entry("first").cues)!.apply();
  await store().importSRT("1\n00:00:03,500 --> 00:00:05,500\nManual", { sourceClipId: "first" });
  store().prepareCloudCaptions("second", entry("second").cues)!.apply();
  store().prepareCloudCaptions("third", entry("third").cues)!.apply();
  const before = store().getAllTextClips();
  const previous = store().actionHistory.peekUndo();
  const plan = store().prepareCloudCaptionBatch([entry("first", "A"), entry("third", "C")])!;
  expect(store().getAllTextClips()).toEqual(before);
  plan.apply();
  const after = store().getAllTextClips();
  expect(after).toEqual([before[1], before[2], expect.objectContaining({ text: "A" }), expect.objectContaining({ text: "C" })]);
  await store().undo();
  expect(store().actionHistory.peekUndo()).toEqual(previous);
  expect(store().getAllTextClips()).toEqual(before);
  await store().redo();
  expect(store().getAllTextClips()).toEqual(after);
});

it("never publishes partial titles when the last source, cue or caption track is invalid or locked", async () => {
  store().prepareCloudCaptions("third", entry("third").cues)!.apply();
  const [existing] = store().getAllTextClips();
  const sourceTrack = store().project.timeline.tracks.find(row => row.clips.some(c => c.id === "third"))!;
  expect(store().prepareCloudCaptionBatch([])).toBeUndefined();
  const first = entry("first");
  for (const last of [first, entry("unknown"), entry("third", " "), { clipId: "third", cues: [] }]) {
    expect(store().prepareCloudCaptionBatch([first, last])).toBeUndefined();
  }
  for (const id of [sourceTrack.id, existing.trackId]) {
    await store().lockTrack(id, true);
    const before = store().getFullProject();
    const previous = store().actionHistory.peekUndo();
    expect(store().prepareCloudCaptionBatch([first, entry("third")])).toBeUndefined();
    expect(store().getFullProject()).toEqual(before);
    expect(store().actionHistory.peekUndo()).toEqual(previous);
    await store().lockTrack(id, false);
  }
});

it("checks all checkpoint tokens before deleting any and saves the batch and its undo together", async () => {
  const task = (clipId: string): CaptionTask => ({
    clipId, token: clipId, updatedAt: 1, language: "zh", source: clipId, endpoint: "test", batches: [], completed: [],
  });
  const tasks = [task("first"), task("second"), task("third")];
  const records = new Map<string, unknown>(tasks.map(t => ["w/s/captions/" + t.clipId, t]));
  const remove = vi.fn((id: string[]) => records.delete(id.join("/")));
  const abort = vi.fn();
  // Mock only the database. A premature delete remains visible even on abort.
  const db = {
    close: vi.fn(),
    transaction() {
      const tx = {
        abort, oncomplete: () => {},
        objectStore: () => ({
          get(id: string[]) {
            const request = { result: records.get(id.join("/")), onsuccess: () => {} };
            queueMicrotask(() => request.onsuccess());
            return request;
          },
          delete: remove,
          put(value: unknown, id: string[]) {
            records.set(id.join("/"), value);
            if (id.length === 2) queueMicrotask(() => tx.oncomplete());
          },
        }),
      };
      return tx;
    },
  };
  const open = vi.spyOn(indexedDB, "open").mockImplementation(() => {
    const request = { result: db, onsuccess: () => {} };
    queueMicrotask(() => request.onsuccess());
    return request as unknown as IDBOpenDBRequest;
  });
  const storage = await openStorage({ workspaceId: "w", sessionId: "s" });
  try {
    const plan = store().prepareCloudCaptionBatch([entry("first"), entry("second")])!;
    const commit = (completed: CaptionTask[]) => storage.commit(plan.project, 0, () => true, 2, completed, plan.record);
    await expect(commit([tasks[0], { ...tasks[1], token: "stale" }])).rejects.toThrow("Caption progress changed");
    expect(abort).toHaveBeenCalledOnce();
    expect(remove).not.toHaveBeenCalled();
    expect(records.has("w/s")).toBe(false);
    expect(await commit(tasks.slice(0, 2))).toBe(1);
    expect(remove).toHaveBeenCalledTimes(2);
    expect(records.has("w/s/captions/first")).toBe(false);
    expect(records.has("w/s/captions/second")).toBe(false);
    expect(records.get("w/s/captions/third")).toEqual(tasks[2]);
    const saved = records.get("w/s") as Snapshot;
    expect(saved.project.textClips).toEqual(plan.project.textClips);
    expect(saved.history?.undo).toHaveLength(1);
    expect(store().canUndo()).toBe(false);
    plan.apply();
    const single = store().prepareCloudCaptions("third", entry("third").cues)!;
    expect(await storage.commit(single.project, 1, () => true, 2, tasks[2], single.record)).toBe(2);
    expect(records.has("w/s/captions/third")).toBe(false);
  } finally {
    storage.close();
    open.mockRestore();
  }
});
