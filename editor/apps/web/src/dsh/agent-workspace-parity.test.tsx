import "../test/install-local-storage-mock";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createClip, createTrack, type Project, type ClipMotionPath } from "@openreel/core";
import { EditorActionRail } from "../components/editor/EditorActionRail";
import { EditorInterface } from "../components/editor/EditorInterface";
import { Toolbar } from "../components/editor/Toolbar";
import { AssetsPanel } from "../components/editor/AssetsPanel";
import { CaptionsTab } from "../components/editor/inspector/tabs/CaptionsTab";
import { Timeline } from "../components/editor/Timeline";
import { MotionPathOverlay } from "../components/editor/preview/MotionPathOverlay";
import { useClipMotionPath } from "../components/editor/inspector/use-clip-motion-path";
import { readFileSync } from "node:fs";
import { useEngineStore } from "../stores/engine-store";
import { useProjectStore } from "../stores/project-store";
import { createEmptyProject } from "../stores/project/project-helpers";
import { useTimelineStore } from "../stores/timeline-store";
import { useThemeStore } from "../stores/theme-store";
import { useUIStore } from "../stores/ui-store";
import { recordEvidence } from "../test/agent-coverage";
import { createSession } from "./session";
import { createAgentEditor } from "./agent-editor";
import { openStorage } from "./storage";
import { CloudCaptions } from "./CloudCaptions";

vi.mock("./storage", () => ({ openStorage: vi.fn() }));
vi.mock("../bridges/playback-bridge", async original => ({
  ...await original<typeof import("../bridges/playback-bridge")>(), initializePlaybackBridge: vi.fn(),
}));
vi.mock("../bridges/render-bridge", async original => ({
  ...await original<typeof import("../bridges/render-bridge")>(), initializeRenderBridge: vi.fn(),
}));
vi.mock("../bridges/transition-bridge", async original => ({
  ...await original<typeof import("../bridges/transition-bridge")>(), initializeTransitionBridge: vi.fn(),
}));
// The compact layout itself, the panel buttons, toolbar and rail are real.
// Avoid rendering an unrelated GPU preview or running the guided tour.
vi.mock("../components/editor/Preview", () => ({ Preview: () => null }));
vi.mock("../components/editor/InspectorPanel", () => ({ InspectorPanel: () => null }));
vi.mock("../components/editor/tour", () => ({ SpotlightTour: () => null, startTour: vi.fn() }));
vi.mock("../components/editor/inspector/font-options", async original => ({
  ...await original<typeof import("../components/editor/inspector/font-options")>(), initCustomFonts: vi.fn(),
}));

const store = useProjectStore.getState;
const ui = useUIStore.getState;
const timeline = useTimelineStore.getState;
const theme = useThemeStore.getState;
const scope = { workspaceId: "test", sessionId: "workspace-parity", locale: "en" };
const call = () => ({ deadline: Date.now() + 30000, signal: new AbortController().signal, isActive: async () => true });
let editor: Awaited<ReturnType<typeof createSession>>;
let agent: ReturnType<typeof createAgentEditor>;
let disk: Project;
let version: number | undefined;
let transcribe = vi.fn();

function fixture(withClip = true) {
  const p = createEmptyProject("Example", { width: 1920, height: 1080, frameRate: 30 });
  const t = { ...createTrack("video"), id: "track" };
  if (withClip) {
    t.clips.push({ ...createClip("media", "track", 0, 10), id: "clip" });
    p.timeline.tracks.push(t);
  }
  p.mediaLibrary.items.push({
    id: "media", name: "Take.mp4", type: "video", blob: new File(["test"], "Take.mp4"),
    fileHandle: null, thumbnailUrl: null, waveformData: null,
    metadata: { duration: 10, width: 640, height: 360, channels: 1, sampleRate: 16000, frameRate: 30, codec: "avc", fileSize: 4 },
  });
  return { ...p, timeline: { ...p.timeline, duration: withClip ? 10 : 0 } };
}

function close() {
  cleanup();
  agent?.dispose();
  editor?.dispose();
}

function storage(p: Project, recovery?: Project) {
  disk = p;
  version = undefined;
  vi.mocked(openStorage).mockResolvedValue({
    load: async () => ({ version: 2, revision: 3, project: disk }),
    loadRecovery: async () => recovery && { revision: 4, savedAt: 1, project: recovery },
    loadCaptionTasks: async () => [], saveCaptionTask: vi.fn(),
    commit: async (next: Project, revision: number, active: () => boolean, format = 2) => {
      if (!active()) throw new Error("Stale save");
      disk = next;
      version = format;
      return revision + 1;
    },
    backup: vi.fn(), discard: vi.fn(), close: vi.fn(),
  } as unknown as Awaited<ReturnType<typeof openStorage>>);
}

async function open(project = fixture()) {
  close();
  useUIStore.setState(useUIStore.getInitialState(), true);
  useTimelineStore.setState(useTimelineStore.getInitialState(), true);
  theme().setMode("light");
  storage(project);
  editor = await createSession(scope);
  agent = createAgentEditor(editor);
  transcribe = vi.fn();
  editor.setCaptionBridge({
    signal: call().signal, transcribe, configure: vi.fn(),
    settings: async () => ({ version: "test", endpoint: "https://invalid.example" }),
  });
}

beforeEach(() => {
  vi.spyOn(useEngineStore.getState(), "initialize").mockResolvedValue(undefined);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  if (!globalThis.PointerEvent) vi.stubGlobal("PointerEvent", MouseEvent);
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
  HTMLDialogElement.prototype.showModal = HTMLDialogElement.prototype.show = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const controls = () => ({ ...editor.getState(), save: editor.save, saveLegacy: editor.saveLegacy,
  reload: editor.reload, pickFiles: editor.pickFiles });
const button = (name: string) => screen.getByRole("button", { name });
async function operate(name: string, params = {}) {
  await act(async () => {
    const result = await agent.execute({ action: "operate", operation: name, params,
      expectedRevision: editor.getState().revision }, call());
    expect(result).toMatchObject({ action: "operate", operation: name, revision: editor.getState().revision });
  });
  recordEvidence("operation", name);
}

it.each([
  ["workspace.history", "Action history", {}],
  ["workspace.close", "Close action history", {}],
  ["workspace.keyframes", "Keyframe editor", { enabled: true }],
  ["workspace.theme", "Theme: Light. Switch to Dark", { mode: "dark" }],
] as const)("%s matches the editor tools rail or history close button", async (name, label, args) => {
  const read = () => ({
    modal: ui().activeModal, visible: !!screen.queryByRole("button", { name: "Close action history" }),
    keyframes: ui().keyframeEditorOpen, mode: theme().mode, dark: document.documentElement.classList.contains("dark"),
  });
  async function prepare() {
    await open();
    render(<><EditorActionRail /><Toolbar draft={controls()} /></>);
    if (name === "workspace.close") fireEvent.click(button("Action history"));
  }
  await prepare();
  const before = read();
  fireEvent.click(button(label));
  const manual = read();
  expect(manual).not.toEqual(before);
  await prepare();
  expect(read()).toEqual(before);
  await operate(name, args);
  expect(read()).toEqual(manual);
  recordEvidence("ui", name);
});

it("workspace.panel matches the compact Media / Properties switch", async () => {
  const toggle = (name: string) => document.querySelector<HTMLButtonElement>('[data-pi-panel-toggle="' + name + '"]')!;
  async function prepare() {
    await open();
    useEngineStore.setState({ initialized: true, initializing: false });
    render(<EditorInterface draft={controls()} />);
    await waitFor(() => expect(toggle("media")).toHaveAttribute("aria-expanded", "false"));
    fireEvent.click(toggle("media"));
  }
  const panels = () => ["media", "inspector"].map(label => toggle(label).getAttribute("aria-expanded"));
  await prepare();
  expect(panels()).toEqual(["true", "false"]);
  fireEvent.click(toggle("inspector"));
  const manual = panels();
  expect(manual).toEqual(["false", "true"]);
  await prepare();
  expect(panels()).toEqual(["true", "false"]);
  await operate("workspace.panel", { panel: "inspector", enabled: true });
  expect(panels()).toEqual(manual);
  recordEvidence("ui", "workspace.panel");
});

function mountCaptions() {
  const { container } = render(<div id="pi-inspector-pane"><CaptionsTab clipId="clip" onImport={vi.fn()}
    captionWordsPerLine={5} onCaptionWordsPerLineChange={vi.fn()} /></div>);
  return container.querySelector<HTMLElement>('[data-section-id="auto-captions"] [aria-expanded]')!;
}

it("workspace.tab matches opening the inspector's Captions accordion", async () => {
  await open();
  const read = (el: HTMLElement) => [el.getAttribute("aria-expanded"), el === document.activeElement,
    !!screen.queryByRole("button", { name: "Cloud auto-captions" })];
  const original = mountCaptions();
  expect(original).toHaveAttribute("aria-expanded", "false");
  original.focus();
  fireEvent.click(original);
  const manual = read(original);
  expect(manual).toEqual(["true", true, true]);
  cleanup();
  const next = mountCaptions();
  expect(next).toHaveAttribute("aria-expanded", "false");
  await operate("workspace.tab", { tab: "captions" });
  expect(read(next)).toEqual(manual);
  recordEvidence("ui", "workspace.tab");
});

async function menu(item: string) {
  fireEvent.keyDown(button(store().project.name), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
}

it.each(["draft.save", "draft.reload", "draft.legacy", "draft.rename"])("%s matches the draft toolbar, including stored version and content", async name => {
  const projectName = "Reviewed copy";
  const read = () => ({
    name: store().project.name, savedName: disk.name, version, revision: editor.getState().revision,
    dirty: editor.getState().dirty, playhead: timeline().playheadPosition,
  });
  async function prepare() {
    await open();
    if (name === "draft.reload" || name === "draft.save") await store().renameProject(projectName);
    timeline().seekTo(3);
  }
  await prepare();
  const before = read();
  render(<Toolbar draft={controls()} />);
  if (name === "draft.save") fireEvent.click(button("Save draft"));
  if (name === "draft.reload") await menu("Reload saved draft");
  if (name === "draft.legacy") await menu("Save in previous draft format");
  if (name === "draft.rename") {
    await menu("Rename project");
    fireEvent.change(await screen.findByRole("textbox", { name: "Project name" }), { target: { value: "  " + projectName + " " } });
    fireEvent.click(button("Save project name"));
    await waitFor(() => expect(store().project.name).toBe(projectName));
    // Chat edits automatically persist. Manually save the same rename.
    cleanup();
    render(<Toolbar draft={controls()} />);
    fireEvent.click(button("Save draft"));
  }
  await waitFor(() => expect(editor.getState()).toMatchObject({ dirty: false, busy: false,
    revision: name === "draft.reload" ? 3 : 4 }));
  const manual = read();
  expect(manual).not.toEqual(before);
  if (name === "draft.legacy") expect(version).toBe(1);
  await prepare();
  expect(read()).toEqual(before);
  await operate(name, name === "draft.rename" ? { name: "  " + projectName + " " } : {});
  expect(read()).toEqual(manual);
  recordEvidence("ui", name);
});

it("draft.settings matches the project dimensions set by Match Video", async () => {
  await open(fixture(false));
  const { container } = render(<AssetsPanel />);
  fireEvent.doubleClick(container.querySelector("[data-pi-media-id] [draggable=true]")!);
  fireEvent.click(await screen.findByRole("button", { name: "Match Video" }));
  await waitFor(() => expect(store().project.timeline.tracks).toHaveLength(1));
  const manual = store().project.settings;
  expect(manual).toMatchObject({ width: 640, height: 360 });
  await open(fixture(false));
  expect(store().project.settings.width).toBe(1920);
  await operate("draft.settings", { width: 640, height: 360 });
  expect(disk.settings).toEqual(manual);
  recordEvidence("ui", "draft.settings");
});

// Compare review entry, service settings, and cancellation. Neither side sends
// audio. UI confirmation of a real cloud upload is intentionally out of scope.
it.each(["auto_caption", "caption_start"])("%s matches the clip inspector's caption review without uploading", async action => {
  async function reviewState() {
    const review = editor.getState().captionReview!;
    render(<CloudCaptions review={review} dirty={false} />);
    const generate = await screen.findByRole("button", { name: "Generate cloud captions" });
    expect(generate).toBeEnabled();
    expect(transcribe).not.toHaveBeenCalled();
    return {
      clip: review.clip.id, media: screen.getByRole("dialog").querySelector("strong")?.textContent,
      time: screen.getByRole("dialog").querySelector("small")?.textContent,
      language: (screen.getByLabelText("Spoken language") as HTMLSelectElement).value,
      review: screen.getByRole("dialog").getAttribute("open"), revision: editor.getState().revision,
    };
  }
  const configuration = () => ({
    address: (screen.getByLabelText("Caption service address") as HTMLInputElement).value,
    canGenerate: !!screen.queryByRole("button", { name: "Generate cloud captions" }),
  });
  async function cancelled() {
    await waitFor(() => expect(editor.getState()).toMatchObject({ busy: false, dirty: false }));
    expect(editor.getState().captionReview).toBeUndefined();
    expect(transcribe).not.toHaveBeenCalled();
    return [editor.getState().revision, store().getAllTextClips().length, version];
  }
  await open();
  fireEvent.click(mountCaptions());
  fireEvent.click(button("Cloud auto-captions"));
  const manual = await reviewState();
  fireEvent.click(button("Service settings"));
  const settings = configuration();
  fireEvent.click(button("Cancel"));
  const after = await cancelled();

  await open();
  const pending = agent.execute({ action, expectedRevision: 3, clipId: "clip" }, call());
  if (action === "caption_start") {
    expect(await pending).toMatchObject({ status: "loading", clipId: "clip" });
  }
  expect(await reviewState()).toEqual(manual);
  if (action === "caption_start") {
    const jobId = editor.getState().captionReview?.jobId;
    expect(jobId).toBeTruthy();
    const job = (operation: string) => agent.execute({ action: "job", jobId, operation }, call());
    await act(async () => { await job("settings"); });
    expect(configuration()).toEqual(settings);
    expect(await job("status")).toMatchObject({ status: "settings_required", jobId });
    await job("cancel");
    expect(await cancelled()).toEqual(after);
    recordEvidence("action", "job");
    recordEvidence("ui", "job");
  } else {
    fireEvent.click(button("Cancel"));
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(await cancelled()).toEqual(after);
  }
  recordEvidence("action", action);
  recordEvidence("ui", action);
});

function simulateLayout() {
  const box = new DOMRect(0, 0, 640, 360);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(box);
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([box] as unknown as DOMRectList);
}
async function refs() {
  const response = await agent.execute({ action: "inspect", operation: "controls" }, call());
  return (response as { entries: { ref: string; label: string; component?: string; events?: string }[] }).entries;
}

it("control.scroll matches modified wheel zoom on the rendered timeline clip", async () => {
  simulateLayout();
  async function prepare() {
    await open();
    render(<div className="pi-draft-editor"><Timeline /></div>);
    return screen.getByLabelText("Select clip Take.mp4");
  }
  const target = await prepare();
  const before = timeline().pixelsPerSecond;
  fireEvent.wheel(target, { clientX: 320, clientY: 180, deltaY: -120, metaKey: true });
  const manual = timeline().pixelsPerSecond;
  expect(manual).toBeGreaterThan(before);
  await prepare();
  expect(timeline().pixelsPerSecond).toBe(before);
  const handle = (await refs()).find(e => e.label === "Select clip Take.mp4");
  expect(handle).toBeDefined();
  await operate("control.scroll", { ref: handle!.ref, delta: -120, meta: true });
  expect(timeline().pixelsPerSecond).toEqual(manual);
  recordEvidence("ui", "control.scroll");
});

function PathEditor() {
  const { clip, path, update, width, height, locked } = useClipMotionPath("clip");
  return <div className="pi-draft-editor"><MotionPathOverlay config={path!} canvasWidth={640} canvasHeight={360}
    currentTime={0} clipDuration={clip!.duration} origin={clip!.transform.position} unitWidth={width}
    unitHeight={height} onChange={update} disabled={locked} /></div>;
}

// Vitest does not apply Vite's pre-transform. Use its actual output to attach
// just the missing discovery attributes, leaving the real SVG handlers intact.
async function instrumentHandles(nodes: Element[]) {
  const plugin = "../../vite-plugins/agent-controls.mjs";
  const { controlsIn } = await import(/* @vite-ignore */ plugin);
  const file = "src/components/editor/preview/MotionPathHandles.tsx";
  const source = controlsIn(file, readFileSync(file, "utf8"), true).source as string;
  const attrs = source.match(/<g data-or-component="(MotionPathHandles)" data-or-events="([^"]*context[^"]*)"/);
  expect(attrs).not.toBeNull();
  for (const node of nodes) {
    node.setAttribute("data-or-component", attrs![1]);
    node.setAttribute("data-or-events", attrs![2]);
  }
}

it.each(["control.context", "control.drag"])("%s matches the motion path overlay's middle handle edit", async name => {
  simulateLayout();
  const read = () => store().getClip("clip")!.transform.motionPath!.points;
  async function prepare() {
    const p = fixture();
    const clip = p.timeline.tracks[0].clips[0];
    const motionPath: ClipMotionPath = {
      enabled: true, showPath: true, pathType: "linear", autoOrient: false, alignOrigin: [0.5, 0.5],
      points: [{ x: -100, y: 0, time: 0 }, { x: 0, y: 0, time: 0.5 }, { x: 100, y: 0, time: 1 }],
    };
    Object.assign(clip.transform, { motionPath });
    await open(p);
    const { container } = render(<PathEditor />);
    const handles = Array.from(container.querySelectorAll("g.pointer-events-auto.cursor-move"));
    expect(handles).toHaveLength(3);
    return handles;
  }
  const manualHandle = (await prepare())[1];
  const before = read();
  if (name === "control.context") fireEvent.contextMenu(manualHandle, { button: 2 });
  else {
    fireEvent.mouseDown(manualHandle, { buttons: 1, clientX: 320, clientY: 180 });
    fireEvent.mouseMove(manualHandle, { buttons: 1, clientX: 480, clientY: 90 });
    fireEvent.mouseUp(manualHandle, { clientX: 480, clientY: 90 });
  }
  await waitFor(() => expect(read()).not.toEqual(before));
  const manual = read();
  expect(manual).toHaveLength(name === "control.context" ? 2 : 3);
  const handles = await prepare();
  expect(read()).toEqual(before);
  await instrumentHandles(handles);
  const targets = (await refs()).filter(el => el.component === "MotionPathHandles");
  expect(targets).toHaveLength(3);
  await operate(name, { ref: targets[1].ref, ...(name === "control.drag" && { toX: 0.75, toY: 0.25 }) });
  expect(read()).toEqual(manual);
  expect(disk.timeline.tracks[0].clips[0].transform.motionPath?.points).toEqual(manual);
  recordEvidence("ui", name);
});

it("draft.recovery restores the real workbench's initial focus without choosing for the user", async () => {
  const root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
  storage(fixture(), { ...fixture(), name: "Unsaved copy" });
  useEngineStore.setState({ initialized: true, initializing: false });
  await import("./main");
  const api = (window as unknown as { openReelDsh: {
    init: (options: typeof scope) => Promise<void>;
    execute: (command: unknown, ctx: ReturnType<typeof call>) => Promise<unknown>;
    dispose: () => void;
  } }).openReelDsh;
  try {
    await act(async () => { await api.init(scope); });
    const original = document.activeElement;
    expect(original).toBe(button("Restore unsaved edits"));
    button("Discard local copy").focus();
    expect(document.activeElement).not.toBe(original);
    const result = await api.execute({
      action: "operate", operation: "draft.recovery", expectedRevision: 3, params: {},
    }, call());
    expect(result).toMatchObject({ operation: "draft.recovery", revision: 3, status: "awaiting_user" });
    expect(document.activeElement).toBe(original);
    expect(screen.getByRole("dialog", { name: "Unsaved edits found" })).toHaveAttribute("open");
    expect(store().project.name).toBe("Example");
    expect(version).toBeUndefined();
    recordEvidence("operation", "draft.recovery");
    recordEvidence("ui", "draft.recovery");
  } finally {
    act(() => api.dispose());
    root.remove();
  }
});
