import "../test/install-local-storage-mock";
import { createClip, createTrack, motionEngine, sourceTimeForClip, speedForClip } from "@openreel/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useEngineStore } from "../stores/engine-store";
import { getMediaBridge } from "../bridges/media-bridge";
import { toast } from "../stores/notification-store";
import { useProjectStore } from "../stores/project-store";
import { createEmptyProject } from "../stores/project/project-helpers";
import { useTimelineStore } from "../stores/timeline-store";
import { createSession } from "./session";
import { openStorage } from "./storage";
import { confirmRemoval, confirmSaveForRead } from "./review";
import { openCloudCaptions } from "../pi/environment";
import type { CaptionTask } from "./caption-batches";

vi.mock("./storage", () => ({ openStorage: vi.fn() }));
vi.mock("./review", async importOriginal => ({
  ...await importOriginal<typeof import("./review")>(),
  confirmSaveForRead: vi.fn(),
  confirmRemoval: vi.fn(),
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
  expect(toast.error).toHaveBeenCalledWith("操作未完成", "本机存储空间不足，请释放空间后重试。");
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

async function chatSession() {
  installCombinedSignal();
  const storage = mockStorage();
  const media = getMediaBridge();
  vi.spyOn(media, "isInitialized").mockReturnValue(true);
  vi.spyOn(media, "generateThumbnailsForMedia").mockResolvedValue([{ timestamp: 0, dataUrl: "preview" }]);
  const decode = vi.spyOn(media, "importFile").mockImplementation(async file => ({
    success: true, hasWaveform: false,
    media: {
      id: "decoded", name: file.name, type: "video", blob: file, thumbnails: [], waveformData: null,
      metadata: {
        duration: 10, width: 960, height: 540, frameRate: 30, codec: "h264", sampleRate: 48000,
        channels: 2, fileSize: file.size, mimeType: file.type, rotation: 0, canDecode: true, hasVideo: true, hasAudio: true,
      },
    },
  }));
  const session = editor = await createSession(scope);
  const call = { signal: new AbortController().signal, deadline: Date.now() + 30000, isActive: async () => true };
  const page = { name: "take.mp4", type: "video/mp4", size: 4, base64: btoa("ab"), done: false };
  const readInput = vi.fn(async (id: string, offset: number) => offset === 0 ? page :
    { ...page, base64: btoa(id === "changed" ? "cx" : "cd"), done: true });
  session.setCaptionBridge({
    signal: call.signal, readInput, transcribe: vi.fn(), configure: vi.fn(),
    settings: async () => ({ endpoint: "https://captions.example", version: "one" }),
  });
  const command = { action: "import_media", expectedRevision: 3, inputId: "opaque" };
  return { storage, session, call, command, readInput, decode, page };
}

it("commits one library item before placement and deduplicates exact bytes after reload", async () => {
  const { storage, session, call, command, readInput, decode } = await chatSession();
  await expect(session.execute({ ...command, expectedRevision: 2 }, call)).rejects.toThrow("revision");
  expect(readInput).not.toHaveBeenCalled();
  const imported = await session.execute(command, call);
  expect(readInput.mock.calls.map(([id, offset]) => [id, offset])).toEqual([["opaque", 0], ["opaque", 2]]);
  const [item] = store().project.mediaLibrary.items;
  expect(imported).toEqual({ action: "import_media", revision: 4, mediaId: item.id });
  expect(item.blob).toBeInstanceOf(File);
  expect(item).toMatchObject({ type: "video", name: "take.mp4", metadata: { duration: 10, fileSize: 4 } });
  expect(store().project.timeline.tracks).toHaveLength(0);
  const [saved] = storage.commit.mock.calls[0];
  expect(saved).toEqual(store().getFullProject());
  expect(JSON.stringify(saved)).not.toContain("opaque");
  storage.load.mockResolvedValueOnce({ project: saved, revision: 4, version: 2 });
  await session.reload();
  expect(await session.execute({ ...command, inputId: "retry", expectedRevision: 4 }, call))
    .toEqual({ ...imported, reused: true });
  expect(storage.commit).toHaveBeenCalledTimes(1);
  expect(decode).toHaveBeenCalledTimes(1);
  const changed = await session.execute({ ...command, inputId: "changed", expectedRevision: 4 }, call);
  expect(changed).toMatchObject({ action: "import_media", revision: 5, mediaId: expect.not.stringMatching(item.id) });
  expect(store().project.mediaLibrary.items).toHaveLength(2);
  expect(session.getState()).toMatchObject({ revision: 5, dirty: false });
});

it("never publishes incomplete, cancelled or unsaved imports and preserves concurrent hand edits", async () => {
  const { storage, session, call, command, readInput, decode, page } = await chatSession();
  readInput.mockResolvedValueOnce({ ...page, done: true });
  await expect(session.execute(command, call)).rejects.toThrow("Incomplete attachment");
  const controller = new AbortController();
  readInput.mockImplementationOnce(async () => { controller.abort(); return page; });
  await expect(session.execute(command, { ...call, signal: controller.signal })).rejects.toThrow("no longer current");
  expect(decode).not.toHaveBeenCalled();
  expect(storage.commit).not.toHaveBeenCalled();
  storage.commit.mockRejectedValueOnce(new Error("quota"));
  await expect(session.execute(command, call)).rejects.toThrow("quota");
  expect(session.getState()).toMatchObject({ revision: 3, dirty: false });
  readInput.mockImplementationOnce(async () => { await store().renameProject("Manual"); return page; });
  await expect(session.execute(command, call)).rejects.toThrow("no longer current");
  expect(storage.commit).toHaveBeenCalledTimes(1);
  expect(store().project.name).toBe("Manual");
  expect(store().project.mediaLibrary.items).toHaveLength(0);
  expect(session.getState()).toMatchObject({ revision: 3, dirty: true });
});

it("keeps imported media, placement, captions and subsequent linked edits in separate undo stages", async () => {
  const { storage, session, call, command } = await chatSession();
  await session.execute(command, call);
  const [item] = store().project.mediaLibrary.items;
  await session.execute({ action: "insert", mediaId: item.id, expectedRevision: 4 }, call);
  const clipId = store().project.timeline.tracks[0].clips[0].id;
  const caption = session.execute({ action: "auto_caption", clipId, expectedRevision: 5 }, call);
  session.getState().captionReview!.finish({
    version: "one", srt: "private", cues: [
      { text: "Private transcript", startTime: 1, endTime: 5 },
      { text: "End", startTime: 7, endTime: 9 },
    ],
  });
  await caption;
  const initial = store().getAllTextClips();
  expect(initial).toHaveLength(2);
  const move = { action: "move", clipId, startTime: 3, expectedRevision: 6 };
  storage.commit.mockRejectedValueOnce(new Error("quota"));
  await expect(session.execute(move, call)).rejects.toThrow("quota");
  expect(store().getAllTextClips()).toEqual(initial);
  expect(store().getClip(clipId)?.startTime).toBe(0);
  const moved = await session.execute(move, call);
  expect(JSON.stringify(moved)).not.toContain("Private transcript");
  expect(store().getAllTextClips().map(cue => cue.startTime)).toEqual([4, 10]);
  await session.execute({ action: "trim", clipId, inPoint: 2, outPoint: 8, expectedRevision: 7 }, call);
  const trimmed = store().getAllTextClips();
  expect(trimmed).toMatchObject([{ startTime: 3, duration: 3 }, { startTime: 8, duration: 1 }]);
  await session.execute({ action: "split", clipId, time: 5, expectedRevision: 8 }, call);
  const right = store().project.timeline.tracks.find(row => row.clips.length)!.clips[1];
  const split = store().getAllTextClips();
  expect(split).toMatchObject([
    { startTime: 3, duration: 2, metadata: { captionSourceClipId: clipId } },
    { startTime: 5, duration: 1, metadata: { captionSourceClipId: right.id } },
    { startTime: 8, duration: 1, metadata: { captionSourceClipId: right.id } },
  ]);
  expect(new Set(split.map(cue => cue.id)).size).toBe(3);
  const ripple = { action: "ripple_delete", clipId, expectedRevision: 9 };
  vi.mocked(confirmRemoval).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await expect(session.execute(ripple, call)).rejects.toThrow("not confirmed");
  expect(confirmRemoval).toHaveBeenCalledWith(expect.objectContaining({ removedCaptions: 1, shiftedCaptions: 2 }), call);
  expect(store().getAllTextClips()).toEqual(split);
  await session.execute(ripple, call);
  expect(store().getClip(clipId)).toBeUndefined();
  expect(store().getClip(right.id)?.startTime).toBe(3);
  expect(store().getAllTextClips().map(cue => cue.startTime)).toEqual([3, 6]);
  const deletion = { action: "delete", clipId: right.id, expectedRevision: 10 };
  vi.mocked(confirmRemoval).mockResolvedValueOnce(true);
  await session.execute(deletion, call);
  expect(confirmRemoval).toHaveBeenLastCalledWith(expect.objectContaining({ removedCaptions: 2, shiftedCaptions: 0 }), call);
  expect(store().getAllTextClips()).toEqual([]);
  expect(store().project.timeline.duration).toBe(0);
  expect(storage.commit.mock.calls.at(-1)![0]).toEqual(store().getFullProject());

  await store().undo();
  expect(store().getAllTextClips().map(cue => cue.startTime)).toEqual([3, 6]);
  await store().undo();
  expect(store().getAllTextClips()).toEqual(split);
  expect(store().getClip(right.id)?.startTime).toBe(5);
  await store().undo();
  expect(store().getAllTextClips()).toEqual(trimmed);
  expect(store().getClip(right.id)).toBeUndefined();
  await store().undo();
  expect(store().getAllTextClips().map(cue => cue.startTime)).toEqual([4, 10]);
  await store().undo();
  expect(store().getAllTextClips()).toEqual(initial);
  await store().undo();
  expect(store().getAllTextClips()).toEqual([]);
  expect(store().getClip(clipId)).toBeDefined();
  await store().undo();
  expect(store().project.timeline.tracks).toHaveLength(0);
  expect(store().getMediaItem(item.id)).toBeDefined();
  expect((await store().undo()).success).toBe(true);
  expect(store().getMediaItem(item.id)).toBeUndefined();
  expect((await store().redo()).success).toBe(true);
  expect(store().getMediaItem(item.id)?.blob).toBe(item.blob);
  for (let i = 0; i < 5; i++) expect((await store().redo()).success).toBe(true);
  expect(store().getAllTextClips()).toEqual(split);
  expect(store().getClip(right.id)?.startTime).toBe(5);
});

it("respects caption locks and rejects a stale removal review without overwriting manual edits", async () => {
  const { session, storage, call, command } = await chatSession();
  await session.execute(command, call);
  const [item] = store().project.mediaLibrary.items;
  await session.execute({ action: "insert", mediaId: item.id, expectedRevision: 4 }, call);
  const clipId = store().project.timeline.tracks[0].clips[0].id;
  const plan = store().prepareCloudCaptions(clipId, [{ startTime: 1, endTime: 4, text: "Hello" }])!;
  plan.apply();
  const row = store().project.timeline.tracks.find(track => track.role === "captions")!;
  await store().lockTrack(row.id, true);
  await session.save();
  for (const params of [
    { action: "delete" }, { action: "ripple_delete" }, { action: "move", startTime: 4 },
    { action: "split", time: 2 }, { action: "trim", duration: 2 },
  ]) {
    await expect(session.execute({ ...params, clipId, expectedRevision: 6 }, call)).rejects.toMatchObject({ code: "TRACK_LOCKED" });
  }
  expect(storage.commit).toHaveBeenCalledTimes(3);
  await store().lockTrack(row.id, false);
  await session.save();
  vi.mocked(confirmRemoval).mockImplementationOnce(async () => {
    await store().renameProject("Changed while confirming");
    return true;
  });
  await expect(session.execute({ action: "delete", clipId, expectedRevision: 7 }, call)).rejects.toThrow("no longer current");
  expect(storage.commit).toHaveBeenCalledTimes(4);
  expect(store().project.name).toBe("Changed while confirming");
  expect(store().getClip(clipId)).toBeDefined();
  expect(store().getAllTextClips()).toMatchObject([{ startTime: 1, duration: 3 }]);
});

it("does not commit a stale, cancelled, or superseded editor operation", async () => {
  const { storage, session, call } = await chatSession();
  expect(await session.commitOperation(3, call)).toBe(3);
  await store().renameProject("Operation");
  await expect(session.commitOperation(2, call)).rejects.toThrow("revision");
  await expect(session.commitOperation(3, { ...call, isActive: async () => false })).rejects.toThrow("no longer current");
  const isActive = async () => { await store().renameProject("Manual"); return true; };
  await expect(session.commitOperation(3, { ...call, isActive })).rejects.toThrow("no longer current");
  expect(storage.commit).not.toHaveBeenCalled();
  expect(store().project.name).toBe("Manual");
  expect(session.getState().dirty).toBe(true);
  expect(await session.commitOperation(3, call)).toBe(4);
  expect(storage.commit).toHaveBeenCalledWith(expect.objectContaining({ name: "Manual" }), 3, expect.any(Function));
});

it("rolls back failed staged operations including overlays, retained files and redo history", async () => {
  const { session, command, call, storage } = await chatSession();
  await session.execute(command, call);
  const [item] = store().project.mediaLibrary.items;
  await session.execute({ action: "insert", mediaId: item.id, expectedRevision: 4 }, call);
  const row = store().project.timeline.tracks[0];
  const create = () => store().createTextClip(row.id, 1, "Original", 2);
  const { result: title, revision } = await session.runOperation(create, 5, call);
  expect(revision).toBe(6);
  expect(title?.text).toBe("Original");
  expect((await session.runOperation(() => store().undo(), 6, call)).revision).toBe(7);
  const before = store().getFullProject();
  const redo = store().actionHistory.peekRedo();
  const rename = () => store().renameProject("New");
  storage.commit.mockRejectedValueOnce(new Error("quota"));
  await expect(session.runOperation(rename, 7, call)).rejects.toThrow("quota");
  expect(store().getFullProject()).toEqual({ ...before, name: "Saved" });
  expect(store().actionHistory.peekRedo()).toBe(redo);
  expect(store().getMediaItem(item.id)?.blob).toBe(item.blob);
  expect(session.getState()).toMatchObject({ dirty: false, revision: 7 });
  await expect(session.runOperation(() => { create(); throw new Error("failed halfway"); }, 7, call)).rejects.toThrow("failed halfway");
  expect(store().getAllTextClips()).toHaveLength(0);
  expect(store().actionHistory.peekRedo()).toBe(redo);
  expect((await session.runOperation(() => store().redo(), 7, call)).revision).toBe(8);
  expect(store().getAllTextClips()).toMatchObject([{ id: title!.id, text: "Original" }]);
  await expect(session.runOperation(rename, 7, call)).rejects.toThrow("revision");
  expect(store().project.name).toBe("Saved");
});

it("does not roll back a newer hand edit when an operation loses a save race", async () => {
  const { session, call, storage } = await chatSession();
  storage.commit.mockImplementationOnce(async (_project, _revision, current) => {
    await store().renameProject("Manual");
    expect(current()).toBe(false);
    throw new Error("Draft changed");
  });
  await expect(session.runOperation(() => store().renameProject("Agent"), 3, call)).rejects.toThrow("Draft changed");
  expect(store().project.name).toBe("Manual");
  expect(session.getState()).toMatchObject({ dirty: true, revision: 3 });
  const blocked = vi.fn();
  await expect(session.runOperation(blocked, 3, call)).rejects.toThrow("manual");
  expect(blocked).not.toHaveBeenCalled();
});

it("uses the same placement on retries and after reopening with a rotated attachment token", async () => {
  const { session, storage, command, call, readInput } = await chatSession();
  const prefix = "f".repeat(64) + ".";
  const inputId = prefix + crypto.randomUUID();
  await session.execute({ ...command, inputId }, call);
  const mediaId = store().project.mediaLibrary.items[0].id;
  const placement = { action: "insert", inputId, mediaId, expectedRevision: 4 };
  await expect(session.execute({ ...placement, inputId: "unrelated" }, call)).rejects.toThrow("Import");
  const placed = await session.execute(placement, call);
  const [clip] = store().project.timeline.tracks[0].clips;
  expect(placed).toMatchObject({ action: "insert", revision: 5, clipId: clip.id });
  const memory = store().actionHistory.peekUndo();
  await expect(session.execute({ ...placement, expectedRevision: 5 }, call))
    .resolves.toEqual({ ...placed, reused: true });
  expect(store().actionHistory.peekUndo()).toBe(memory);
  expect(storage.commit).toHaveBeenCalledTimes(2);
  const [saved] = storage.commit.mock.calls[1];
  expect(JSON.stringify(saved)).not.toContain(inputId);
  expect(JSON.stringify(placed)).not.toContain("chatPlacementId");

  session.dispose();
  storage.load.mockResolvedValueOnce({ version: 2, revision: 5, project: saved });
  editor = await createSession(scope);
  editor.setCaptionBridge({ readInput, signal: call.signal, settings: vi.fn(), transcribe: vi.fn(), configure: vi.fn() });
  const rotated = prefix + crypto.randomUUID();
  await expect(editor.execute({ ...command, inputId: rotated, expectedRevision: 5 }, call))
    .resolves.toMatchObject({ mediaId, revision: 5, reused: true });
  await expect(editor.execute({ ...placement, inputId: rotated, expectedRevision: 5 }, call))
    .resolves.toMatchObject({ clipId: clip.id, revision: 5, reused: true });
  expect(store().project.timeline.tracks[0].clips).toHaveLength(1);
  expect(storage.commit).toHaveBeenCalledTimes(2);

  // A separate request may intentionally place the same file again.
  const next = "e".repeat(64) + "." + crypto.randomUUID();
  await editor.execute({ ...command, inputId: next, expectedRevision: 5 }, call);
  await editor.execute({ ...placement, inputId: next, expectedRevision: 5 }, call);
  expect(store().project.timeline.tracks[0].clips).toHaveLength(2);
  await editor.runOperation(() => store().undo(), 6, call);
  expect(store().project.timeline.tracks[0].clips).toHaveLength(1);
  await editor.execute({ ...placement, inputId: next, expectedRevision: 7 }, call);
  expect(store().project.timeline.tracks[0].clips).toHaveLength(2);
  expect(editor.getState().revision).toBe(8);
});

it("trims a retimed source in source seconds, preserving unrelated titles and their original order", async () => {
  const { session, command, call, storage } = await chatSession();
  await session.execute(command, call);
  const [item] = store().project.mediaLibrary.items;
  await session.execute({ action: "insert", mediaId: item.id,
    startTime: 4, inPoint: 2, outPoint: 8, expectedRevision: 4 }, call);
  const clip = store().project.timeline.tracks[0].clips[0];
  await session.runOperation(() => store().executeAction({
    type: "clip/setSpeed", id: crypto.randomUUID(), timestamp: Date.now(), params: { clipId: clip.id, speed: 2 },
  }), 5, call);
  store().prepareCloudCaptions(clip.id, [
    { text: "Early", startTime: 0, endTime: 0.4 },
    { text: "Speech", startTime: 0.5, endTime: 2.5 },
  ])!.apply();
  const captionRow = store().getAllTextClips()[0].trackId;
  const title = store().createTextClip(captionRow, 4.5, "Unrelated overlay", 1)!;
  const original = store().getAllTextClips();
  await session.save();
  const result = await session.execute({ action: "trim", clipId: clip.id, inPoint: 4, duration: 2, expectedRevision: 7 }, call);
  expect(store().getClip(clip.id)).toMatchObject({ inPoint: 4, outPoint: 8, duration: 2, startTime: 4 });
  expect(result).toMatchObject({ tracks: [{ clips: [] }, { clips: [{ captionCount: 1 }] }] });
  expect(store().getAllTextClips()).toMatchObject([{ startTime: 4, duration: 1.5, text: "Speech" }, title]);
  const after = store().getAllTextClips();
  expect(storage.commit.mock.calls.at(-1)![0].textClips).toEqual(after);
  await store().undo();
  expect(store().getAllTextClips()).toEqual(original);
  await store().redo();
  expect(store().getAllTextClips()).toEqual(after);
});
