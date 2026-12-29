import "../test/install-local-storage-mock";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createClip, createTrack, type Project, type VideoExportSettings } from "@openreel/core";
import { useEngineStore } from "../stores/engine-store";
import { useProjectStore } from "../stores/project-store";
import { createEmptyProject } from "../stores/project/project-helpers";
import { useUIStore } from "../stores/ui-store";
import { registerExporter } from "../services/export-runner";
import { quickExportPlans } from "../services/quick-export";
import { createSession } from "./session";
import { openStorage } from "./storage";
import { createAgentEditor } from "./agent-editor";
import * as audio from "./caption-audio";
import { createAgentJobs } from "./agent-jobs";
import { captionControls, sourceKey, type CaptionTask, type CaptionBridge } from "./caption-batches";
import { CloudCaptions } from "./CloudCaptions";

vi.mock("./storage", () => ({ openStorage: vi.fn() }));

const call = () => ({ deadline: Date.now() + 10_000, signal: new AbortController().signal, isActive: async () => true });
const command = { action: "caption_start", expectedRevision: 3, clipId: "clip", language: "zh" };
const preview = { version: "v1", srt: "private text", cues: [{ text: "private text", startTime: 0.2, endTime: 1 }] };
const scope = { workspaceId: "work", sessionId: "chat", locale: "en" };
const settings = { endpoint: "https://private.example", version: "v1" };
let session: Awaited<ReturnType<typeof createSession>>;
let manager: ReturnType<typeof createAgentJobs>;
const store = useProjectStore.getState;
const send = (request: unknown) => manager.execute(request, call());
const status = () => send({ action: "job" });

function project(duration: number) {
  const p = createEmptyProject("Message", { width: 2160, height: 3840, frameRate: 60 });
  const track = createTrack("video");
  track.clips.push({ ...createClip("source", track.id, 2, duration), id: "clip" });
  p.timeline.tracks.push(track);
  p.mediaLibrary.items.push({
    id: "source", name: "input.mp4", type: "video", blob: new File(["x"], "input.mp4"),
    metadata: { duration, width: 2160, height: 3840, channels: 1, sampleRate: 16000, frameRate: 60, codec: "avc", fileSize: 1 },
    fileHandle: null, thumbnailUrl: null, waveformData: null,
  });
  return { ...p, timeline: { ...p.timeline, duration: duration + 2 } };
}
async function open(p: Project = project(10), saved?: CaptionTask) {
  const commit = vi.fn(async (_project, revision, active) => {
    if (!active()) throw new Error("Stale commit");
    return revision + 1;
  });
  const saveCaptionTask = vi.fn();
  vi.mocked(openStorage).mockResolvedValue({
    load: async () => ({ version: 2, revision: 3, project: p }),
    loadRecovery: vi.fn(), loadCaptionTasks: async () => saved ? [saved] : [],
    close: vi.fn(), saveCaptionTask, commit, backup: vi.fn(), discard: vi.fn(),
  } as unknown as Awaited<ReturnType<typeof openStorage>>);
  session = await createSession(scope);
  const connection = new AbortController();
  const bridge: CaptionBridge = {
    signal: connection.signal, transcribe: vi.fn(), configure: vi.fn(), settings: async () => settings,
  };
  manager = createAgentJobs(session);
  session.setCaptionBridge(bridge);
  return { bridge, connection, commit, saveCaptionTask };
}

beforeEach(() => {
  vi.spyOn(useEngineStore.getState(), "initialize").mockResolvedValue(undefined);
  useUIStore.getState().setExportState({ isExporting: false, progress: 0, phase: "" });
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
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.show = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => {
  manager?.dispose();
  session?.dispose();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("detaches only after a live request and leaves upload and saving with the owner", async () => {
  const { bridge, commit } = await open();
  await expect(manager.execute(command, { ...call(), deadline: 0 })).rejects.toThrow(/active/);
  await expect(manager.execute(command, { ...call(), isActive: async () => false })).rejects.toThrow(/active/);
  await expect(send({ ...command, expectedRevision: 2 })).rejects.toThrow(/current/);
  await expect(send({ ...command, approved: true })).rejects.toThrow();
  await expect(send({ ...command, clipId: "not-on-the-timeline" })).rejects.toThrow(/clip/i);
  await expect(status()).resolves.toMatchObject({ status: "idle" });
  expect(session.getState().captionReview).toBeUndefined();

  const rpc = new AbortController();
  const start = await manager.execute(command, { ...call(), signal: rpc.signal });
  rpc.abort();
  expect(start).toMatchObject({ revision: 3, status: "loading", clipId: "clip", kind: "caption" });
  expect(session.getState().busy).toBe(false);
  const review = session.getState().captionReview!;
  expect(review.signal.aborted).toBe(false);
  render(<CloudCaptions dirty={false} review={review} />);
  const button = await screen.findByRole("button", { name: "Generate cloud captions" });
  fireEvent.click(button); // a synthetic event must never authorize upload
  await send({ action: "job", operation: "resume" });
  await expect(status()).resolves.toMatchObject({ status: "awaiting_upload", jobId: review.jobId });
  await expect(send({ action: "job", operation: "download" })).rejects.toThrow(/preview/);
  await expect(send({ action: "job", operation: "listen", index: 0 })).rejects.toThrow();
  await act(async () => { await send({action:"job",operation:"settings"}); });
  expect(screen.getByRole("textbox",{name:"Caption service address"})).toBeVisible();
  const configuring = await status();
  expect(configuring).toMatchObject({status:"settings_required", configured:true,language:"zh"});
  expect(JSON.stringify(configuring)).not.toContain(settings.endpoint!);
  expect(bridge.configure).not.toHaveBeenCalled();
  expect(bridge.transcribe).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();

  // Another completed stage can be edited without invalidating this clip.
  await session.execute({ action: "insert", mediaId: "source", expectedRevision: 3 }, call());
  expect(await review.isCurrent()).toBe(true);
  review.finish(preview);
  await waitFor(async () => expect(await status()).toMatchObject({
    status: "completed", savedRevision: 5, revision: 5, captionCount: 1, completedBatches: 1,
  }));
  expect(store().getAllTextClips()).toMatchObject([{ text: "private text", startTime: 2.2 }]);
  expect(store().project.timeline.tracks.flatMap(track => track.clips)).toHaveLength(2);
  expect(JSON.stringify(await status())).not.toMatch(/private|endpoint|text/);
  expect(commit).toHaveBeenCalledTimes(2);
});

it("reports a safe failure code without disclosing a service error", async () => {
  const { bridge } = await open();
  bridge.settings = async () => { throw Object.assign(new Error("private text"), { code: settings.endpoint }); };
  await send(command);
  render(<CloudCaptions dirty={false} review={session.getState().captionReview!} />);
  await screen.findByRole("alert");
  const result = await status();
  expect(result).toMatchObject({ status: "retry", failure: "caption-unavailable" });
  expect(JSON.stringify(result)).not.toContain("private");
});

it("preserves unrelated edits and rejects a preview after the target was moved", async () => {
  const { commit } = await open();
  await send(command);
  const review = session.getState().captionReview!;
  await session.execute({ action: "move", expectedRevision: 3, clipId: "clip", startTime: 4 }, call());
  expect(await review.isCurrent()).toBe(false);
  review.finish(preview);
  await waitFor(async () => expect(await status()).toMatchObject({ status: "failed", revision: 4 }));
  expect(store().getAllTextClips()).toHaveLength(0);
  expect(store().getClip("clip")?.startTime).toBe(4);
  expect(commit).toHaveBeenCalledTimes(1);
});

it("cancels without a late commit, rejects a different session job and can reopen without sending", async () => {
  const { connection, bridge, commit } = await open();
  await send(command);
  const first = session.getState().captionReview!;
  await expect(send({ action: "job", jobId: "unknown" })).rejects.toThrow(/Unknown/);
  await send({ action: "job", operation: "cancel", jobId: first.jobId });
  first.finish(preview);
  await waitFor(async () => expect(await status()).toMatchObject({ status: "cancelled" }));
  await send({ action: "job", operation: "resume" });
  const next = session.getState().captionReview!;
  expect(next).not.toBe(first);
  expect(next.jobId).toBe(first.jobId);
  connection.abort();
  next.finish(preview);
  await waitFor(async () => expect(await status()).toMatchObject({ status: "cancelled" }));
  expect(bridge.transcribe).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
});

function taskFor(p: Project): CaptionTask {
  return {
    token: "checkpoint", jobId: "62429d0d-b16e-447f-bdc9-abb8d2b405db", language: "en",
    updatedAt: 10, endpoint: settings.endpoint, clipId: "clip",
    source: sourceKey(p.timeline.tracks[0].clips[0], p.mediaLibrary.items[0]),
    batches: [{ start: 0, end: 300 }, { start: 298, end: 320 }], completed: [preview.cues, []],
  };
}

it("reopens a complete checkpoint locally, can listen or download and cannot forge an approval", async () => {
  const p = project(320);
  const task = taskFor(p);
  const { bridge, commit } = await open(p, task);
  const review = session.getState().captionReview!;
  render(<CloudCaptions review={review} dirty={false} />);
  await screen.findByRole("button", { name: "Review captions" });
  await expect(status()).resolves.toMatchObject({ jobId: task.jobId, status: "preview_ready", completedBatches: 2 });
  await act(async () => { await send({ action: "job", operation: "resume" }); });
  await screen.findByText("private text");
  await expect(status()).resolves.toMatchObject({ status: "review", captionCount: 1 });
  expect(JSON.stringify(await status())).not.toContain("private");
  const listen = vi.spyOn(captionControls.get(review)!, "listen").mockImplementation(() => {});
  await send({ action: "job", operation: "listen", index: 1 });
  expect(listen).toHaveBeenCalledWith(1);
  const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:review"), revokeObjectURL: vi.fn() });
  await send({ action: "job", operation: "download" });
  expect(download).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Save editable captions" }));
  expect(bridge.transcribe).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
  review.finish(preview);
  await waitFor(async () => expect(await status()).toMatchObject({ status: "completed", revision: 4 }));
});

it("requires an active confirmation to discard a partial checkpoint", async () => {
  const p = project(320);
  const task = taskFor(p);
  task.completed.pop();
  const { bridge, saveCaptionTask } = await open(p, task);
  render(<CloudCaptions review={session.getState().captionReview!} dirty={false} />);
  await screen.findByRole("button", { name: "Resume transcription" });
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
  const clear = { action: "job", operation: "clear" };
  await expect(send(clear)).resolves.toMatchObject({ cleared: false, checkpoint: true });
  expect(confirm).toHaveBeenCalledOnce();
  expect(saveCaptionTask).not.toHaveBeenCalled();
  const rpc = new AbortController();
  confirm.mockImplementationOnce(() => { rpc.abort(); return true; });
  await expect(manager.execute(clear, { ...call(), signal: rpc.signal })).rejects.toThrow(/expired/);
  expect(saveCaptionTask).not.toHaveBeenCalled();
  await act(async () => { await expect(send(clear)).resolves.toMatchObject({ cleared: true }); });
  expect(saveCaptionTask).toHaveBeenCalledWith("clip", task.token, undefined, expect.any(Function));
  expect(bridge.transcribe).not.toHaveBeenCalled();
});

it("shows progress within a restored single batch without uploading or exposing the partial text", async () => {
  const p = project(60);
  const task = { ...taskFor(p), batches: [{ start: 0, end: 60 }], completed: [],
    partial: { nextStart: 20, cues: preview.cues } };
  const { bridge, commit } = await open(p, task);
  render(<CloudCaptions review={session.getState().captionReview!} dirty={false} />);
  await screen.findByRole("button", { name: "Resume transcription" });
  expect(screen.getByText("20.0 seconds processed in this batch")).toBeVisible();
  expect(screen.getByRole("progressbar")).toHaveProperty("value", 1 / 3);
  expect(screen.queryByText("private text")).toBeNull();
  await send({ action: "job", operation: "resume" });
  const job = await status();
  expect(job).toMatchObject({ status: "awaiting_upload", completedBatches: 0, totalBatches: 1 });
  expect(JSON.stringify(job)).not.toContain("private");
  expect(bridge.transcribe).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
});

it("can verify a restored review even when the first status request arrives after saving", async () => {
  const p = project(320);
  const checkpoint = taskFor(p);
  await open(p, checkpoint);
  session.getState().captionReview!.finish(preview);
  await waitFor(() => expect(session.getState().revision).toBe(4));
  await expect(send({ action: "job", jobId: checkpoint.jobId })).resolves.toMatchObject({
    status: "completed", revision: 4, savedRevision: 4, captionCount: 1, completedBatches: 2,
  });
});

it("plans every toolbar preset against actual portrait and browser limits", async () => {
  await open(project(135));
  const p = store().project;
  for (const [preset, expected] of Object.entries(quickExportPlans(p.settings, p.timeline.duration))) {
    expect(await send({ action: "export", operation: "plan", preset })).toMatchObject({
      status: "planned", settings: expected.settings, wasAdjusted: expected.wasAdjusted,
    });
  }
  const plan = (params: Record<string, unknown>) => send({ action: "export", operation: "plan", preset: "custom", params });
  await expect(plan({ matchSource: true })).resolves.toMatchObject({ settings: { width: 1080, height: 1920, frameRate: 30 } });
  await expect(plan({ presetId: "youtube-1080p" })).resolves.toMatchObject({ settings: { bitrate: 8000 } });
  await expect(plan({ compression: "balanced" })).resolves.toMatchObject({ settings: { codec: "h264" } });
  await expect(plan({ targetBytes: 25000000 })).resolves.toMatchObject({ settings: { encodeMode: "smallest" } });
  await expect(plan({ codec: "prores" })).resolves.toMatchObject({ wasAdjusted: true, limitReason: "prores_fallback" });
  await expect(plan({ format: "mov" })).resolves.toMatchObject({ wasAdjusted: true, limitReason: "no_alpha" });
  await expect(plan({ width: 720, height: 1280, audioSettings: { bitrate: 192 } })).resolves.toMatchObject({
    settings: { width: 720, height: 1280, audioSettings: { bitrate: 192 } },
  });
  for (const params of [{ path: "file" }, { filename: "hidden" }, { width: -1 }, { format: "x" },
    { audioSettings: { destination: "oops" } }, { upscaling: { enabled: "yes" } }, { frameRate: 0 }]) {
    await expect(plan(params)).rejects.toThrow();
  }
});

it("exports through the current toolbar, reports progress, and never implies file save verification", async () => {
  await open();
  let finish!: (value: "download_started") => void;
  const run = vi.fn((_settings: VideoExportSettings | "wav", signal: AbortSignal) =>
    new Promise<"download_started" | "cancelled">(resolve => {
      signal.addEventListener("abort", () => resolve("cancelled"));
      finish = resolve;
    }));
  const unbind = registerExporter(store().project, run);
  const start = { action: "export", operation: "start", preset: "wav", expectedRevision: 3 };
  const check = { action: "export", operation: "status" };
  await expect(send({ ...start, expectedRevision: 2 })).rejects.toThrow(/current/);
  await expect(send(start)).resolves.toMatchObject({ status: "running", sourceRevision: 3 });
  expect(run).toHaveBeenCalledWith("wav", expect.anything());
  await expect(send(start)).rejects.toThrow(/current/);
  useUIStore.getState().setExportState({ isExporting: true, progress: 57, phase: "encoding" });
  await expect(send(check)).resolves.toMatchObject({ progress: 57, phase: "encoding" });
  finish("download_started");
  await waitFor(async () => expect(await send(check)).toMatchObject({ status: "download_started", progress: 100 }));
  useUIStore.getState().setExportState({ isExporting: false, progress: 0, phase: "" });
  await send({ ...start, preset: "mp4" });
  await send({ action: "export", operation: "cancel" });
  await waitFor(async () => expect(await send(check)).toMatchObject({ status: "cancelled" }));
  unbind();
  await expect(send(start)).rejects.toThrow(/ready/);
});

it("keeps downscaled exports pending until owner confirmation and cancels on disconnect", async () => {
  const { connection } = await open(project(150));
  const run = vi.fn();
  const unbind = registerExporter(store().project, run);
  const start = { action: "export", operation: "start", preset: "4k", expectedRevision: 3 };
  await expect(send(start)).resolves.toMatchObject({ status: "awaiting_confirmation", wasAdjusted: true });
  const dialog = screen.getByRole("dialog");
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  expect(run).not.toHaveBeenCalled();
  connection.abort();
  expect(dialog.isConnected).toBe(false);
  expect(run).not.toHaveBeenCalled();
  unbind();
});

function waitForTranscription() {
  let resolve!: (value: typeof preview) => void;
  const promise = new Promise<typeof preview>(done => { resolve = done; });
  return { promise, resolve };
}
const automaticCall = () => ({ ...call(), captionIntent: "a".repeat(64) });
const multiple = { action: "caption_start", expectedRevision: 3, clipIds: ["clip", "second"], language: "zh" };
function pair() {
  const p = project(10);
  const track = p.timeline.tracks.find(row => row.clips.length)!;
  track.clips.push({ ...track.clips[0], id: "second", startTime: 12 });
  p.timeline.duration = 22;
  return p;
}
const mockAudio = () => vi.spyOn(audio, "extractCaptionAudio").mockResolvedValue(new Uint8Array([1, 2]));

it("automatically captions two clips with no review and a single reversible save", async () => {
  const { bridge, commit } = await open(pair());
  const extract = mockAudio();
  const pending = waitForTranscription();
  vi.mocked(bridge.transcribe).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(preview);
  const rpc = new AbortController();
  const started = await manager.execute(multiple, { ...automaticCall(), signal: rpc.signal });
  rpc.abort();
  expect(started).toMatchObject({ revision: 3, status: "running", clipIds: multiple.clipIds, totalClips: 2 });
  await waitFor(() => expect(bridge.transcribe).toHaveBeenCalledTimes(1));
  expect(session.getState().captionReview).toBeUndefined();
  expect(session.getState().captionProgress).toMatchObject({ totalClips: 2, completedClips: 0 });
  expect(commit).not.toHaveBeenCalled();
  expect(await manager.execute(multiple, automaticCall())).toEqual(started);
  pending.resolve(preview);
  await waitFor(async () => expect(await status()).toMatchObject({
    status: "completed", completedClips: 2, totalBatches: 2, completedBatches: 2, captionCount: 2, savedRevision: 4,
  }));
  expect(await manager.execute({ ...multiple, expectedRevision: 4 }, automaticCall())).toMatchObject({ status: "completed" });
  expect(JSON.stringify(await status())).not.toMatch(/private|example|aaaa/);
  expect(session.getState()).toMatchObject({ dirty: false, revision: 4 });
  expect(session.getState().captionProgress).toBeUndefined();
  expect(commit).toHaveBeenCalledTimes(1);
  expect(extract).toHaveBeenCalledTimes(2);
  expect(bridge.transcribe).toHaveBeenCalledTimes(2);
  for (const sent of vi.mocked(bridge.transcribe).mock.calls) expect(sent[4]).toBe(true);
  const captions = () => store().getFullProject().textClips ?? [];
  expect(captions().map(cue => [cue.metadata?.captionSourceClipId, cue.startTime])).toEqual([["clip", 2.2], ["second", 12.2]]);
  expect((await store().undo()).success).toBe(true);
  expect(captions()).toHaveLength(0);
  expect(store().getClip("second")).toBeDefined();
  expect((await store().redo()).success).toBe(true);
  expect(captions()).toHaveLength(2);
});

it("routes blocking direct caption commands through the same intranet path", async () => {
  const { bridge } = await open();
  mockAudio();
  vi.mocked(bridge.transcribe).mockResolvedValue(preview);
  const editor = createAgentEditor(session);
  try {
    expect(await editor.execute({ ...command, action: "auto_caption" }, automaticCall())).toEqual({
      action: "auto_caption", revision: 4, captionCount: 1,
    });
    expect(session.getState().captionReview).toBeUndefined();
    expect(vi.mocked(bridge.transcribe).mock.calls[0][4]).toBe(true);
  } finally { editor.dispose(); }
});

it("preflights the whole selection and requires direct owner intent for batch uploads", async () => {
  const { bridge, commit } = await open();
  await expect(send(multiple)).rejects.toThrow(/current message/);
  await manager.execute(multiple, automaticCall());
  await waitFor(async () => expect(await status()).toMatchObject({ status: "failed", failure: "caption-audio" }));
  bridge.settings = async () => ({ version: "v1", endpoint: null });
  await manager.execute(command, automaticCall());
  await waitFor(async () => expect(await status()).toMatchObject({ status: "settings_required" }));
  expect(bridge.transcribe).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
  expect(session.getState().captionReview).toBeUndefined();
});

it("preserves the timeline when a later service call fails, then retries only on request", async () => {
  const { bridge, commit } = await open(pair());
  mockAudio();
  vi.mocked(bridge.transcribe).mockResolvedValueOnce(preview).mockRejectedValueOnce(new Error("private error"));
  await manager.execute(multiple, automaticCall());
  await waitFor(async () => expect(await status()).toMatchObject({ status: "failed", failure: "caption-unavailable" }));
  expect(commit).not.toHaveBeenCalled();
  expect(store().getFullProject().textClips ?? []).toHaveLength(0);
  await expect(send({ action: "job", operation: "resume" })).rejects.toThrow(/current message/);
  vi.mocked(bridge.transcribe).mockResolvedValueOnce(preview).mockRejectedValueOnce({ code: "openreel/caption-empty" });
  await manager.execute({ action: "job", operation: "resume" }, automaticCall());
  await waitFor(async () => expect(await status()).toMatchObject({
    status: "completed", captionCount: 1, skippedClipIds: ["second"], completedClips: 2,
  }));
  expect(commit).toHaveBeenCalledTimes(1);
});

it.each(["cancel", "progress", "disconnect", "service", "edit"])("stops automatic captions on %s without saving", async why => {
  const { bridge, connection, commit } = await open();
  mockAudio();
  const pending = waitForTranscription();
  vi.mocked(bridge.transcribe).mockReturnValueOnce(pending.promise);
  await manager.execute(command, automaticCall());
  await waitFor(() => expect(bridge.transcribe).toHaveBeenCalledTimes(1));
  if (why === "cancel") await send({ action: "job", operation: "cancel" });
  if (why === "progress") session.getState().captionProgress!.cancel();
  if (why === "disconnect") connection.abort();
  if (why === "service") bridge.settings = async () => ({ ...settings, version: "v2" });
  if (why === "edit") useProjectStore.setState(({ project }) => ({ project: { ...project, name: "changed" } }));
  pending.resolve(preview);
  await waitFor(() => expect(session.getState().captionProgress).toBeUndefined());
  expect(await status()).toMatchObject({ status: ["service", "edit"].includes(why) ? "failed" : "cancelled" });
  expect(commit).not.toHaveBeenCalled();
  expect(store().getFullProject().textClips ?? []).toHaveLength(0);
});

it("restores automatic progress silently and resumes only the remaining 22 seconds on request", async () => {
  const p = project(320);
  const task = { ...taskFor(p), automatic: true, completed: [preview.cues] };
  const { bridge, commit, saveCaptionTask } = await open(p, task);
  expect(session.getState().captionReview).toBeUndefined();
  expect(await status()).toMatchObject({ status: "paused", jobId: task.jobId, completedBatches: 1 });
  expect(bridge.transcribe).not.toHaveBeenCalled();
  const extract = vi.spyOn(audio, "extractCaptionBatch").mockResolvedValue([{
    start: 0, audio: new Uint8Array([1, 2]), pauses: [], hasSignal: () => true,
  }]);
  vi.mocked(bridge.transcribe).mockResolvedValue(preview);
  await manager.execute({ action: "job", jobId: task.jobId, operation: "resume" }, automaticCall());
  await waitFor(async () => expect(await status()).toMatchObject({
    status: "completed", savedRevision: 4, captionCount: 2, completedBatches: 2,
  }));
  expect(extract).toHaveBeenCalledTimes(1);
  expect(extract.mock.calls[0][3]).toEqual({ start: 298, end: 320 });
  expect(bridge.transcribe).toHaveBeenCalledTimes(1);
  expect(saveCaptionTask.mock.calls[0][2]).toMatchObject({ automatic: true, jobId: task.jobId });
  expect(commit.mock.calls[0].at(4)).toEqual([saveCaptionTask.mock.calls[0][2]]);
  expect(session.getCaptionTasks()).toHaveLength(0);
});

it.each(["move", "trim"])("checks a 60s speech checkpoint after ripple %s and separates subtitle undo", async change => {
  const p = project(60);
  const task = { ...taskFor(p), automatic: true, batches: [{ start: 0, end: 60 }], completed: [],
    partial: { nextStart: 20, cues: preview.cues } };
  const track = p.timeline.tracks[0];
  track.clips.unshift({ ...createClip("source", track.id, 0, 2), id: "intro" });
  const { bridge, commit } = await open(p, task);
  const agent = createAgentEditor(session);
  const moving = change === "move";
  const edit = (operation: string, params = {}) => agent.execute({
    action: "operate", operation, params, expectedRevision: session.getState().revision,
  }, call());
  try {
    await edit("clip.rippleTrim", { clipId: moving ? "intro" : "clip", edge: "start", seconds: 1 });
    const clip = () => store().getClip("clip")!;
    expect(clip()).toMatchObject({ startTime: moving ? 1 : 2, inPoint: moving ? 0 : 1 });
    await edit("undo");
    expect(clip()).toMatchObject({ startTime: 2, inPoint: 0, duration: 60 });
    await edit("redo");
    expect(bridge.transcribe).not.toHaveBeenCalled();
    expect(commit).toHaveBeenCalledTimes(3);
    const parts = vi.spyOn(audio, "extractCaptionBatch").mockResolvedValue([0, 20, 40].map(start =>
      ({ start, audio: new Uint8Array([start]), pauses: [], hasSignal: () => true })));
    vi.mocked(bridge.transcribe).mockResolvedValue(preview);
    const request = moving ? { action: "job", jobId: task.jobId, operation: "resume" }
      : { ...command, expectedRevision: 6, language: task.language };
    await manager.execute(request, automaticCall());
    await waitFor(async () => expect(await status()).toMatchObject({ status: "completed", savedRevision: 7 }));
    expect(parts.mock.calls[0][0].inPoint).toBe(moving ? 0 : 1);
    expect(parts.mock.calls[0][3]).toEqual({ start: 0, end: moving ? 60 : 59 });
    expect(vi.mocked(bridge.transcribe).mock.calls.map(args => args[1][0])).toEqual(moving ? [20, 40] : [0, 20, 40]);
    expect(store().getAllTextClips().map(c => c.startTime)).toEqual(moving ? [1.2, 21.2, 41.2] : [2.2, 22.2, 42.2]);
    expect(commit).toHaveBeenCalledTimes(4);
    await edit("undo");
    expect(store().getAllTextClips()).toHaveLength(0);
    expect(clip()).toMatchObject({ startTime: moving ? 1 : 2, inPoint: moving ? 0 : 1 });
    await edit("undo");
    expect(clip()).toMatchObject({ startTime: 2, inPoint: 0, duration: 60 });
    expect(bridge.transcribe).toHaveBeenCalledTimes(moving ? 2 : 3);
  } finally {
    agent.dispose();
  }
});

it("resumes a partially recognized automatic batch without an extra approval, upload or revision", async () => {
  const p = project(60);
  const task = { ...taskFor(p), automatic: true, batches: [{ start: 0, end: 60 }], completed: [],
    partial: { nextStart: 20, cues: preview.cues } };
  const { bridge, commit } = await open(p, task);
  expect(bridge.transcribe).not.toHaveBeenCalled();
  expect(session.getState().captionReview).toBeUndefined();
  vi.spyOn(audio, "extractCaptionBatch").mockResolvedValue([0, 20, 40].map(start =>
    ({ start, audio: new Uint8Array([start]), pauses: [], hasSignal: () => true })));
  vi.mocked(bridge.transcribe).mockResolvedValue(preview);
  await manager.execute({ action: "job", jobId: task.jobId, operation: "resume" }, automaticCall());
  await waitFor(async () => expect(await status()).toMatchObject({
    status: "completed", savedRevision: 4, captionCount: 3, completedBatches: 1,
  }));
  expect(vi.mocked(bridge.transcribe).mock.calls.map(args => [args[1][0], args[4]])).toEqual([[20,true],[40,true]]);
  expect(store().getAllTextClips().map(c => c.startTime)).toEqual([2.2, 22.2, 42.2]);
  expect(commit).toHaveBeenCalledOnce();
  expect(session.getCaptionTasks()).toHaveLength(0);
  expect((await store().undo()).success).toBe(true);
  expect(store().getAllTextClips()).toHaveLength(0);
  expect(store().getClip("clip")).toBeDefined();
});

it("keeps earlier captions when a new automatic request returns no speech", async () => {
  const { bridge, commit } = await open();
  mockAudio();
  vi.mocked(bridge.transcribe).mockResolvedValueOnce(preview).mockRejectedValueOnce({ code: "openreel/caption-empty" });
  await manager.execute(command, automaticCall());
  await waitFor(async () => expect(await status()).toMatchObject({ status: "completed" }));
  const before = store().getAllTextClips();
  expect(before).toHaveLength(1);
  await manager.execute({ ...command, expectedRevision: 4 }, { ...automaticCall(), captionIntent: "b".repeat(64) });
  await waitFor(async () => expect(await status()).toMatchObject({ status: "failed", failure: "caption-empty" }));
  expect(commit).toHaveBeenCalledTimes(1);
  expect(store().getAllTextClips()).toEqual(before);
});
