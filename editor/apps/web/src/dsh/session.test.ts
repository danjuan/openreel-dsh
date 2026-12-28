import "../test/install-local-storage-mock";
import { createClip, createTrack, motionEngine, sourceTimeForClip, speedForClip } from "@openreel/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useEngineStore } from "../stores/engine-store";
import { toast } from "../stores/notification-store";
import { useProjectStore } from "../stores/project-store";
import { createEmptyProject } from "../stores/project/project-helpers";
import { useTimelineStore } from "../stores/timeline-store";
import { createSession } from "./session";
import { openStorage } from "./storage";
import { confirmSaveForRead } from "./review";
import { openCloudCaptions } from "../pi/environment";
import type { CaptionTask } from "./caption-batches";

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
    loadCaptionTasks: vi.fn<[], ReturnType<Storage["loadCaptionTasks"]>>().mockResolvedValue([]),
    saveCaptionTask: vi.fn<Parameters<Storage["saveCaptionTask"]>, Promise<void>>().mockResolvedValue(undefined),
    load: vi.fn<Parameters<Storage["load"]>, ReturnType<Storage["load"]>>().mockResolvedValue({
      version: 1, revision: 3, project: createEmptyProject("Saved"),
    }),
    commit: vi.fn<Parameters<Storage["commit"]>, ReturnType<Storage["commit"]>>()
      .mockImplementation(async (_project, revision) => revision + 1),
    backup: vi.fn<Parameters<Storage["backup"]>, ReturnType<Storage["backup"]>>().mockResolvedValue(undefined),
    loadRecovery: vi.fn<[], ReturnType<Storage["loadRecovery"]>>().mockResolvedValue(undefined),
    discard: vi.fn<Parameters<Storage["discard"]>, ReturnType<Storage["discard"]>>().mockResolvedValue(undefined),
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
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
  expect(confirm.mock.calls[0][0]).toContain("已保存 v4");
  expect(confirm.mock.calls[0][0]).toContain("移除 1");
  expect(storage.commit).toHaveBeenCalledTimes(2);
  expect(editor.getState()).toMatchObject({ revision: 5, dirty: false });
});

it("debounces local edits without advancing the saved revision or saving stale copies", async () => {
  vi.useFakeTimers();
  const storage = mockStorage();
  editor = await createSession(scope);
  await store().renameProject("First");
  await vi.advanceTimersByTimeAsync(1000);
  await store().renameProject("Second");
  await vi.advanceTimersByTimeAsync(1000);
  expect(storage.backup).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(500);
  expect(storage.backup).toHaveBeenCalledTimes(1);
  const [project, version, current] = storage.backup.mock.calls[0];
  expect([project.name, version, current()]).toEqual(["Second", 3, true]);
  await store().renameProject("Third");
  expect(current()).toBe(false);
  expect(storage.commit).not.toHaveBeenCalled();
  expect(editor.getState()).toMatchObject({ dirty: true, revision: 3 });
  editor.dispose();
  editor = undefined;
  await vi.advanceTimersByTimeAsync(3000);
  expect(storage.backup).toHaveBeenCalledTimes(1);
});

it.each([true, false])("requires a local choice before restoring or discarding a recovery copy (%s)", async restore => {
  const storage = mockStorage();
  storage.loadRecovery.mockResolvedValueOnce({
    project: createEmptyProject("Rough cut"), revision: 3, version: 2,
    copyId: "copy", savedAt: Date.now(), conflict: false,
  });
  editor = await createSession(scope);
  expect(editor.getState().recoveryDetails).toContain("基于 v2");
  const call = { signal: new AbortController().signal, deadline: Date.now() + 30000, isActive: async () => true };
  await expect(editor.execute({ action: "read" }, call)).rejects.toThrow("busy");
  await editor.resolveRecovery(restore);
  expect(editor.getState()).toEqual({ dirty: restore, busy: false, revision: 3 });
  expect(store().project.name).toBe(restore ? "Rough cut" : "Saved");
  expect(storage.commit).not.toHaveBeenCalled();
  expect(storage.discard).toHaveBeenCalledTimes(restore ? 0 : 1);
  if (restore) {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await editor.save();
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("已保存 v3"));
    expect(storage.commit).not.toHaveBeenCalled();
  }
});

it.each([false, true])("splits a saved curve inside a hold through chat with undo and redo (reverse=%s)", async reversed => {
  const storage = mockStorage();
  const project = createEmptyProject("Retime");
  project.mediaLibrary.items.push({
    id: "media", name: "shot.mp4", type: "video", blob: new Blob(["x"]),
    metadata: {duration: 10, width: 320, height: 180, channels: 2, sampleRate: 48000, frameRate: 30, codec: "h264", fileSize: 1},
    fileHandle: null, thumbnailUrl: null, waveformData: null,
  });
  const call = { signal: new AbortController().signal, deadline: Date.now() + 30000, isActive: async () => true };
  storage.load.mockResolvedValueOnce({ version: 2, revision: 3, project });
  editor = await createSession(scope);
  await editor.execute({ action: "insert", mediaId: "media", expectedRevision: 3, duration: 5 }, call);
  const track = store().project.timeline.tracks[0];
  const clip = track.clips[0];
  const curve = {
    ...clip, reversed,
    speedKeyframes: [
      { id: "slow", time: 0, speed: 0.5, easing: "ease-in-out" as const },
      { id: "fast", time: 5, speed: 2, easing: "linear" as const },
    ],
    freezeFrames: [{ id: "hold", clipId: clip.id, startTime: 1, duration: 2, sourceTime: 2.5 }],
  };
  const original = { ...curve, duration: speedForClip(curve).getEffectiveDuration(clip.id) };
  store().applyTrackEdit([{ ...track, clips: [original] }], "Retime", Date.now());
  await editor.save();
  const split = { action: "split", clipId: clip.id, expectedRevision: 5, time: 2 };
  await expect(editor.execute({ clipId: clip.id, expectedRevision: 5, action: "trim", duration: 2 }, call)).rejects.toThrow(/custom timing/);
  await editor.execute(split, call);
  const parts = store().project.timeline.tracks[0].clips;
  expect(parts.map(c => c.freezeFrames?.[0]?.duration)).toEqual([1, 1]);
  for (const t of [0.2, 1.5, 2, 2.9, 3.2, original.duration - 0.1]) {
    const part = parts[t < 2 ? 0 : 1];
    expect(sourceTimeForClip(part, t - part.startTime)).toBeCloseTo(sourceTimeForClip(original, t), 8);
  }
  await expect(editor.execute(split, call)).rejects.toThrow(/revision/);
  await store().undo();
  expect(store().project.timeline.tracks[0].clips).toEqual([original]);
  await store().redo();
  expect(store().project.timeline.tracks[0].clips).toEqual(parts);
  expect(storage.commit).toHaveBeenCalledTimes(3);
});

it("reads a clean draft without disabling playback controls or skipping validation", async () => {
  const storage = mockStorage();
  editor = await createSession(scope);
  const call = {
    signal: new AbortController().signal, deadline: Date.now() + 30000, isActive: async () => true,
  };
  const changed = vi.fn();
  const unsubscribe = editor.subscribe(changed);
  await expect(editor.execute({ action: "read" }, call)).resolves.toMatchObject({ revision: 3 });
  await expect(editor.execute({ action: "read", unknown: true }, call)).rejects.toThrow();
  await expect(editor.execute({ action: "read" }, { ...call, deadline: 0 })).rejects.toThrow("expired");
  await expect(editor.execute({ action: "read" }, { ...call, signal: AbortSignal.abort() })).rejects.toThrow("expired");
  expect(changed).not.toHaveBeenCalled();
  expect(storage.commit).not.toHaveBeenCalled();
  unsubscribe();
});

function installCombinedSignal() {
  // jsdom 24 lacks the combined signal used by Chromium.
  if (!AbortSignal.any) vi.stubGlobal("AbortSignal", class extends AbortSignal {
    static any(signals: AbortSignal[]) {
      const abort = new AbortController();
      for (const signal of signals) {
        if (signal.aborted) abort.abort();
        else signal.addEventListener("abort", () => abort.abort(), { once: true });
      }
      return abort.signal;
    }
  });
}

it("protects unsaved edits and replaces a damaged checkpoint using its original token", async () => {
  installCombinedSignal();
  const storage = mockStorage();
  const project = createEmptyProject("Recording");
  const track = createTrack("audio");
  const clip = createClip("recording", track.id, 0, 320);
  track.clips.push(clip);
  project.timeline.tracks.push(track);
  project.mediaLibrary.items.push({
    id: clip.mediaId, name: "Recording.wav", type: "audio", blob: new Blob(["x"]),
    metadata: { duration: 320, width: 0, height: 0, channels: 1, sampleRate: 16000, frameRate: 0, codec: "pcm", fileSize: 1 },
    fileHandle: null, thumbnailUrl: null, waveformData: null,
  });
  const task: CaptionTask = {
    clipId: clip.id, token: "old", source: "source", endpoint: "https://captions.example", language: "en",
    updatedAt: 1, batches: [], completed: [],
  };
  storage.load.mockResolvedValueOnce({ version: 2, revision: 3, project });
  storage.loadCaptionTasks.mockResolvedValueOnce([task]);
  editor = await createSession(scope);
  const transcribe = vi.fn();
  editor.setCaptionBridge({ signal: new AbortController().signal, transcribe, settings: vi.fn(), configure: vi.fn() });
  expect(editor.getState().captionReview).toBeUndefined();
  await store().renameProject("New recording");
  const pending = openCloudCaptions(clip.id);
  const review = editor.getState().captionReview!;
  expect(review.task).toBeUndefined();
  await review.prepareDraft();
  expect(storage.backup).toHaveBeenCalledWith(expect.objectContaining({ name: "New recording" }), 3, expect.any(Function), false);
  const next = { ...task, token: "new", batches: [{ start: 0, end: 300 }, { start: 298, end: 320 }] };
  await review.persist(next);
  expect(storage.saveCaptionTask).toHaveBeenCalledWith(clip.id, "old", next, expect.any(Function));
  expect(storage.backup.mock.calls[0][2]()).toBe(true);
  review.finish();
  await pending;
  expect(storage.backup.mock.calls[0][2]()).toBe(false);
  expect(storage.commit).not.toHaveBeenCalled();
  expect(transcribe).not.toHaveBeenCalled();
});

it("only commits the reviewed captions once and protects the draft from stale settings, cancellation and failed saves", async () => {
  installCombinedSignal();
  const storage = mockStorage();
  const project = createEmptyProject("Speech");
  project.mediaLibrary.items.push({
    id: "media", name: "voice.wav", type: "audio", blob: new File(["x"], "voice.wav"),
    metadata: { duration: 10, width: 0, height: 0, channels: 1, sampleRate: 16000, frameRate: 0, codec: "pcm", fileSize: 1 },
    fileHandle: null, thumbnailUrl: null, waveformData: null,
  });
  storage.load.mockResolvedValueOnce({ version: 2, revision: 3, project });
  editor = await createSession(scope);
  const call = { signal: new AbortController().signal, deadline: Date.now() + 30000, isActive: async () => true };
  await editor.execute({ action: "insert", expectedRevision: 3, mediaId: "media", startTime: 10 }, call);
  const clipId = store().project.timeline.tracks[0].clips[0].id;
  const command = { action: "auto_caption", expectedRevision: 4, clipId, language: "en" };
  const settings = async () => ({ endpoint: "https://captions.example", version: "one" });
  const transcribe = vi.fn();
  editor.setCaptionBridge({ signal: call.signal, settings, transcribe, configure: vi.fn() });
  const preview = { version: "one", srt: "private", cues: [{ startTime: 1, endTime: 2, text: "Private transcript" }] };
  const previous = store().actionHistory.peekUndo();
  const cancelled = new AbortController();
  const lost = editor.execute(command, { ...call, signal: cancelled.signal });
  const review = editor.getState().captionReview!;
  expect(review.language).toBe("en");
  expect(transcribe).not.toHaveBeenCalled();
  cancelled.abort();
  review.finish(preview);
  await expect(lost).rejects.toThrow("cancelled");
  expect(review.signal.aborted).toBe(true);
  const outdated = editor.execute(command, call);
  editor.getState().captionReview!.finish({ ...preview, version: "old" });
  await expect(outdated).rejects.toThrow(/变更|changed/);
  expect(storage.commit).toHaveBeenCalledTimes(1);
  storage.commit.mockRejectedValueOnce(new Error("quota"));
  const failed = editor.execute(command, call);
  editor.getState().captionReview!.finish(preview);
  await expect(failed).rejects.toThrow("quota");
  expect(store().getAllTextClips()).toHaveLength(0);
  expect(store().actionHistory.peekUndo()).toBe(previous);
  const pending = editor.execute(command, call);
  const last = editor.getState().captionReview!;
  last.finish(preview);
  last.finish(preview);
  await expect(pending).resolves.toEqual({ action: "auto_caption", revision: 5, captionCount: 1 });
  expect(storage.commit).toHaveBeenCalledTimes(3);
  expect(store().getAllTextClips()).toMatchObject([{ text: "Private transcript", startTime: 11 }]);
  expect(editor.getState()).toEqual({ dirty: false, revision: 5, busy: false });
  await expect(editor.execute(command, call)).rejects.toThrow(/revision/);
});
