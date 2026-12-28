import "../test/install-local-storage-mock";
import { motionEngine } from "@openreel/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useEngineStore } from "../stores/engine-store";
import { toast } from "../stores/notification-store";
import { useProjectStore } from "../stores/project-store";
import { createEmptyProject } from "../stores/project/project-helpers";
import { useTimelineStore } from "../stores/timeline-store";
import { createSession } from "./session";
import { openStorage } from "./storage";
import { confirmSaveForRead } from "./review";

vi.mock("./storage", () => ({ openStorage: vi.fn() }));
vi.mock("./review", async importOriginal => ({
  ...await importOriginal<typeof import("./review")>(),
  confirmSaveForRead: vi.fn(),
}));

const scope = { workspaceId: "workspace", sessionId: "session", locale: "zh-CN" };
const store = useProjectStore.getState;
type Storage = Awaited<ReturnType<typeof openStorage>>;
let editor: Awaited<ReturnType<typeof createSession>> | undefined;

function mockStorage() {
  const storage = {
    load: vi.fn<Parameters<Storage["load"]>, ReturnType<Storage["load"]>>().mockResolvedValue({
      version: 1, revision: 3, project: createEmptyProject("Saved"),
    }),
    commit: vi.fn<Parameters<Storage["commit"]>, ReturnType<Storage["commit"]>>()
      .mockImplementation(async (_project, revision) => revision + 1),
    close: vi.fn(),
  };
  vi.mocked(openStorage).mockResolvedValue(storage);
  return storage;
}

beforeEach(() => {
  vi.spyOn(useEngineStore.getState(), "initialize").mockResolvedValue(undefined);
  vi.spyOn(toast, "error").mockReturnValue("");
});

afterEach(() => {
  editor?.dispose();
  editor = undefined;
  vi.restoreAllMocks();
});

it("uses one manual save path and blocks chat while local changes are unsaved", async () => {
  const storage = mockStorage();
  editor = await createSession(scope);
  expect(openStorage).toHaveBeenCalledWith(scope);
  const call = {
    signal: new AbortController().signal, deadline: Date.now() + 30000, isActive: async () => true,
  };
  await store().renameProject("Manual");
  expect(editor.getState()).toEqual({ busy: false, dirty: true, revision: 3 });
  vi.mocked(confirmSaveForRead).mockResolvedValueOnce(false);
  await expect(editor.execute({ action: "read" }, call)).rejects.toThrow("Save your manual changes");
  expect(storage.commit).not.toHaveBeenCalled();
  await store().forceSave();
  expect(storage.commit).toHaveBeenCalledWith(expect.objectContaining({ name: "Manual" }), 3, expect.any(Function));
  expect(editor.getState()).toEqual({ busy: false, dirty: false, revision: 4 });
  await expect(editor.execute({ action: "read" }, call)).resolves.toMatchObject({ revision: 4, name: "Manual" });
  expect(storage.commit).toHaveBeenCalledTimes(1);
});

it("continues only a confirmed, active read after saving exactly the reviewed revision", async () => {
  const storage = mockStorage();
  editor = await createSession(scope);
  const call = { signal: new AbortController().signal, deadline: Date.now() + 30000, isActive: async () => true };
  await store().renameProject("Manual");
  vi.mocked(confirmSaveForRead).mockResolvedValue(true);
  await expect(editor.execute({action:"read"}, {...call, isActive:async () => false})).rejects.toThrow("no longer current");
  await expect(editor.execute({action:"delete"}, call)).rejects.toThrow("Save your manual changes");
  expect(storage.commit).not.toHaveBeenCalled();
  await expect(editor.execute({action:"read"}, call)).resolves.toMatchObject({revision:4, name:"Manual"});
  expect(storage.commit).toHaveBeenCalledTimes(1);
  expect(editor.getState()).toMatchObject({dirty:false,revision:4});
});

it("retains edits and revision on a failed save or cancelled reload, then resets the timeline on reload", async () => {
  const storage = mockStorage();
  storage.commit.mockRejectedValueOnce(new Error("Quota exceeded"));
  editor = await createSession(scope);
  await store().renameProject("Manual");
  await editor.save();
  expect(toast.error).toHaveBeenCalledWith("操作未完成", "Quota exceeded");
  expect(editor.getState()).toEqual({ busy: false, dirty: true, revision: 3 });
  vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  useTimelineStore.setState({ playheadPosition: 2, isScrubbing: true, scrubPosition: 2, loopEnabled: true, scrollX: 50 });
  await editor.reload();
  expect(storage.load).toHaveBeenCalledTimes(1);
  expect(store().project.name).toBe("Manual");
  await editor.reload();
  expect(storage.load).toHaveBeenCalledTimes(2);
  expect(store().project.name).toBe("Saved");
  expect(editor.getState()).toEqual({ busy: false, dirty: false, revision: 3 });
  expect(useTimelineStore.getState()).toMatchObject({
    playheadPosition: 0, playbackState: "stopped", isScrubbing: false,
    scrubPosition: null, loopEnabled: false, scrollX: 0,
  });
});

it("keeps motion layers and their timeline links when saving a legacy draft", async () => {
  const storage = mockStorage();
  const scene = motionEngine.createStarterComposition({ name: "Opening title", duration: 4 });
  const instance = motionEngine.createInstance(scene, { startTime: 2 });
  const project = motionEngine.insertInstance({
    ...createEmptyProject("Saved"), motionCompositions: [scene],
  }, instance);
  storage.load.mockResolvedValueOnce({ version: 1, revision: 3, project });
  editor = await createSession(scope);

  expect(store().getTimelineDuration()).toBe(6);
  await store().renameProject("New cut");
  await editor.save();
  const [saved] = storage.commit.mock.calls[0];
  expect(saved.name).toBe("New cut");
  expect(saved.motionCompositions?.[0]).toMatchObject({ id: scene.id, layers: scene.layers });
  expect(saved.motionInstances).toEqual(project.motionInstances);
  expect(saved.timeline.tracks[0].clips[0].metadata).toMatchObject({
    motionInstanceId: instance.id, motionCompositionId: scene.id,
  });
  expect(editor.getState()).toMatchObject({ dirty: false, revision: 4 });
});

it("invalidates an in-flight save if another manual edit arrives", async () => {
  const storage = mockStorage();
  const checks: boolean[] = [];
  storage.commit.mockImplementationOnce(async (_project, _revision, current) => {
    checks.push(current());
    await store().renameProject("Newer");
    checks.push(current());
    throw new Error("Draft changed");
  });
  editor = await createSession(scope);
  await store().renameProject("Manual");
  await editor.save();
  expect(checks).toEqual([true, false]);
  expect(store().project.name).toBe("Newer");
  expect(editor.getState()).toEqual({ busy: false, dirty: true, revision: 3 });
});

it("closes storage on an unsupported draft without rewriting it", async () => {
  const storage = mockStorage();
  storage.load.mockRejectedValueOnce(new Error("Unsupported draft"));
  await expect(createSession(scope)).rejects.toThrow("Unsupported draft");
  expect(storage.close).toHaveBeenCalledTimes(1);
  expect(storage.commit).not.toHaveBeenCalled();
});

it("keeps manual and chat history, playhead and scroll after a committed edit", async () => {
  const storage = mockStorage();
  const project = createEmptyProject("Original");
  project.mediaLibrary.items.push({
    id: "media", name: "take.mp4", type: "video", blob: new File(["x"], "take.mp4"),
    metadata: {duration: 10, width: 320, height: 180, channels: 2, sampleRate: 48000, frameRate: 30, codec: "h264", fileSize: 1},
    fileHandle: null, thumbnailUrl: null, waveformData: null,
  });
  storage.load.mockResolvedValueOnce({ version: 1, revision: 3, project });
  editor = await createSession(scope);
  const call = { signal: new AbortController().signal, deadline: Date.now() + 30000, isActive: async () => true };
  await store().renameProject("Manual");
  await editor.save();
  await editor.execute({ action: "insert", expectedRevision: 4, mediaId: "media", duration: 5 }, call);
  const clipId = store().project.timeline.tracks[0].clips[0].id;
  useTimelineStore.setState({playheadPosition: 2, scrollX: 65});
  await editor.execute({ action: "trim", expectedRevision: 5, clipId, duration: 3 }, call);
  expect(store().canUndo()).toBe(true);
  expect(useTimelineStore.getState()).toMatchObject({playheadPosition: 2, scrollX: 65});
  expect(editor.getState()).toMatchObject({revision: 6, dirty: false});
  expect((await store().undo()).success).toBe(true);
  expect(store().getClip(clipId)?.duration).toBe(5);
  expect(editor.getState().dirty).toBe(true);
  await store().undo();
  expect(store().project.timeline.tracks).toHaveLength(0);
  await store().undo();
  expect(store().project.name).toBe("Original");
  await store().redo();
  await store().redo();
  await store().redo();
  expect(store().getClip(clipId)?.duration).toBe(3);
  expect(store().project.name).toBe("Manual");
  expect(storage.commit).toHaveBeenCalledTimes(3);
  storage.commit.mockRejectedValueOnce(new Error("quota"));
  const before = store().actionHistory.peekUndo();
  await editor.save();
  expect(store().actionHistory.peekUndo()).toBe(before);
});

it("does not overwrite a chat commit that raced with a newer manual edit", async () => {
  const storage = mockStorage();
  const project = createEmptyProject("Original");
  project.mediaLibrary.items.push({
    id: "media", name: "take.mp4", type: "video", blob: new File(["x"], "take.mp4"),
    metadata: {duration: 10, width: 320, height: 180, channels: 2, sampleRate: 48000, frameRate: 30, codec: "h264", fileSize: 1},
    fileHandle: null, thumbnailUrl: null, waveformData: null,
  });
  storage.load.mockResolvedValueOnce({ version: 1, revision: 3, project });
  editor = await createSession(scope);
  const call = { signal: new AbortController().signal, deadline: Date.now() + 30000, isActive: async () => true };
  storage.commit.mockImplementationOnce(async () => {
    await store().renameProject("Manual");
    return 4;
  });
  await editor.execute({ action: "insert", expectedRevision: 3, mediaId: "media", duration: 5 }, call);
  expect(editor.getState()).toMatchObject({ revision: 4, dirty: true });
  expect(store().project.name).toBe("Manual");
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  await editor.save();
  expect(storage.commit).toHaveBeenCalledTimes(1);
  await editor.save();
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(storage.commit).toHaveBeenCalledTimes(2);
  expect(editor.getState()).toMatchObject({ revision: 5, dirty: false });
});
