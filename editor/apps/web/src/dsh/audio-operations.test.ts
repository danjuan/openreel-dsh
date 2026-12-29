import "../test/install-local-storage-mock";
import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createClip, createTrack, getPreviewAudioEffects } from "@openreel/core";
import { AudioDuckingSection } from "../components/editor/inspector/AudioDuckingSection";
import { useProjectStore } from "../stores/project-store";
import { createEmptyProject } from "../stores/project/project-helpers";
import { piEditorLocale, setPiEditorLocale } from "../pi/editor-copy-runtime";
import { checkParams, type Args } from "./operation-schema";
import { audioOperations } from "./audio-operations";
import { serializeDraft, withoutAudioPreview } from "./draft";
import { openStorage, type Snapshot } from "./storage";
import { runOperation } from "./session";
import { requireOperations } from "../test/agent-coverage";

const completed = requireOperations(audioOperations);

const store = useProjectStore.getState;
const duck = { clipId: "bed", sourceTrackId: "speech-row", preset: "podcast" };
const getBed = () => store().getClip("bed")!;
const start = vi.fn();
const samples = new Float32Array(48000);
const initialLocale = piEditorLocale();

function load(linked = false, locked = false) {
  const p = createEmptyProject("Audio");
  for (const id of ["bed", "speech"]) {
    const row = { ...createTrack("audio", id), id: id + "-row", locked: id === "bed" && locked };
    row.clips.push({ ...createClip(id, row.id, id === "bed" ? 0 : 0.25, id === "bed" ? 1 : 0.5),
      id, volume: id === "bed" ? 0.8 : 1,
      audioEffects: id === "bed" ? [
        { id: "eq", type: "eq", enabled: true, params: {} },
        { id: "clean", type: "noiseReduction", enabled: true, params: { amount: 0.5 }, metadata: { source: "preset" } },
      ] : [] });
    p.timeline.tracks.push(row);
    p.mediaLibrary.items.push({
      id, type: "audio", name: id + ".wav", fileHandle: null, thumbnailUrl: null, waveformData: null,
      blob: Object.assign(new Blob(["x"]), { arrayBuffer: async () => new ArrayBuffer(1) }),
      metadata: { duration: 1, channels: 1, sampleRate: 48000, width: 0, height: 0,
        codec: "pcm", fileSize: 1, frameRate: 0, hasAudio: true },
    });
  }
  if (linked) {
    const track = createTrack("video");
    track.clips.push({ ...createClip("bed", track.id, 0, 1), id: "picture", volume: 0 });
    p.timeline.tracks.push(track);
  }
  store().loadProject(p);
}

beforeEach(() => {
  setPiEditorLocale("en");
  // Only the browser contexts are stand-ins. Both paths run the same Web
  // Audio scheduling code, threshold detection and real history commands.
  samples.fill(0);
  samples.fill(0.5, 12000, 36000);
  const context = new OfflineAudioContext(2, 48000, 48000);
  const source = Object.assign(context.createBufferSource(), { playbackRate: { value: 1 }, start });
  const buffer = Object.assign(context.createBuffer(1, 48000, 48000), { getChannelData: () => samples });
  vi.spyOn(AudioContext.prototype, "close");
  vi.spyOn(OfflineAudioContext.prototype, "createBufferSource").mockReturnValue(source);
  vi.spyOn(OfflineAudioContext.prototype, "startRendering").mockResolvedValue(buffer);
  load();
});
afterEach(() => {
  cleanup();
  setPiEditorLocale(initialLocale);
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function run(name: keyof typeof audioOperations, params: Args) {
  const op = audioOperations[name];
  checkParams(op.params, params);
  const result = op.mode === "view" ? await op.run(params) : await runOperation(() => op.run(params));
  completed(name);
  return result;
}

it("produces the inspector's exact podcast ducking envelope, undo and redo", async () => {
  render(createElement(AudioDuckingSection, { clipId: "bed" }));
  fireEvent.click(screen.getByLabelText("Enable audio ducking"));
  fireEvent.click(screen.getByText("speech"));
  fireEvent.click(screen.getByText("Podcast"));
  fireEvent.click(screen.getByText("Apply Ducking"));
  await screen.findByText("Ducking Applied");
  const manual = getBed();
  expect(manual.automation?.volume?.map(point => point.value)).toEqual([0.8, 0.2, 0.2, 0.8]);
  cleanup();
  load();
  await run("audio.duck", duck);
  expect(start).toHaveBeenCalledWith(0.25, 0, 0.5);
  expect(AudioContext.prototype.close).toHaveBeenCalledTimes(2);
  expect(getBed().metadata?.audioDucking).toEqual(manual.metadata?.audioDucking);
  expect(getBed().automation).toEqual(manual.automation);
  await store().undo();
  expect(getBed().automation?.volume).toBeUndefined();
  await store().redo();
  expect(getBed().automation).toEqual(manual.automation);
});

it("routes a silent picture to its linked audible clip and validates custom timing", async () => {
  load(true);
  await run("audio.duck", { ...duck, clipId: "picture", threshold: -31, reduction: 0.5, attack: 0.2, release: 0.6, holdTime: 0.4 });
  expect(getBed().metadata?.audioDucking).toMatchObject({ threshold: -31, attack: 0.2, release: 0.6, holdTime: 0.4 });
  expect(getBed().automation?.volume?.map(point => point.value)).toEqual([0.8, 0.4, 0.4, 0.8]);
  expect(store().getClip("picture")?.automation).toBeUndefined();
  load(true, true);
  await expect(run("audio.duck", { ...duck, clipId: "picture" })).rejects.toThrow(/lock/i);
  expect(store().canUndo()).toBe(false);
});

it("never writes a ducking envelope for invalid settings, silence or a stale project", async () => {
  await expect(run("audio.duck", { ...duck, reduction: 2 })).rejects.toThrow();
  await expect(run("audio.duck", { ...duck, sourceTrackId: "bed-row" })).rejects.toThrow(/trigger/);
  samples.fill(0);
  await expect(run("audio.duck", duck)).rejects.toThrow(/threshold/);
  samples.fill(0.5);
  const pending = run("audio.duck", duck);
  load();
  await expect(pending).rejects.toThrow(/changed/);
  expect(store().canUndo()).toBe(false);
  expect(getBed().automation).toBeUndefined();
});

it("previews the original without affecting export, saved content, other effects or history", async () => {
  load(true);
  const original = store().getFullProject();
  expect(audioOperations["audio.preview"].mode).toBe("view");
  await expect(run("audio.preview", { clipId: "bed", mode: "original", effectId: "eq" })).rejects.toThrow();
  await run("audio.preview", { clipId: "picture", mode: "original" });
  const preview = store().getFullProject();
  expect(getPreviewAudioEffects(store().getAudioEffects("bed")).map(item => item.id)).toEqual(["eq"]);
  expect(serializeDraft(preview)).toBe(serializeDraft(original));
  expect(withoutAudioPreview(preview)).toEqual(original);
  expect(JSON.stringify(withoutAudioPreview(preview))).not.toContain("previewBypass");
  expect(store().getAudioEffects("bed")[1].metadata?.previewBypass).toBe(true);
  await run("audio.preview", { clipId: "bed", mode: "cleaned", effectId: "clean" });
  expect(getPreviewAudioEffects(store().getAudioEffects("bed")).map(item => item.id)).toEqual(["eq", "clean"]);
  expect(store().getFullProject()).toEqual(original);
  expect(store().canUndo()).toBe(false);
});

it("keeps the enabled audio chain in a saved draft while auditioning the unfiltered clip", async () => {
  await run("audio.preview", { clipId: "bed", mode: "original" });
  await store().renameProject("Manual change");
  // Record what the actual storage transaction hands to IndexedDB, including
  // the separate source records. Only the database itself is replaced here.
  const records = new Map<string, Snapshot>();
  vi.spyOn(indexedDB, "open").mockImplementation(() => {
    const db = {
      close: vi.fn(),
      transaction() {
        const tx = {
          oncomplete: () => {},
          objectStore: () => ({
            get() {
              const request = { onsuccess: () => {} };
              queueMicrotask(() => request.onsuccess());
              return request;
            },
            put(record: Snapshot, key: string[]) {
              records.set(key.join("/"), record);
              if (key.length === 2) queueMicrotask(() => tx.oncomplete());
            },
          }),
        };
        return tx;
      },
    };
    const open = { result: db, onsuccess: () => {} };
    queueMicrotask(() => open.onsuccess());
    return open as unknown as IDBOpenDBRequest;
  });
  const storage = await openStorage({ workspaceId: "workspace", sessionId: "draft" });
  try {
    await storage.commit(store().getFullProject(), 0, () => true);
    const saved = records.get("workspace/draft")!;
    expect(saved.project.name).toBe("Manual change");
    expect(saved.project.timeline.tracks[0].clips[0].audioEffects).toMatchObject([
      { id: "eq", enabled: true }, { id: "clean", enabled: true, metadata: { source: "preset" } },
    ]);
    expect(JSON.stringify(saved)).not.toContain("previewBypass");
    expect(store().getAudioEffects("bed")[1].metadata?.previewBypass).toBe(true);
  } finally {
    storage.close();
  }
});
