import { describe, expect, it, vi } from "vitest";
import type { ActionResult, Clip, Project } from "@openreel/core";
import { useTimelineStore } from "../stores/timeline-store";
import { syncPiTimeline } from "./pi-timeline";
import { PiDraftController, openProjectVideo, readProjectMedia, serializeDraft, type DraftEditor, type DraftRecord, type PiContext } from "./pi-draft";

const a: PiContext = { sessionId: "a", projectPath: "/project" };
const b: PiContext = { sessionId: "b", projectPath: "/project" };
function project(name: string, duration = 0): Project {
  return { id: name, name, createdAt: 1, modifiedAt: 1,
    settings: { width: 1920, height: 1080, frameRate: 30, sampleRate: 48000, channels: 2 },
    timeline: { duration, tracks: [], subtitles: [], markers: [] }, mediaLibrary: { items: [] } };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
function harness() {
  let current = project("initial");
  let mediaMtime = 10.25;
  const listeners = new Set<() => void>();
  const change = (next: Project) => { current = next; listeners.forEach((listener) => listener()); };
  const records = new Map<string, DraftRecord>([
    ["a", { formatVersion: 2 as const, revision: 1, project: project("A"), mediaPaths: {} }],
    ["b", { formatVersion: 2 as const, revision: 4, project: project("B"), mediaPaths: {} }],
  ]);
  const invoke = vi.fn(async (channel: string, payload?: Record<string, unknown>): Promise<unknown> => {
    const id = String(payload?.sessionId);
    if (channel === "openreel.draft.load") {
      const record = records.get(id);
      const newerThan = payload?.newerThan;
      return record && typeof newerThan === "number" && record.revision <= newerThan ? null : record;
    }
    if (channel === "openreel.draft.save") {
      const previous = records.get(id)!;
      if (payload?.expectedRevision !== previous.revision) throw new Error("Revision conflict");
      const next: DraftRecord = { formatVersion: 2 as const, revision: previous.revision + 1, project: payload.project as Project, mediaPaths: payload.mediaPaths as Record<string, string> };
      records.set(id, next);
      return next;
    }
    if (channel === "openreel.media.source") return { url: "openreel-media://asset/" + id + "-" + String(Math.round(mediaMtime * 100)), size: 3, mtimeMs: mediaMtime };
    if (channel === "openreel.media.stat") return { size: 3, mtimeMs: mediaMtime };
    if (channel === "openreel.media.read") return { bytes: [1, 2, 3], totalSize: 3 };
    throw new Error(`Unexpected channel ${channel}`);
  });
  const getDroppedFilePath = vi.fn((): string | null => "/project/source.mp4");
  const bridge = { invoke, on: (): (() => void) => () => {}, getDroppedFilePath };
  const importMedia = async (file: File): Promise<ActionResult> => {
      change({ ...current, mediaLibrary: { items: [...current.mediaLibrary.items, {
        id: "media", name: file.name, type: "video", fileHandle: null, blob: file,
        metadata: { duration: 3, width: 1920, height: 1080, frameRate: 30, sampleRate: 48000, channels: 2, fileSize: file.size, codec: "avc" },
        thumbnailUrl: "blob:thumbnail", waveformData: null,
      }] } });
      return { success: true, actionId: "media" };
  };
  const editor: DraftEditor = {
    getProject: () => current, createProject: (name) => change(project(name)), loadProject: change,
    addMedia: (items) => change({ ...current, mediaLibrary: { items: [...current.mediaLibrary.items, ...items] } }),
    replaceMedia: (replacement) => change({ ...current, mediaLibrary: { items: current.mediaLibrary.items.map(
      item => item.id === replacement.id ? replacement : item,
    ) } }),
    syncTimeline: syncPiTimeline,
    prepare: async () => {}, restoreMedia: async (value, blobs, reused) => ({ ...value, mediaLibrary: { items: value.mediaLibrary.items.map(
      (item) => ({ ...item, ...reused.get(item.id), blob: reused.get(item.id)?.blob ?? blobs.get(item.id) ?? null }),
    ) } }),
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  const controller = new PiDraftController(bridge, editor);
  const pick = (path: string) => {
    getDroppedFilePath.mockReturnValue("/project/" + path);
    return controller.importFile(new File(["abc"], "selection.mp4", { lastModified: Math.trunc(mediaMtime) }), importMedia);
  };
  const setMediaMtime = (value: number) => { mediaMtime = value; };
  return { controller, bridge, editor, records, invoke, change, importMedia, pick, setMediaMtime, current: () => current };
}

const stagedVideo = {
  path: "video-edits/a/media/normalized.mp4", name: "Phone HEVC.MOV", kind: "video",
  url: "openreel-media://asset/new-video",
  metadata: { duration: 15, width: 1920, height: 1080, frameRate: 30,
    sampleRate: 48000, channels: 2, fileSize: 4 * 1024 ** 3, codec: "h264", hasAudio: true, hasVideo: true },
};

function withSourceClip(original: Project): Project {
  const clip: Clip = {
    id: "dialogue", mediaId: "media", trackId: "main-track", startTime: 0, duration: 2,
    inPoint: 1, outPoint: 3, effects: [], audioEffects: [], keyframes: [], volume: 0.8,
    transform: { position: { x: 0, y: 0 }, scale: { x: 1, y: 1 },
      anchor: { x: 0.5, y: 0.5 }, rotation: 0, opacity: 1 },
  };
  return { ...original, timeline: { ...original.timeline, duration: 2, tracks: [
    { id: "main-track", name: "Dialogue", type: "video", clips: [clip], transitions: [],
      hidden: false, locked: false, muted: false, solo: false },
  ] } };
}

async function savedVideo(h: ReturnType<typeof harness>) {
  await h.controller.activate(a);
  await h.pick("source.mp4");
  h.change(withSourceClip(h.current()));
  await h.controller.save();
}

describe("Pi session drafts", () => {
  it("applies a confirmed edit only to the active draft it was opened for", async () => {
    const h = harness();
    await h.controller.activate(a);
    const apply = vi.fn();
    const target = h.controller.captureTarget()!;
    h.invoke.mockResolvedValueOnce({ ...a, projectPath: "/other-project" });
    expect(await target(apply)).toBe(false);
    expect(apply).not.toHaveBeenCalled();

    h.invoke.mockResolvedValueOnce(a);
    expect(await target(apply)).toBe(true);
    expect(apply).toHaveBeenCalledOnce();
  });

  it("rejects confirmation after a session switch is requested even while the old project is visible", async () => {
    const h = harness();
    await h.controller.activate(a);
    const target = h.controller.captureTarget()!;
    const lookup = deferred<PiContext>();
    h.invoke.mockImplementationOnce(() => lookup.promise);
    const apply = vi.fn();
    const confirmed = target(apply);
    const switchSession = h.controller.activate(b);
    lookup.resolve(a);
    expect(await confirmed).toBe(false);
    await switchSession;
    expect(h.current().name).toBe("B");
    expect(apply).not.toHaveBeenCalled();
  });

  it("keeps manual changes and a newer Agent revision intact while a confirmation is open", async () => {
    const h = harness();
    await h.controller.activate(a);
    const apply = vi.fn();
    const initialTarget = h.controller.captureTarget()!;
    h.change(project("A edited"));
    expect(await initialTarget(apply)).toBe(false);

    const dirtyTarget = h.controller.captureTarget()!;
    h.records.set("a", { formatVersion: 2 as const, revision: 2, project: project("A agent edit"), mediaPaths: {} });
    await h.controller.refresh(a);
    expect(h.controller.getState()).toMatchObject({ dirty: true, newerRevision: 2 });
    expect(await dirtyTarget(apply)).toBe(false);
    expect(h.current().name).toBe("A edited");
    expect(apply).not.toHaveBeenCalled();
  });

  it("rejects a confirmed edit when an Agent has saved since the last refresh", async () => {
    const h = harness();
    await h.controller.activate(a);
    const target = h.controller.captureTarget()!;
    const apply = vi.fn();
    h.records.set("a", { formatVersion: 2 as const, revision: 2, project: project("A agent edit"), mediaPaths: {} });
    h.invoke.mockResolvedValueOnce(a);
    expect(await target(apply)).toBe(false);
    expect(h.controller.getState()).toMatchObject({ revision: 1, newerRevision: null });
    expect(h.current().name).toBe("A");
    expect(apply).not.toHaveBeenCalled();
  });

  it("adds native-picker sources to the active library and saves a path without reading video bytes", async () => {
    const h = harness();
    await h.controller.activate(a);
    const url = "openreel-media://asset/native-picker";
    h.invoke.mockResolvedValueOnce({ files: [{
      path: "video-edits/a/media/staged.mp4", name: "Phone HEVC.MOV", kind: "video", url,
      metadata: { duration: 15, width: 1920, height: 1080, frameRate: 30,
        sampleRate: 48000, channels: 2, fileSize: 4 * 1024 ** 3, codec: "h264", hasAudio: true },
    }] });
    await h.controller.pickFiles();
    const item = h.current().mediaLibrary.items[0];
    expect(item).toMatchObject({ name: "Phone HEVC.MOV", blob: null, openReelMediaUrl: url });
    expect(h.invoke).toHaveBeenCalledWith("openreel.media.pick", a);
    expect(h.invoke.mock.calls.map(([channel]) => channel)).not.toContain("openreel.media.read");
    expect(h.controller.getState().dirty).toBe(true);

    await h.controller.save();
    expect(h.records.get("a")?.mediaPaths).toEqual({ [item.id]: "video-edits/a/media/staged.mp4" });
    expect(h.records.get("a")?.project?.mediaLibrary.items[0]).not.toHaveProperty("openReelMediaUrl");
  });

  it("passes trusted dropped paths to the host as one batch, without opening the dropped video in the renderer", async () => {
    const h = harness();
    await h.controller.activate(a);
    const file = new File(["not read by renderer"], "Phone HEVC.MOV");
    h.bridge.getDroppedFilePath.mockReturnValueOnce("/outside/Phone HEVC.MOV");
    h.invoke.mockResolvedValueOnce({ files: [stagedVideo] });
    const drop = h.controller.dropFiles([file]);
    expect(h.bridge.getDroppedFilePath).toHaveBeenCalledWith(file);
    await drop;

    expect(h.invoke).toHaveBeenCalledWith("openreel.media.drop", { ...a, paths: ["/outside/Phone HEVC.MOV"] });
    expect(h.invoke.mock.calls.map(([channel]) => channel)).not.toContain("openreel.media.read");
    const item = h.current().mediaLibrary.items[0];
    expect(item).toMatchObject({ name: stagedVideo.name, blob: null, openReelMediaUrl: stagedVideo.url });
    await h.controller.save();
    expect(h.records.get("a")?.mediaPaths).toEqual({ [item.id]: stagedVideo.path });
  });

  it("rejects a mixed batch before staging if any dropped File has no native path", async () => {
    const h = harness();
    await h.controller.activate(a);
    h.bridge.getDroppedFilePath.mockReturnValueOnce("/outside/valid.mov").mockReturnValueOnce(null);

    await h.controller.dropFiles([new File([], "valid.mov"), new File([], "synthetic.mp4")]);

    expect(h.invoke.mock.calls.map(([channel]) => channel)).not.toContain("openreel.media.drop");
    expect(h.current().mediaLibrary.items).toEqual([]);
    expect(h.controller.getState()).toMatchObject({ dirty: false, busy: false });
  });

  it("replaces the source in place and keeps its ID, clip timing and old saved revision until Save", async () => {
    const h = harness();
    await savedVideo(h);
    const oldTimeline = h.current().timeline;
    h.invoke.mockResolvedValueOnce({ files: [stagedVideo] });

    await h.controller.replaceMedia("media");

    expect(h.invoke).toHaveBeenCalledWith("openreel.media.pick", { ...a, mode: "replace", expectedRevision: 2, mediaId: "media" });
    expect(h.invoke).toHaveBeenCalledWith("openreel.draft.load", { ...a, newerThan: 2 });
    expect(h.current().timeline).toBe(oldTimeline);
    expect(h.current().mediaLibrary.items).toHaveLength(1);
    expect(h.current().mediaLibrary.items[0]).toMatchObject({ id: "media", name: stagedVideo.name, blob: null, openReelMediaUrl: stagedVideo.url });
    expect(h.records.get("a")?.mediaPaths).toEqual({ media: "source.mp4" });
    expect(h.controller.getState()).toMatchObject({ revision: 2, dirty: true });
    await h.controller.save();
    expect(h.records.get("a")?.mediaPaths).toEqual({ media: stagedVideo.path });
    expect(h.records.get("a")?.revision).toBe(3);
  });

  it.each([
    { label: "cancelled", files: [], error: false },
    { label: "multiple files", files: [stagedVideo, stagedVideo], error: true },
    { label: "too short", files: [{ ...stagedVideo, metadata: { ...stagedVideo.metadata, duration: 2 } }], error: true },
  ])("preserves the previous source when native replacement is $label", async ({ files, error }) => {
    const h = harness();
    await savedVideo(h);
    const previous = h.current();
    h.invoke.mockResolvedValueOnce({ files });

    await h.controller.replaceMedia("media");

    expect(h.current()).toBe(previous);
    expect(h.records.get("a")?.mediaPaths).toEqual({ media: "source.mp4" });
    expect(h.controller.getState()).toMatchObject({ revision: 2, dirty: false, busy: false });
    expect(Boolean(h.controller.getState().error)).toBe(error);
  });

  it("preserves a playable old source if the saved revision changes while choosing a replacement", async () => {
    const h = harness();
    await savedVideo(h);
    const previous = h.current();
    const selected = deferred<unknown>();
    const started = deferred<void>();
    h.invoke.mockImplementationOnce(() => {
      started.resolve();
      return selected.promise;
    });
    const replacing = h.controller.replaceMedia("media");
    await started.promise;
    h.records.set("a", { ...h.records.get("a")!, revision: 3 });
    selected.resolve({ files: [stagedVideo] });
    await replacing;

    expect(h.current()).toBe(previous);
    expect(h.records.get("a")?.mediaPaths).toEqual({ media: "source.mp4" });
    expect(h.controller.getState()).toMatchObject({ revision: 2, dirty: false, busy: false, errorCode: "REVISION_CONFLICT" });
  });

  it("ignores native-picker results delivered after a session switch", async () => {
    const h = harness();
    await h.controller.activate(a);
    const reply = deferred<unknown>();
    const started = deferred<undefined>();
    h.invoke.mockImplementationOnce(() => {
      started.resolve(undefined);
      return reply.promise;
    });
    const pick = h.controller.pickFiles();
    await started.promise;
    const changeSession = h.controller.activate(b);
    reply.resolve({ files: [{ path: "stale.mp4", kind: "video", url: "openreel-media://asset/stale" }] });
    await pick;
    await changeSession;
    expect(h.current().name).toBe("B");
    expect(h.current().mediaLibrary.items).toHaveLength(0);
    expect(h.records.get("a")?.mediaPaths).toEqual({});
  });

  it("captures a local analysis target only for a clean saved draft", async () => {
    const h = harness();
    await h.controller.activate(a);
    const target = h.controller.captureAnalysisTarget();
    expect(target).toMatchObject({ context: a, revision: 1 });
    h.change(project("manual edit"));
    expect(target?.isCurrent()).toBe(false);
    expect(h.controller.captureAnalysisTarget()).toBeNull();
    await h.controller.save();
    const nextTarget = h.controller.captureAnalysisTarget();
    expect(nextTarget?.revision).toBe(2);
    const pendingSwitch = h.controller.activate(b);
    expect(nextTarget?.isCurrent()).toBe(false);
    await pendingSwitch;
  });

  it("separates audio for the saved clip and reloads the committed project in the original session", async () => {
    const h = harness();
    await h.controller.activate(a);
    h.invoke.mockImplementationOnce(async (_channel, payload) => {
      expect(payload).toEqual({ ...a, clipId: "dialogue", expectedRevision: 1, jobId: expect.any(String) });
      h.records.set("a", { formatVersion: 2, revision: 2, project: project("A with separated WAV"), mediaPaths: {} });
      return { revision: 2 };
    });
    await h.controller.separateAudio("dialogue");
    expect(h.invoke).toHaveBeenCalledWith("openreel.audio.separate", expect.objectContaining({ ...a, clipId: "dialogue" }));
    expect(h.current().name).toBe("A with separated WAV");
    expect(h.controller.getState()).toMatchObject({ revision: 2, dirty: false });
  });

  it("refuses unsaved audio separation and cancels only the renderer's own job", async () => {
    const h = harness();
    await h.controller.activate(a);
    h.change(project("edited project"));
    await h.controller.separateAudio("clip-1");
    expect(h.controller.getState().error).toContain("Save the current draft");
    expect(h.invoke.mock.calls.map(([method]) => method)).not.toContain("openreel.audio.separate");
    await h.controller.save();

    const inFlight = deferred<unknown>();
    h.invoke.mockImplementationOnce(() => inFlight.promise);
    const run = h.controller.separateAudio("clip-1");
    const jobId = h.controller.getState().separationJobId!;
    const calls = h.invoke.mock.calls.length;
    await h.controller.cancelAudioSeparation("another-job");
    expect(h.invoke.mock.calls).toHaveLength(calls);

    h.invoke.mockResolvedValueOnce({ ok: true });
    await h.controller.cancelAudioSeparation(jobId);
    expect(h.invoke).toHaveBeenCalledWith("openreel.analysis.cancel", { ...a, jobId });
    inFlight.resolve(null);
    await run;
    expect(h.controller.getState()).toMatchObject({ separationJobId: undefined, error: null, revision: 2 });
  });

  it("opens the next session at the timeline start and keeps the cursor on a same-session refresh", async () => {
    const h = harness();
    h.records.set("b", { formatVersion: 2 as const, revision: 0, project: null, mediaPaths: {} });
    await h.controller.activate(a);
    const timeline = useTimelineStore.getState();
    timeline.startScrubbing(1);
    timeline.play();
    timeline.setLoopRange(1, 2);
    timeline.setLoopEnabled(true);
    timeline.setScrollX(50);

    await h.controller.activate(b);

    expect(h.current().name).toBe("会话视频");
    expect(useTimelineStore.getState()).toMatchObject({
      playheadPosition: 0, playbackState: "stopped", isScrubbing: false,
      scrubPosition: null, loopEnabled: false, scrollX: 0,
    });

    timeline.setPlayheadPosition(2);
    const updated = project("B agent edit", 3);
    h.records.set("b", { formatVersion: 2 as const, revision: 1, project: updated, mediaPaths: {} });
    await h.controller.activate(b);

    expect(h.current().name).toBe("B agent edit");
    expect(useTimelineStore.getState().playheadPosition).toBe(2);

    const shorter = project("B shorter Agent edit", 1);
    h.records.set("b", { formatVersion: 2 as const, revision: 2, project: shorter, mediaPaths: {} });
    await h.controller.refresh(b);
    expect(useTimelineStore.getState().playheadPosition).toBe(1);
    h.controller.dispose();
  });

  it("keeps the current cursor if a different session never loads", async () => {
    const h = harness();
    h.records.set("a", { formatVersion: 2 as const, revision: 1, project: project("A", 4), mediaPaths: {} });
    await h.controller.activate(a);
    useTimelineStore.getState().seekTo(3);
    const started = deferred<void>();
    const ready = deferred<void>();
    h.editor.prepare = () => { started.resolve(); return ready.promise; };

    const away = h.controller.activate(b);
    await started.promise;
    const back = h.controller.activate(a);
    ready.resolve();
    await Promise.all([away, back]);

    expect(h.current().name).toBe("A");
    expect(useTimelineStore.getState().playheadPosition).toBe(3);
    h.controller.dispose();
  });

  it("imports a relative MP4, saves plain project data and rehydrates the saved source", async () => {
    const h = harness();
    await h.controller.activate(a);
    await h.pick("video/source.mp4");
    expect(h.controller.getState().dirty).toBe(true);
    await h.controller.save();
    expect(h.controller.getState()).toMatchObject({ revision: 2, dirty: false, error: null });
    expect(h.records.get("a")?.mediaPaths).toEqual({ media: "video/source.mp4" });
    expect(h.records.get("a")?.project?.mediaLibrary.items[0]).toMatchObject({ blob: null, fileHandle: null, thumbnailUrl: null });
    await h.controller.activate(b);
    await h.controller.activate(a);
    expect(h.current().mediaLibrary.items[0]).toMatchObject({ blob: null, openReelMediaUrl: "openreel-media://asset/a-1025" });
    expect(h.current().timeline).toEqual(h.records.get("a")?.project?.timeline);
    h.controller.dispose();
  });

  it("imports the broker-verified file selected in the native dialog", async () => {
    const h = harness();
    await h.controller.activate(a);
    h.bridge.getDroppedFilePath.mockReturnValue("/project/video/source.mp4");
    const picked = new File(["mp4"], "source.mp4", { type: "video/mp4", lastModified: 10 });
    await expect(h.controller.importFile(picked, h.importMedia)).resolves.toMatchObject({
      success: true, actionId: "media",
    });
    expect(h.current().mediaLibrary.items[0].blob?.size).toBe(3);
    await h.controller.save();
    expect(h.records.get("a")?.mediaPaths).toEqual({ media: "video/source.mp4" });
    expect(h.invoke).toHaveBeenCalledWith("openreel.media.source", { ...a, path: "video/source.mp4" });
    expect(h.invoke.mock.calls.map(([channel]) => channel)).not.toContain("openreel.media.read");
    h.controller.dispose();
  });

  it.each([null, "/project-other/source.mp4", "/project/video/../../other.mp4", "/project/source.webm"])(
    "refuses a native selection outside the rooted MP4 scope (%s)",
    async (selectedPath) => {
      const h = harness();
      await h.controller.activate(a);
      h.bridge.getDroppedFilePath.mockReturnValue(selectedPath);
      const importer = vi.fn(h.importMedia);
      const picked = new File(["unverified"], "source.mp4", { type: "video/mp4" });
      await expect(h.controller.importFile(picked, importer)).resolves.toMatchObject({ success: false });
      expect(importer).not.toHaveBeenCalled();
      expect(h.invoke.mock.calls.map(([channel]) => channel)).toEqual(["openreel.draft.load"]);
      expect(h.controller.getState()).toMatchObject({ dirty: false, busy: false });
      h.controller.dispose();
    },
  );

  it("retains the completed file and rejects the remainder of a batch when its session changes", async () => {
    const h = harness();
    await h.controller.activate(a);
    const started = deferred<void>();
    const decoded = deferred<void>();
    const importer = vi.fn(async (file: File) => {
      started.resolve();
      await decoded.promise;
      return h.importMedia(file);
    });

    const first = h.controller.importFile(new File(["abc"], "first.mp4", { lastModified: 10 }), importer);
    const second = h.controller.importFile(new File(["def"], "second.mp4", { lastModified: 10 }), importer);
    await started.promise;
    const switching = h.controller.activate(b);
    decoded.resolve();
    expect(await first).toMatchObject({ success: true });
    expect(await second).toMatchObject({ success: false });
    await switching;

    expect(importer).toHaveBeenCalledTimes(1);
    expect(h.current().mediaLibrary.items).toEqual([]);
    await h.controller.activate(a);
    expect(h.current().mediaLibrary.items).toHaveLength(1);
    await h.controller.save();
    expect(h.records.get("a")?.mediaPaths).toEqual({ media: "source.mp4" });
    h.controller.dispose();
  });

  it("saves the new source reference when a native selection replaces existing media", async () => {
    const h = harness();
    await h.controller.activate(a);
    await h.pick("source.mp4");
    await h.controller.save();

    h.bridge.getDroppedFilePath.mockReturnValue("/project/assets/replacement.mp4");
    const replace = async (file: File): Promise<ActionResult> => {
      const project = h.current();
      const [previous] = project.mediaLibrary.items;
      h.change({ ...project, mediaLibrary: { items: [{ ...previous, blob: file, name: file.name }] } });
      return { success: true, actionId: previous.id };
    };
    const selection = new File(["abc"], "replacement.mp4", { type: "video/mp4", lastModified: 10 });
    await expect(h.controller.importFile(selection, replace)).resolves.toMatchObject({
      success: true, actionId: "media",
    });
    await h.controller.save();
    expect(h.records.get("a")?.mediaPaths).toEqual({ media: "assets/replacement.mp4" });
    expect(h.records.get("a")?.project?.mediaLibrary.items[0].name).toEqual("replacement.mp4");
    h.controller.dispose();
  });

  it("retains dirty edits per session and refreshes clean drafts after an agent update", async () => {
    const h = harness();
    await h.controller.activate(a);
    h.change({ ...h.current(), name: "A local edit" });
    await h.controller.activate(b);
    expect(h.current().name).toBe("B");
    await h.controller.activate(a);
    expect(h.current().name).toBe("A local edit");
    expect(h.controller.getState()).toMatchObject({ dirty: true, revision: 1 });
    await h.controller.save();
    h.records.set("a", { formatVersion: 2 as const, revision: 3, project: project("A agent edit"), mediaPaths: {} });
    await h.controller.reload();
    expect(h.current().name).toBe("A agent edit");
    expect(h.controller.getState()).toMatchObject({ dirty: false, revision: 3 });
    h.controller.dispose();
  });

  it("refreshes an Agent commit in the open editor without reloading an unchanged draft", async () => {
    const h = harness();
    const loaded = vi.spyOn(h.editor, "loadProject");
    await h.controller.activate(a);
    await h.controller.refresh(a);
    expect(loaded).toHaveBeenCalledTimes(1);

    h.records.set("a", { formatVersion: 2 as const, revision: 2, project: project("Agent edit"), mediaPaths: {} });
    await h.controller.refresh(a);
    expect(h.current().name).toBe("Agent edit");
    expect(h.controller.getState()).toMatchObject({ revision: 2, dirty: false });
    h.controller.dispose();
  });

  it("reflects successive Agent edits while keeping the already-loaded source", async () => {
    const h = harness();
    await h.controller.activate(a);
    await h.pick("video/source.mp4");
    await h.controller.save();
    const saved = h.records.get("a")!;

    h.invoke.mockClear();
    for (const [revision, duration] of [[3, 2], [4, 1]]) {
      h.records.set("a", {
        ...saved, revision,
        project: { ...saved.project!, timeline: { ...saved.project!.timeline, duration } },
      });
      await h.controller.refreshCommitted(a, { sessionId: "a", revision });
      expect(h.controller.getState()).toMatchObject({ revision, dirty: false });
      expect(h.current().timeline.duration).toBe(duration);
      expect(h.current().mediaLibrary.items[0]).toMatchObject({ blob: null, openReelMediaUrl: "openreel-media://asset/a-1025" });
    }
    expect(h.invoke.mock.calls.some(([channel]) => channel === "openreel.media.read")).toBe(false);
    h.controller.dispose();
  });

  it("refreshes a new commit and ignores duplicates, older revisions and other sessions", async () => {
    const h = harness();
    const loaded = vi.spyOn(h.editor, "loadProject");
    await h.controller.activate(a);
    h.records.set("a", { formatVersion: 2 as const, revision: 3, project: project("Expert edit", 30), mediaPaths: {} });
    h.invoke.mockClear();

    await Promise.all([
      h.controller.refreshCommitted(a, { sessionId: "b", revision: 5 }),
      h.controller.refreshCommitted(a, { sessionId: "a", revision: "3" }),
      h.controller.refreshCommitted(a, { sessionId: "a", revision: 3 }),
      h.controller.refreshCommitted(a, { sessionId: "a", revision: 3 }),
      h.controller.refreshCommitted(a, { sessionId: "a", revision: 2 }),
    ]);

    expect(h.invoke.mock.calls).toEqual([["openreel.draft.load", { ...a, newerThan: 1 }]]);
    expect(loaded).toHaveBeenCalledTimes(2);
    expect(h.current().timeline.duration).toBe(30);
    expect(h.controller.getState()).toMatchObject({ revision: 3, dirty: false });
    h.controller.dispose();
  });

  it("reads the source again when a refresh finds changed media at the same path", async () => {
    const h = harness();
    await h.controller.activate(a);
    await h.pick("video/source.mp4");
    await h.controller.save();
    const saved = h.records.get("a")!;

    h.invoke.mockClear();
    h.setMediaMtime(10.5);
    h.records.set("a", { ...saved, revision: 3 });
    await h.controller.refresh(a);

    expect(h.controller.getState()).toMatchObject({ revision: 3, dirty: false });
    expect(h.current().mediaLibrary.items[0]).toMatchObject({ blob: null, openReelMediaUrl: "openreel-media://asset/a-1050" });
    expect(h.invoke.mock.calls.map(([channel]) => channel)).not.toContain("openreel.media.read");
    h.controller.dispose();
  });

  it("announces a saved Agent revision without replacing the local edits", async () => {
    const h = harness();
    await h.controller.activate(a);
    h.change(project("Local edit"));
    h.records.set("a", { formatVersion: 2 as const, revision: 2, project: project("Agent edit"), mediaPaths: {} });
    await h.controller.refreshCommitted(a, { sessionId: "a", revision: 2 });

    expect(h.current().name).toBe("Local edit");
    expect(h.controller.getState()).toMatchObject({ revision: 1, dirty: true, newerRevision: 2 });
    h.invoke.mockClear();
    await h.controller.refreshCommitted(a, { sessionId: "a", revision: 2 });
    expect(h.invoke).not.toHaveBeenCalled();
    expect(h.current().name).toBe("Local edit");
    await h.controller.reload(true);
    expect(h.current().name).toBe("Agent edit");
    expect(h.controller.getState()).toMatchObject({ revision: 2, dirty: false, newerRevision: null });
    h.controller.dispose();
  });

  it("applies a pending Agent revision after the user undoes the local edit", async () => {
    const h = harness();
    await h.controller.activate(a);
    const original = h.current();
    h.change(project("Local edit"));
    h.records.set("a", { formatVersion: 2 as const, revision: 2, project: project("Agent edit"), mediaPaths: {} });
    await h.controller.refresh(a);
    const updated = deferred<void>();
    const unsubscribe = h.controller.subscribe(() => {
      if (h.controller.getState().revision === 2) updated.resolve(undefined);
    });

    h.change(original);
    await updated.promise;

    expect(h.current().name).toBe("Agent edit");
    expect(h.controller.getState()).toMatchObject({ revision: 2, dirty: false, newerRevision: null });
    unsubscribe();
    h.controller.dispose();
  });

  it("preserves a manual edit made during automatic draft restoration", async () => {
    const h = harness();
    await h.controller.activate(a);
    const ready = deferred<Project>();
    const restoring = deferred<void>();
    vi.spyOn(h.editor, "restoreMedia").mockImplementationOnce(() => {
      restoring.resolve(undefined);
      return ready.promise;
    });
    const updated = project("Agent edit");
    h.records.set("a", { formatVersion: 2 as const, revision: 2, project: updated, mediaPaths: {} });
    const refresh = h.controller.refresh(a);
    await restoring.promise;
    h.change(project("Manual edit"));
    ready.resolve(updated);
    await refresh;

    expect(h.current().name).toBe("Manual edit");
    expect(h.controller.getState()).toMatchObject({ revision: 1, dirty: true, newerRevision: 2 });
    h.controller.dispose();
  });

  it("drops a stale commit refresh after switching sessions and loads it after reopening", async () => {
    const h = harness();
    await h.controller.activate(a);
    const pending = deferred<unknown>();
    h.invoke.mockImplementationOnce(() => pending.promise);
    const refresh = h.controller.refreshCommitted(a, { sessionId: "a", revision: 3 });
    await Promise.resolve();
    const switching = h.controller.activate(b);
    const committed = { formatVersion: 2 as const, revision: 3, project: project("Expert edit in A"), mediaPaths: {} };
    h.records.set("a", committed);
    pending.resolve(committed);
    await Promise.all([refresh, switching]);
    await h.controller.refreshCommitted(b, { sessionId: "a", revision: 3 });

    expect(h.controller.getState()).toMatchObject({ context: b, revision: 4, newerRevision: null });
    expect(h.current().name).toBe("B");
    await h.controller.activate(a);
    expect(h.controller.getState()).toMatchObject({ context: a, revision: 3, newerRevision: null });
    expect(h.current().name).toBe("Expert edit in A");
    h.controller.dispose();
  });

  it("preserves local edits on a save conflict and requires explicit discard to reload", async () => {
    const h = harness();
    await h.controller.activate(a);
    h.change({ ...h.current(), name: "Local" });
    h.records.set("a", { formatVersion: 2 as const, revision: 2, project: project("Remote"), mediaPaths: {} });
    await h.controller.save();
    expect(h.controller.getState()).toMatchObject({ dirty: true, error: "Revision conflict", revision: 1 });
    await h.controller.reload();
    expect(h.current().name).toBe("Local");
    await h.controller.reload(true);
    expect(h.current().name).toBe("Remote");
    h.controller.dispose();
  });

  it("rejects a late session load without overwriting the newly selected session", async () => {
    const h = harness();
    const pending = deferred<unknown>();
    h.invoke.mockImplementationOnce(() => pending.promise);
    const old = h.controller.activate(a);
    await Promise.resolve();
    const next = h.controller.activate(b);
    pending.resolve(h.records.get("a"));
    await Promise.all([old, next]);
    expect(h.current().name).toBe("B");
    expect(h.controller.getState().context).toEqual(b);
    h.controller.dispose();
  });

  it("does not clear edits made while a save is in flight", async () => {
    const h = harness();
    await h.controller.activate(a);
    h.change({ ...h.current(), name: "Saved edit" });
    const pending = deferred<unknown>();
    h.invoke.mockImplementationOnce(() => pending.promise);
    const saving = h.controller.save();
    await Promise.resolve();
    h.change({ ...h.current(), name: "Later edit" });
    pending.resolve({ formatVersion: 2 as const, revision: 2, project: project("Saved edit"), mediaPaths: {} });
    await saving;
    expect(h.controller.getState()).toMatchObject({ dirty: true, revision: 2 });
    expect(h.current().name).toBe("Later edit");
    h.controller.dispose();
  });

  it.each(["save", "import"])("does not redirect a queued A %s action into session B", async (operation) => {
    const h = harness();
    await h.controller.activate(a);
    const switching = h.controller.activate(b);
    const action = operation === "save" ? h.controller.save() : h.pick("source.mp4");
    await Promise.all([switching, action]);
    expect(h.current().name).toBe("B");
    expect(h.records.get("b")?.revision).toBe(4);
    expect(h.current().mediaLibrary.items).toEqual([]);
    expect(h.invoke.mock.calls.filter(([channel]) => channel === "openreel.draft.save" || channel === "openreel.media.stat")).toEqual([]);
    expect(h.controller.getState().error).toBe("The selected 麦浪 studio conversation changed");
    h.controller.dispose();
  });

  it("prunes deleted media paths before saving and keeps them pruned on later saves", async () => {
    const h = harness();
    await h.controller.activate(a);
    await h.pick("source.mp4");
    await h.controller.save();
    expect(h.records.get("a")?.mediaPaths).toEqual({ media: "source.mp4" });
    h.change({ ...h.current(), mediaLibrary: { items: [] } });
    await h.controller.save();
    expect(h.records.get("a")?.mediaPaths).toEqual({});
    await h.controller.save();
    expect(h.records.get("a")?.mediaPaths).toEqual({});
    expect(h.controller.getState()).toMatchObject({ dirty: false, revision: 4, error: null });
    h.controller.dispose();
  });

  it("keeps the live project and preview state when an automatic refresh sees the same revision", async () => {
    const h = harness();
    const loaded = vi.spyOn(h.editor, "loadProject");
    const restored = vi.spyOn(h.editor, "restoreMedia");
    await h.controller.activate(a);
    const live = h.current();
    const notifications = vi.fn();
    h.controller.subscribe(notifications);
    await h.controller.activate(a);
    expect(h.current()).toBe(live);
    expect(notifications).not.toHaveBeenCalled();
    expect(loaded).toHaveBeenCalledTimes(1);
    expect(restored).toHaveBeenCalledTimes(1);
    await h.controller.reload();
    expect(loaded).toHaveBeenCalledTimes(2);
    h.records.set("a", { formatVersion: 2 as const, revision: 2, project: project("Updated"), mediaPaths: {} });
    await h.controller.activate(a);
    expect(h.current().name).toBe("Updated");
    expect(h.controller.getState().revision).toBe(2);
    h.controller.dispose();
  });

  it("opens a multi-gigabyte scoped source without reading file bytes", async () => {
    const h = harness();
    h.invoke.mockResolvedValueOnce({ url: "openreel-media://asset/large", size: 4 * 1024 ** 3, mtimeMs: 10 });
    await expect(openProjectVideo(h.bridge, a, "source.mp4", () => true)).resolves.toMatchObject({ size: 4 * 1024 ** 3 });
    expect(h.invoke.mock.calls).toEqual([["openreel.media.source", { ...a, path: "source.mp4" }]]);

    h.invoke.mockResolvedValueOnce({ url: "file:///tmp/source.mp4", size: 3, mtimeMs: 10 });
    await expect(openProjectVideo(h.bridge, a, "source.mp4", () => true)).rejects.toThrow("Invalid OpenReel video source");
  });

  it("refuses incomplete ranged media and sources outside the project", async () => {
    const h = harness();
    await expect(readProjectMedia(h.bridge, a, "../other.mp4", () => true)).rejects.toThrow("project-relative");
    h.invoke.mockImplementation(async (channel) => channel === "openreel.media.stat"
      ? { size: 4, mtimeMs: 10 } : { bytes: [1], totalSize: 4 });
    await expect(readProjectMedia(h.bridge, a, "audio.wav", () => true)).rejects.toThrow("incomplete");
    h.controller.dispose();
  });

  it("does not serialize browser resources or derived waveform and thumbnail data", async () => {
    const h = harness();
    await h.controller.activate(a);
    await h.pick("source.mp4");
    const original = h.current().mediaLibrary.items[0];
    const value: Project = { ...h.current(), mediaLibrary: { items: [{ ...original,
      openReelMediaUrl: "openreel-media://asset/grant",
      waveformData: new Float32Array([0.25, 0.5]),
      thumbnailUrl: "data:image/png;base64,derived-preview",
      filmstripThumbnails: [{ timestamp: 0, url: "data:image/png;base64,derived-filmstrip" }],
    }] } };
    const plain = serializeDraft(value);
    expect(plain.mediaLibrary.items[0]).toMatchObject({ blob: null, fileHandle: null, waveformData: null, thumbnailUrl: null });
    expect(plain.mediaLibrary.items[0].filmstripThumbnails).toBeUndefined();
    expect(plain.mediaLibrary.items[0].openReelMediaUrl).toBeUndefined();
    expect(value.mediaLibrary.items[0].thumbnailUrl).toBe("data:image/png;base64,derived-preview");
    expect(value.mediaLibrary.items[0].waveformData).toBeInstanceOf(Float32Array);
    expect(value.mediaLibrary.items[0].blob).toBeInstanceOf(File);
    h.controller.dispose();
  });
});
