import "../test/install-local-storage-mock";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ColorGradingEngine, createClip, createTrack, NestedSequenceEngine, type Project } from "@openreel/core";
import { disposeEffectsBridge, getEffectsBridgeAsync } from "../bridges/effects-bridge";
import { useEngineStore } from "../stores/engine-store";
import { getMediaBridge } from "../bridges/media-bridge";
import { useProjectStore } from "../stores/project-store";
import { createEmptyProject } from "../stores/project/project-helpers";
import { createSession } from "./session";
import { createAgentEditor } from "./agent-editor";
import { openStorage } from "./storage";
import { assertDraftMedia } from "./draft-media";
import type { Args } from "./operation-schema";
import { requireOperations } from "../test/agent-coverage";

const completed = requireOperations(["media.replace","captions.importFile","color.loadLUT","color.removeLUT","color.lutIntensity"]);

vi.mock("./storage", () => ({ openStorage: vi.fn() }));

const store = useProjectStore.getState;
const srt = "1\n00:00:01,000 --> 00:00:02,000\nPrivate 字幕\n";
const vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nOne two three four five six\n";
const replacement = { mediaId: "original", inputId: "video" };
let editor: Awaited<ReturnType<typeof createSession>>;
let agent: ReturnType<typeof createAgentEditor>;
let request: AbortController;

function draft(missing = false) {
  const project = createEmptyProject("Files");
  for (const id of ["original", "second"]) {
    const row = createTrack("video");
    row.clips.push({ ...createClip(id, row.id, 4, 3), id: "clip-" + id });
    project.timeline.tracks.push(row);
    project.mediaLibrary.items.push({
      id, name: id + ".mp4", type: "video", isPlaceholder: missing,
      blob: missing ? null : new File(["old"], id + ".mp4", { type: "video/mp4" }),
      metadata: { duration: 5, width: 640, height: 360, channels: 1, sampleRate: 48000,
        frameRate: 30, codec: "h264", fileSize: 3, hasVideo: true },
      fileHandle: null, thumbnailUrl: null, waveformData: null,
    });
  }
  return project;
}

async function open(project: Project = draft()) {
  const commit = vi.fn(async (next: Project, revision: number, current: () => boolean) => {
    if (!current()) throw new Error("Stale commit");
    assertDraftMedia(next);
    return revision + 1;
  });
  vi.mocked(openStorage).mockResolvedValue({
    load: async () => ({ version: 2, revision: 2, project }), loadRecovery: vi.fn(), loadCaptionTasks: async () => [],
    close: vi.fn(), saveCaptionTask: vi.fn(), commit, backup: vi.fn(), discard: vi.fn(),
  } as unknown as Awaited<ReturnType<typeof openStorage>>);
  editor = await createSession({ workspaceId: "project", sessionId: "owner", locale: "en" });
  const connection = new AbortController();
  const files: Record<string, [string, string, string]> = {
    video: ["take.mp4", "video/mp4", "new video"], second: ["two.mp4", "video/mp4", "next video"],
    short: ["short.mp4", "video/mp4", "short video"], bad: ["bad.srt", "application/x-subrip", "invalid titles"],
    srt: ["titles.SRT", "application/x-subrip", srt], vtt: ["titles.vtt", "text/vtt", vtt],
    lut: ["film.cube","application/x-cube","LUT_3D_SIZE 2\n"+"1 0 0\n".repeat(8)],
    otherLut: ["film.3dl","application/x-3dl","0 1 0\n".repeat(8)],
  };
  const readInput = vi.fn(async (id: string, offset: number) => {
    if (!Object.hasOwn(files, id)) throw new Error("Unknown attachment");
    const [name, type, text] = files[id];
    const bytes = new TextEncoder().encode(text);
    const part = bytes.slice(offset, offset + 7);
    return { name, type, size: bytes.length, base64: btoa(String.fromCharCode(...part)), done: offset + part.length === bytes.length };
  });
  editor.setCaptionBridge({ readInput, signal: connection.signal, configure: vi.fn(), settings: vi.fn(), transcribe: vi.fn() });
  agent = createAgentEditor(editor);
  return { commit, readInput, connection };
}

const operate = (operation: string, params: Args = {}) => agent.execute({
  action: "operate", operation, params, expectedRevision: editor.getState().revision,
}, { signal: request.signal, deadline: Date.now() + 10_000, isActive: async () => true }).then(result => { completed(operation); return result; });

beforeEach(() => {
  request = new AbortController();
  vi.spyOn(window, "confirm").mockReturnValue(true);
  vi.spyOn(useEngineStore.getState(), "initialize").mockResolvedValue(undefined);
  vi.spyOn(getMediaBridge(), "isInitialized").mockReturnValue(true);
  vi.spyOn(getMediaBridge(), "generateThumbnailsForMedia").mockResolvedValue([{ timestamp: 0, dataUrl: "preview" }]);
  vi.spyOn(getMediaBridge(), "importFile").mockImplementation(async file => ({
    success: true, hasWaveform: false,
    media: { id: file.name, name: file.name, type: "video", blob: file, thumbnails: [], waveformData: null,
      metadata: { duration: file.name === "short.mp4" ? 1 : 5, width: 640, height: 360, frameRate: 30,
        codec: "h264", sampleRate: 48000, channels: 1, fileSize: file.size, mimeType: file.type, rotation: 0,
        canDecode: true, hasVideo: true, hasAudio: true } },
  }));
  if (!AbortSignal.any) vi.stubGlobal("AbortSignal", class extends AbortSignal {
    static any(signals: AbortSignal[]) {
      const combined = new AbortController();
      for (const signal of signals) {
        if (signal.aborted) combined.abort();
        else signal.addEventListener("abort", () => combined.abort(), { once: true });
      }
      return combined.signal;
    }
  });
});
afterEach(() => {
  agent?.dispose();
  editor?.dispose();
  disposeEffectsBridge();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("loads authorized LUTs through the inspector parsers and can undo intensity and removal",async () => {
  vi.spyOn(ColorGradingEngine.prototype,"initialize").mockImplementation(()=>{});
  await getEffectsBridgeAsync();
  await open();
  const clipId = "clip-original";
  const lut = () => store().getClip(clipId)?.colorGrading?.lut;
  await operate("color.loadLUT",{clipId,inputId:"lut"});
  expect(lut()?.data.slice(0,3)).toEqual([255,0,0]);
  await operate("color.lutIntensity",{clipId,intensity:0.33});
  expect(lut()?.intensity).toBe(0.33);
  await operate("color.removeLUT",{clipId});
  expect(lut()).toBeUndefined();
  await operate("undo");
  expect(lut()?.intensity).toBe(0.33);
  await operate("undo");
  expect(lut()?.intensity).toBe(1);
  await operate("color.loadLUT",{clipId,inputId:"otherLut"});
  expect(lut()?.data.slice(0,3)).toEqual([0,255,0]);
});

it("requires owner confirmation and replaces the media in place with one undoable edit", async () => {
  const { readInput, commit } = await open();
  vi.mocked(window.confirm).mockReturnValueOnce(false);
  await expect(operate("media.replace", replacement)).rejects.toThrow(/cancelled/);
  expect(readInput).not.toHaveBeenCalled();
  const before = store().getMediaItem("original")!.blob;
  await expect(operate("media.replace", replacement)).resolves.toMatchObject({ id: "original", revision: 3 });
  const item = store().getMediaItem("original")!;
  expect(item).toMatchObject({ name: "take.mp4", isPlaceholder: false, blob: { size: 9 } });
  expect(store().getClip("clip-original")!.mediaId).toBe("original");
  expect(item.sourceRevision).toBeTruthy();
  await operate("undo");
  expect(store().getMediaItem("original")!.blob).toBe(before);
  await operate("redo");
  expect(store().getMediaItem("original")!.blob).toBe(item.blob);
  expect(commit).toHaveBeenCalledTimes(3);
});

it("repairs all missing assets together and rolls back if a replacement is too short", async () => {
  const { commit, readInput } = await open(draft(true));
  await expect(operate("media.replace", replacement)).rejects.toThrow(/missing/);
  expect(readInput).not.toHaveBeenCalled();
  const fix = (inputId: string) => operate("media.replace", {
    ...replacement, additional: [{ mediaId: "second", inputId }],
  });
  await expect(fix("short")).rejects.toThrow(/length/);
  expect(store().getMediaItem("original")!.isPlaceholder).toBe(true);
  expect(store().canUndo()).toBe(false);
  expect(commit).not.toHaveBeenCalled();
  await expect(fix("second")).resolves.toMatchObject({ revision: 3 });
  expect(store().project.mediaLibrary.items.map(item => item.name)).toEqual(["take.mp4", "two.mp4"]);
  expect(commit).toHaveBeenCalledOnce();
});

it.each([false, true])("does not replace a source on a locked track (nested=%s)", async nested => {
  const project = draft();
  const [track] = project.timeline.tracks;
  const compound = new NestedSequenceEngine().createCompoundClip(track.clips, [track]);
  if (nested) track.clips.splice(0, 1, createClip("compound:" + compound.id, track.id));
  project.timeline.tracks[0] = { ...track, locked: true };
  const { readInput, commit } = await open(nested ? { ...project, compoundClips: [compound] } : project);
  await expect(operate("media.replace", replacement)).rejects.toThrow(/lock/i);
  expect(readInput).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
});

it("imports Unicode project SRT and linked WebVTT through the same native caption history", async () => {
  const { commit } = await open();
  const result = await operate("captions.importFile", { inputId: "srt" });
  expect(result).toMatchObject({ status: "saved", revision: 3 });
  expect(JSON.stringify(result)).not.toContain("Private");
  expect(store().getAllTextClips()).toMatchObject([{ text: "Private 字幕", startTime: 1, duration: 1 }]);
  await operate("captions.importFile", { inputId: "vtt", clipId: "clip-original" });
  const titles = store().getAllTextClips();
  expect(titles).toHaveLength(3);
  expect(titles[1]).toMatchObject({ startTime: 5, metadata: { captionSourceClipId: "clip-original", captionMaxWordsPerLine: 5 } });
  expect(titles[0].trackId).not.toBe(titles[1].trackId);
  await operate("undo");
  expect(store().getAllTextClips()).toEqual([titles[0]]);
  await operate("redo");
  expect(store().getAllTextClips()).toEqual(titles);
  expect(commit).toHaveBeenCalledTimes(4);
});

it("rejects wrong types, invalid captions, forbidden fields and a lost connection without changing history", async () => {
  const { readInput, commit, connection } = await open();
  await expect(operate("captions.importFile", { inputId: "video", path: "private" })).rejects.toThrow();
  expect(readInput).not.toHaveBeenCalled();
  await expect(operate("captions.importFile", { inputId: "bad" })).rejects.toThrow(/timing/);
  await expect(operate("captions.importFile", { inputId: "video" })).rejects.toThrow(/WebVTT/);
  await expect(operate("media.replace", { ...replacement, inputId: "srt" })).rejects.toThrow(/type/);
  readInput.mockImplementationOnce(async () => {
    connection.abort();
    return { name: "titles.srt", type: "application/x-subrip", size: 1, base64: "YQ==", done: true };
  });
  await expect(operate("captions.importFile", { inputId: "srt" })).rejects.toThrow(/current/);
  expect(commit).not.toHaveBeenCalled();
  expect(store().canUndo()).toBe(false);
  expect(store().getAllTextClips()).toHaveLength(0);
});

it("accepts already-aligned timeline codes and requires a clip for relative codes", async () => {
  const { readInput } = await open();
  await expect(operate("captions.importFile", { inputId: "vtt", timeBase: "clip" })).rejects.toThrow(/clip/);
  expect(readInput).not.toHaveBeenCalled();
  await operate("captions.importFile", { inputId: "vtt", clipId: "clip-original", timeBase: "timeline", maxWordsPerLine: 8 });
  expect(store().getAllTextClips()).toMatchObject([
    { startTime: 1, duration: 2, metadata: { captionSourceClipId: "clip-original" } },
  ]);
});

it("leaves a concurrent manual edit in place when a pending attachment finishes", async () => {
  const { readInput, commit } = await open();
  readInput.mockImplementationOnce(async () => {
    await store().renameProject("Manual changes");
    return { name: "titles.srt", type: "application/x-subrip", size: 1, base64: "YQ==", done: true };
  });
  await expect(operate("captions.importFile", { inputId: "srt" })).rejects.toThrow(/changed/);
  expect(store().project.name).toBe("Manual changes");
  expect(store().getAllTextClips()).toHaveLength(0);
  expect(commit).not.toHaveBeenCalled();
});
