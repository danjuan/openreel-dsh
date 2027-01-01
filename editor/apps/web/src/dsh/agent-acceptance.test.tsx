import "../test/install-local-storage-mock";
import { setPiEditorLocale } from "../pi/editor-copy-runtime";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { createClip, createTrack, type Project } from "@openreel/core";
import { getMediaBridge } from "../bridges/media-bridge";
import { AssetsPanel } from "../components/editor/AssetsPanel";
import { ProjectCaptionControls } from "../components/editor/ProjectCaptionControls";
import { TrackHeader } from "../components/editor/timeline/TrackHeader";
import { useKeyboardShortcuts } from "../hooks/useKeyboardShortcuts";
import { useEngineStore } from "../stores/engine-store";
import { useProjectStore } from "../stores/project-store";
import { createEmptyProject } from "../stores/project/project-helpers";
import { useUIStore } from "../stores/ui-store";
import { useTimelineStore } from "../stores/timeline-store";
import { recordEvidence } from "../test/agent-coverage";
import { createAgentEditor } from "./agent-editor";
import { createSession } from "./session";
import { openStorage } from "./storage";
import { usePreviewOptions } from "./preview-options";

vi.mock("./storage", () => ({ openStorage: vi.fn() }));
vi.mock("./review", async original => ({ ...await original<typeof import("./review")>(),
  confirmRemoval: vi.fn(async () => true) }));

const store = useProjectStore.getState;
const timeline = useTimelineStore.getState;
const ui = useUIStore.getState;
const srt = "1\n00:00:00,200 --> 00:00:01,000\nLocal dialogue\n";
const call = () => ({ deadline: Date.now() + 30000, signal: new AbortController().signal, isActive: async () => true });
let editor: Awaited<ReturnType<typeof createSession>>;
let agent: ReturnType<typeof createAgentEditor>;
let disk: Project;

function fixture() {
  const project = createEmptyProject("Comparison");
  const track = { ...createTrack("video", "Main"), id: "main" };
  track.clips.push({ ...createClip("source", track.id, 0, 5), id: "a" },
    { ...createClip("source", track.id, 5, 5), id: "b" });
  project.timeline.tracks.push(track);
  project.mediaLibrary.items.push({
    id: "source", type: "video", name: "Source.mp4", blob: new File(["x"], "Source.mp4"),
    fileHandle: null, thumbnailUrl: null, waveformData: null,
    metadata: { duration: 10, width: 960, height: 540, channels: 2, sampleRate: 48000, frameRate: 30,
      codec: "h264", fileSize: 1, hasVideo: true, hasAudio: true },
  });
  return project;
}
async function open(project: Project = fixture(), locale = "en") {
  disk = project;
  vi.mocked(openStorage).mockResolvedValue({
    load: async () => ({ version: 2, revision: 3, project: disk }), loadCaptionTasks: async () => [],
    commit: async (next: Project, revision: number, live: () => boolean) => {
      if (!live()) throw new Error("Stale save");
      disk = next;
      return revision + 1;
    },
    backup: vi.fn(), discard: vi.fn(), loadRecovery: vi.fn(), close: vi.fn(),
  } as unknown as Awaited<ReturnType<typeof openStorage>>);
  editor = await createSession({ sessionId: "acceptance", workspaceId: "test", locale });
  editor.setCaptionBridge({
    signal: call().signal, configure: vi.fn(), transcribe: vi.fn(),
    settings: async () => ({ version: "test", endpoint: "https://invalid.example" }),
    readInput: async id => id === "titles" ?
      { name: "local.srt", type: "application/x-subrip", done: true, base64: btoa(srt) } :
      { name: "take.mp4", type: "video/mp4", done: true, base64: btoa("abcd") },
  });
  agent = createAgentEditor(editor);
}
beforeEach(() => {
  vi.spyOn(useEngineStore.getState(), "initialize").mockResolvedValue(undefined);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  useUIStore.setState(useUIStore.getInitialState(), true);
  useTimelineStore.setState(useTimelineStore.getInitialState(), true);
  usePreviewOptions.setState(usePreviewOptions.getInitialState(), true);
  if (!AbortSignal.any) vi.stubGlobal("AbortSignal", class extends AbortSignal {
    static any(signals: AbortSignal[]) {
      const ctrl = new AbortController();
      for (const signal of signals) {
        if (signal.aborted) ctrl.abort();
        else signal.addEventListener("abort", () => ctrl.abort(), { once: true });
      }
      return ctrl.signal;
    }
  });
});
afterEach(() => {
  cleanup();
  agent?.dispose();
  editor?.dispose();
  usePreviewOptions.setState(usePreviewOptions.getInitialState(), true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function dispatch(action: string, args = {}) {
  const readOnly = ["read", "inspect", "job", "export"].includes(action);
  const result = await agent.execute({ action, ...args,
    ...(!readOnly && { expectedRevision: editor.getState().revision }) }, call());
  recordEvidence("action", action);
  expect(result).toMatchObject({ revision: editor.getState().revision, ...(action === "read" ? {} : { action }) });
  return result as Record<string, unknown>;
}
async function operate(operation: string, params = {}) {
  const value = await dispatch("operate", { operation, params });
  recordEvidence("operation", operation);
  expect(value).toMatchObject({ operation });
  return value;
}

function mockDecode() {
  const media = getMediaBridge();
  vi.spyOn(media, "isInitialized").mockReturnValue(true);
  vi.spyOn(media, "generateThumbnailsForMedia").mockResolvedValue([{ timestamp: 0, dataUrl: "preview" }]);
  vi.spyOn(media, "importFile").mockImplementation(async file => ({
    success: true, hasWaveform: false,
    media: { id: "decoded", name: file.name, type: "video", blob: file, thumbnails: [], waveformData: null,
      metadata: { duration: 10, width: 960, height: 540, frameRate: 30, codec: "h264", sampleRate: 48000,
        channels: 2, fileSize: file.size, mimeType: file.type, rotation: 0, canDecode: true, hasVideo: true, hasAudio: true } },
  }));
}

it("reports an unlinked audio clip as audio and blocks a mixed ripple without changing the draft", async () => {
  const p = fixture();
  const track = p.timeline.tracks[0];
  track.clips[1] = { ...track.clips[1], metadata: { audioOnly: true } };
  await open(p);
  expect(await dispatch("inspect", { operation: "items", clipId: "b" })).toMatchObject({
    entries: [{ id: "b", type: "audio", mediaId: "source" }],
  });
  expect(await dispatch("inspect", { operation: "operations", query: "clip.rippleTrim", clipId: "a" }))
    .toMatchObject({ entries: [{ disabledReason: expect.stringMatching(/mixed/i) }] });
  await expect(operate("clip.rippleTrim", { clipId: "a", edge: "end", seconds: 1 })).rejects.toThrow(/mixed/i);
  expect(editor.getState()).toMatchObject({ revision: 3, dirty: false });
  expect(store().canUndo()).toBe(false);
});

it("checks the selected target across async approval even when the revision and final selection match", async () => {
  await open();
  const select = (id: string) => ui().selectMultiple([{ type: "clip", id, trackId: "main" }]);
  const command = { action: "operate", operation: "clip.rippleTrim", expectedRevision: 3,
    requireSelected: true, params: { clipId: "a", edge: "start", seconds: 2 } };
  const initial = structuredClone(disk.timeline);
  ui().selectMultiple([]);
  await expect(agent.execute(command, call())).rejects.toThrow(/selection/i);
  ui().selectMultiple(["a","b"].map(id => ({ type: "clip" as const, id, trackId: "main" })));
  await expect(agent.execute(command, call())).rejects.toThrow(/selection/i);
  select("b");
  await expect(agent.execute(command, call())).rejects.toThrow(/selection/i);
  await expect(dispatch("trim", { clipId: "a", inPoint: 1, requireSelected: true })).rejects.toThrow(/selection/i);
  select("a");
  const switchBack = async () => { select("b"); select("a"); return true; };
  await expect(agent.execute(command, { ...call(), isActive: switchBack })).rejects.toThrow(/selection/i);
  await expect(agent.execute({ action: "move", clipId: "a", startTime: 12, expectedRevision: 3, requireSelected: true },
    { ...call(), isActive: switchBack })).rejects.toThrow(/selection/i);
  expect(editor.getState()).toMatchObject({ revision: 3, dirty: false });
  expect(disk.timeline).toEqual(initial);
  expect(store().canUndo()).toBe(false);
  expect(await agent.execute(command, call())).toMatchObject({ status: "saved", revision: 4 });
  expect(disk.timeline.tracks[0].clips).toMatchObject([
    { id: "a", startTime: 0, inPoint: 2, duration: 3 }, { id: "b", startTime: 3, duration: 5 },
  ]);
  await expect(agent.execute(command, call())).rejects.toThrow(/changed/i);
  expect((await dispatch("read")).revision).toBe(4);
  await operate("undo");
  expect(disk.timeline.tracks).toEqual(initial.tracks);
});

it("advertises the combined transition limit, exposes only safe settings and preserves the saved cuts", async () => {
  const p = fixture();
  const track = p.timeline.tracks[0];
  track.clips.push({ ...createClip("source", track.id, 10, 5), id: "c" });
  track.transitions.push(
    { id: "ab", clipAId: "a", clipBId: "b", duration: 0.5, type: "crossfade",
      params: { curve: "ease", audioFade: true, intensity: "private-value", custom: { label: "private-text" } } },
    { id: "bc", clipAId: "b", clipBId: "c", duration: 0.4, type: "blur",
      params: { intensity: 1.25, audioFade: false, curve: "private-curve", extra: 42 } },
  );
  const before = structuredClone(track);
  await open(p);
  const availability = () => dispatch("inspect", { operation: "operations", query: "clip.rippleTrim", clipId: "b" });
  const safeTracks = () => dispatch("inspect", { operation: "tracks" });
  expect(await availability()).toMatchObject({ entries: [{ operation: "clip.rippleTrim", minimumRemainingSeconds: 0.45 }] });
  const inspected = await safeTracks();
  expect(inspected).toMatchObject({ entries: [{ transitions: [
    { id: "ab", clipAId: "a", clipBId: "b", type: "crossfade", duration: 0.5, curve: "ease", audioFade: true },
    { id: "bc", clipAId: "b", clipBId: "c", type: "blur", duration: 0.4, intensity: 1.25, audioFade: false },
  ] }] });
  expect(JSON.stringify(inspected)).not.toMatch(/private-|custom|extra|"params"/);
  const trim = (seconds: number) => operate("clip.rippleTrim", { clipId: "b", edge: "end", seconds });
  await expect(trim(4.551)).rejects.toThrow(/0\.45/);
  expect(editor.getState()).toMatchObject({ revision: 3, dirty: false });
  expect(disk.timeline.tracks[0]).toEqual(before);
  expect(store().canUndo()).toBe(false);
  expect(await trim(4.55)).toMatchObject({ revision: 4, status: "saved" });
  const saved = structuredClone(disk.timeline.tracks[0]);
  expect(saved.transitions).toEqual(before.transitions);
  expect(saved.clips[1].duration).toBeCloseTo(0.45, 8);
  expect(saved.clips[1].outPoint).toBeCloseTo(0.45, 8);
  expect(saved.clips[2].startTime).toBeCloseTo(5.45, 8);
  expect((await safeTracks()).entries).toEqual(inspected.entries);
  expect(await availability()).toMatchObject({ entries: [{ disabledReason: expect.stringMatching(/transition/i) }] });
  await expect(trim(0.001)).rejects.toThrow(/transition/i);
  expect(editor.getState()).toMatchObject({ revision: 4, dirty: false });
  expect(disk.timeline.tracks[0]).toEqual(saved);
  expect(await operate("undo")).toMatchObject({ revision: 5 });
  expect(disk.timeline.tracks[0]).toEqual(before);
  expect(await operate("redo")).toMatchObject({ revision: 6 });
  expect(disk.timeline.tracks[0]).toEqual(saved);
});

it("exposes ripple constraints and rolls back a cancelled save without changing prior hand edits", async () => {
  const p = fixture();
  p.timeline.tracks[0].clips[0] = { ...p.timeline.tracks[0].clips[0], volume: 0.42 };
  await open(p);
  const params = { clipId: "a", edge: "end", seconds: 1 };
  const command = { action: "operate", operation: "clip.rippleTrim", expectedRevision: 3, params };
  const current = () => store().getFullProject().timeline.tracks[0].clips;
  const prior = structuredClone(current());
  const controller = new AbortController();
  const isActive = async () => {
    if (current()[0].duration === 4) controller.abort();
    return true;
  };
  await expect(agent.execute(command, { ...call(), signal: controller.signal, isActive })).rejects.toThrow(/current/i);
  expect(controller.signal.aborted).toBe(true);
  expect(current()).toEqual(prior);
  expect(disk.timeline.tracks[0].clips).toEqual(prior);
  expect(editor.getState()).toMatchObject({ revision: 3, dirty: false });
  expect(store().canUndo()).toBe(false);
  await operate("track.lock", { trackId: "main", enabled: true });
  expect(await dispatch("inspect", { operation: "operations", query: "clip.rippleTrim", clipId: "a" }))
    .toMatchObject({ entries: [{ operation: "clip.rippleTrim", disabledReason: expect.stringMatching(/locked/i) }] });
  await expect(operate("clip.rippleTrim", params)).rejects.toThrow(/locked/i);
  expect(current()).toEqual(prior);
});

// Uses the actual editor dispatcher, stores, timeline, undo and job manager.
// Only file decoding, storage, deletion approval and ASR response are fixtures.
it("verifies media placement, reviewed captions, edits and export planning against stored state", async () => {
  mockDecode();
  await open(createEmptyProject("Blank"));
  expect(await dispatch("read")).toMatchObject({ revision: 3, media: [] });
  const { mediaId } = await dispatch("import_media", { inputId: "attachment" });
  expect(disk.mediaLibrary.items).toMatchObject([{ id: mediaId, name: "take.mp4", blob: { size: 4 } }]);
  await dispatch("insert", { mediaId });
  const clipId = disk.timeline.tracks[0].clips[0].id;
  expect(disk.timeline.tracks[0].clips).toMatchObject([{ mediaId, duration: 10 }]);
  expect(await dispatch("inspect", { operation: "items", clipId })).toMatchObject({ entries: [{ id: clipId, mediaId }] });
  expect(await operate("preview.grid", { enabled: true })).toMatchObject({ revision: 5, status: "view" });
  expect(usePreviewOptions.getState().showCompositionGrid).toBe(true);
  const { jobId } = await dispatch("caption_start", { clipId });
  expect(editor.getState().captionReview?.jobId).toEqual(jobId);
  expect(await dispatch("job", { jobId, operation: "status" })).toMatchObject({ status: "loading", revision: 5 });
  await dispatch("job", { jobId, operation: "cancel" });
  await waitFor(() => expect(editor.getState().captionReview).toBeUndefined());
  const pending = dispatch("auto_caption", { clipId });
  editor.getState().captionReview!.finish({
    version: "test", srt, cues: [{ startTime: 1, endTime: 5, text: "Local dialogue" }],
  });
  expect(await pending).toMatchObject({ captionCount: 1, revision: 6 });
  expect(disk.textClips).toMatchObject([{ startTime: 1, duration: 4 }]);
  await dispatch("move", { clipId, startTime: 3 });
  expect(disk.textClips).toMatchObject([{ startTime: 4 }]);
  await dispatch("trim", { clipId, inPoint: 2, outPoint: 8 });
  expect(disk.textClips).toMatchObject([{ startTime: 3, duration: 3 }]);
  await dispatch("split", { clipId, time: 5 });
  const right = disk.timeline.tracks.find(track => track.clips.length)!.clips[1];
  expect(disk.textClips).toMatchObject([{ duration: 2 }, { startTime: 5, duration: 1 }]);
  expect(await dispatch("export", { operation: "plan", preset: "mp4" })).toMatchObject({
    status: "planned", revision: 9, duration: 9, settings: { format: "mp4", codec: "h264" },
  });
  await dispatch("ripple_delete", { clipId });
  expect(store().getClip(right.id)?.startTime).toBe(3);
  expect(disk.textClips).toMatchObject([{ startTime: 3, duration: 1 }]);
  await dispatch("delete", { clipId: right.id });
  expect(disk.timeline.duration).toBe(0);
  expect(disk.textClips).toEqual([]);
  expect(editor.getState()).toMatchObject({ revision: 11, dirty: false });
});

const tracks = () => store().project.timeline.tracks.map(t => ({
  name: t.name, muted: t.muted, solo: t.solo, hidden: t.hidden, locked: t.locked,
}));
function mountHeader() {
  render(<div className="pi-draft-editor"><TrackHeader track={store().project.timeline.tracks[0]} index={0}
    onDragStart={vi.fn()} onDragOver={vi.fn()} onDragEnd={vi.fn()} onDrop={vi.fn()} /></div>);
}
it.each([
  ["track.lock", "Lock"], ["track.hide", "Hide track"], ["track.mute", "Mute Main"],
  ["track.solo", "Solo Main"], ["track.rename", "new name"],
])("%s matches a real track header interaction", async (name, label) => {
  store().loadProject(fixture());
  const previous = tracks();
  mountHeader();
  if (name === "track.rename") {
    fireEvent.doubleClick(screen.getByText("Main"));
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: label } });
    fireEvent.keyDown(input, { key: "Enter" });
  } else fireEvent.click(screen.getByLabelText(label));
  await waitFor(() => expect(tracks()).not.toEqual(previous));
  const manual = tracks();
  cleanup();
  await open();
  expect(tracks()).toEqual(previous);
  await operate(name, { trackId: "main", ...(name === "track.rename" ? { name: label } : { enabled: true }) });
  expect(tracks()).toEqual(manual);
  expect(disk.timeline.tracks).toMatchObject(manual);
  recordEvidence("ui", name);
});

function simulateLayout() {
  // jsdom does not measure layout. Only the control's bounding box is simulated.
  const box = new DOMRect(10, 20, 200, 100);
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([box] as unknown as DOMRectList);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(box);
  if (!globalThis.PointerEvent) vi.stubGlobal("PointerEvent", MouseEvent);
}

it.each(["insert", "control.doubleClick"])("import_media and %s match dragging a file into Assets and double-clicking its thumbnail", async name => {
  mockDecode();
  simulateLayout();
  function blank() {
    const p = createEmptyProject("Blank");
    Object.assign(p.settings, { width: 960, height: 540 });
    return p;
  }
  const library = () => store().project.mediaLibrary.items.map(({ name, type, metadata, blob }) =>
    ({ name, type, size: blob?.size, duration: metadata.duration, width: metadata.width, height: metadata.height }));
  const placement = () => store().project.timeline.tracks.flatMap(track => track.clips.map(clip => ({
    asset: store().getMediaItem(clip.mediaId)?.name, track: track.type, start: clip.startTime, duration: clip.duration,
    inPoint: clip.inPoint, outPoint: clip.outPoint,
  })));
  const mount = () => render(<div className="pi-draft-editor"><AssetsPanel /></div>).container;
  await open(blank());
  const container = mount();
  const file = new File(["abcd"], "take.mp4", { type: "video/mp4" });
  fireEvent.drop(container.querySelector("[data-pi-media-dropzone]")!, { dataTransfer: { files: [file] } });
  await screen.findByText("take.mp4");
  const imported = library();
  expect(imported).toMatchObject([{ name: "take.mp4", type: "video", size: 4, duration: 10 }]);
  expect(placement()).toEqual([]);
  const thumb = container.querySelector("[data-pi-media-id] [draggable=true]")!;
  fireEvent.mouseOver(thumb);
  const button = screen.getByRole("button", { name: "Add to timeline" });
  expect(button).toBeEnabled();
  fireEvent.doubleClick(thumb);
  await waitFor(() => expect(placement()).toMatchObject([{ asset: "take.mp4", track: "video", start: 0, duration: 10 }]));
  const placed = placement();
  cleanup();
  agent.dispose();
  editor.dispose();
  await open(blank());
  const { mediaId } = await dispatch("import_media", { inputId: "attachment" });
  expect(library()).toEqual(imported);
  expect(placement()).toEqual([]);
  expect(disk.mediaLibrary.items).toMatchObject([{ id: mediaId, name: "take.mp4" }]);
  recordEvidence("ui", "import_media");
  if (name === "insert") {
    await dispatch("insert", { mediaId });
  } else {
    mount();
    const getThumb = async () => {
      const { entries } = await dispatch("inspect", { operation: "controls" });
      const matches = (entries as { role: string; ref: string }[]).filter(el => el.role === "div");
      expect(matches).toHaveLength(1);
      return { ref: matches[0].ref };
    };
    expect(screen.queryByRole("button", { name: "Add to timeline" })).toBeNull();
    await act(async () => { await operate("control.hover", await getThumb()); });
    expect(screen.getByRole("button", { name: "Add to timeline" })).toBeEnabled();
    recordEvidence("ui", "control.hover");
    await act(async () => { await operate(name, await getThumb()); });
  }
  expect(placement()).toEqual(placed);
  expect(disk.timeline.tracks.flatMap(track => track.clips)).toMatchObject([{ mediaId, duration: 10 }]);
  recordEvidence("ui", name);
});

it.each(["control.click", "control.change", "control.key"])("%s matches the rendered track header and saves the edit", async name => {
  simulateLayout();
  const prepare = () => {
    mountHeader();
    if (name === "control.click") return screen.getByLabelText("Lock");
    fireEvent.doubleClick(screen.getByText("Main"));
    const input = screen.getByRole("textbox");
    if (name === "control.key") fireEvent.change(input, { target: { value: "Lead" } });
    return input;
  };
  store().loadProject(fixture());
  const before = tracks();
  const target = prepare();
  if (name === "control.click") fireEvent.click(target);
  if (name === "control.change") {
    fireEvent.change(target, { target: { value: "Lead" } });
    fireEvent.blur(target);
  }
  if (name === "control.key") fireEvent.keyDown(target, { key: "Enter" });
  await waitFor(() => expect(tracks()).not.toEqual(before));
  const manual = tracks();
  cleanup();
  await open();
  prepare();
  expect(tracks()).toEqual(before);
  const { entries } = await dispatch("inspect", { operation: "controls" });
  const matched = (entries as { label: string; role: string; ref: string }[]).filter(el =>
    name === "control.click" ? el.label === "Lock" : el.role === "text");
  expect(matched).toHaveLength(1);
  await act(async () => {
    expect(await operate(name, { ref: matched[0].ref, ...(name === "control.change" && { value: "Lead" }),
      ...(name === "control.key" && { key: "Enter" }) })).toMatchObject({ status: "saved" });
  });
  expect(tracks()).toEqual(manual);
  expect(disk.timeline.tracks).toMatchObject(manual);
  recordEvidence("ui", name);
});

it.each(["captions.import", "captions.importFile"])("%s and captions.style match the project caption controls", async name => {
  const titles = () => store().getAllTextClips().map(({ startTime, duration, style, text }) => ({ startTime, duration, style, text }));
  store().loadProject(fixture());
  render(<ProjectCaptionControls />);
  const file = Object.assign(new File([srt], "local.srt"), { text: async () => srt });
  fireEvent.change(screen.getByLabelText("Project caption file"), { target: { files: [file] } });
  const select = await screen.findByLabelText("Style all captions");
  const imported = titles();
  expect(imported).toHaveLength(1);
  fireEvent.change(select, { target: { value: "bold" } });
  await waitFor(() => expect(titles()).not.toEqual(imported));
  const styled = titles();
  cleanup();
  await open();
  await operate(name, name === "captions.import" ? { text: srt } : { inputId: "titles" });
  expect(titles()).toEqual(imported);
  recordEvidence("ui", name);
  await operate("captions.style", { preset: "bold" });
  expect(titles()).toEqual(styled);
  recordEvidence("ui", "captions.style");
});

it("uses the same Chinese default marker in the M shortcut, agent and saved draft", async () => {
  setPiEditorLocale("zh-CN");
  try {
    store().loadProject(fixture());
    useTimelineStore.setState({ playheadPosition: 2 });
    const hook = renderHook(() => useKeyboardShortcuts());
    await act(async () => { fireEvent.keyDown(window, { key: "m", code: "KeyM" }); });
    const read = (project: Project) => project.timeline.markers.map(({ time, label, color }) => ({ time, label, color }));
    const manual = read(store().project);
    expect(manual).toEqual([{ time: 2, label: "标记 1", color: "#3b82f6" }]);
    hook.unmount();
    await open(fixture(), "zh-CN");
    await operate("marker.add", { time: 2 });
    expect(read(store().project)).toEqual(manual);
    expect(read(disk)).toEqual(manual);
    await operate("marker.add", { time: 3, label: "Marker 2" });
    expect(read(disk)[1].label).toBe("Marker 2");
  } finally {
    setPiEditorLocale("en");
  }
});

const clipTimes = () => store().project.timeline.tracks.flatMap(row =>
  row.clips.map(c => [c.startTime, c.duration, c.inPoint, c.outPoint, c.mediaId]));
const selected = () => ui().selectedItems.map(item => item.id);
const keyboard: [string, string, Record<string, unknown>, () => unknown][] = [
  ["preview.play", "space", {}, () => timeline().playbackState],
  ["preview.pause", "space", {}, () => timeline().playbackState],
  ["preview.seek", "home", { time: 0 }, () => timeline().playheadPosition],
  ["selection.clear", "escape", {}, selected],
  ["selection.set", "cmd+a", { ids: ["a", "b"] }, selected],
  ["timeline.snap", "n", { enabled: false }, () => ui().snapSettings.enabled],
  ["timeline.fit", "cmd+0", {}, () => timeline().pixelsPerSecond],
  ["timeline.zoom", "cmd+=", { pixelsPerSecond: 60 }, () => timeline().pixelsPerSecond],
  ["marker.add", "m", { time: 2, label: "Marker 1", color: "#3b82f6" },
    () => store().project.timeline.markers.map(({ time, label, color }) => ({ time, label, color }))],
  ["clipboard.copy", "cmd+c", { ids: ["a"] }, () => store().clipboard.map(item => [item.kind, item.clip.id])],
  ["clipboard.paste", "cmd+v", { trackId: "main", time: 10 }, clipTimes],
  ["clip.duplicate", "cmd+d", { clipId: "a" }, clipTimes],
  ["split", "s", { clipId: "a", time: 2 }, clipTimes],
  ["trim", "w", { clipId: "a", duration: 2 }, clipTimes],
  ["delete", "delete", { clipId: "a" }, clipTimes],
  ["ripple_delete", "shift+delete", { clipId: "a" }, clipTimes],
  ["undo", "cmd+z", {}, () => store().project.name],
  ["redo", "cmd+shift+z", {}, () => store().project.name],
];
it.each(keyboard)("%s matches the corresponding keyboard edit or preview state", async (name, key, params, read) => {
  async function prepare() {
    useUIStore.setState(useUIStore.getInitialState(), true);
    useTimelineStore.setState({ ...useTimelineStore.getInitialState(), pixelsPerSecond: 40, viewportWidth: 1000,
      playheadPosition: name === "clipboard.paste" ? 10 : 2 }, true);
    ui().selectMultiple([{ type: "clip", id: "a", trackId: "main" }]);
    useProjectStore.setState({ clipboard: [], lastPastedClipIds: [] });
    if (name === "clipboard.paste") store().copyClips(["a"]);
    if (name === "preview.pause") timeline().play();
    if (name === "undo" || name === "redo") {
      await store().renameProject("Renamed");
      if (name === "redo") await store().undo();
    }
  }
  store().loadProject(fixture());
  await prepare();
  const before = read();
  const hook = renderHook(() => useKeyboardShortcuts());
  await act(async () => {
    const parts = key.split("+");
    const last = parts.at(-1)!;
    fireEvent.keyDown(window, { key: last === "space" ? " " : last, code: last,
      metaKey: parts.includes("cmd"), shiftKey: parts.includes("shift") });
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  const manual = read();
  expect(manual).not.toEqual(before);
  hook.unmount();
  await open();
  await prepare();
  if (editor.getState().dirty) await editor.save();
  expect(read()).toEqual(before);
  if (["delete", "ripple_delete", "split", "trim"].includes(name)) await dispatch(name, params);
  else await operate(name, params);
  expect(read()).toEqual(manual);
  recordEvidence("ui", name);
});
