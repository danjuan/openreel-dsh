import "../test/install-local-storage-mock";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ColorGradingEngine, createClip, createTrack, stickerLibrary } from "@openreel/core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { disposeEffectsBridge, getEffectsBridgeAsync } from "../bridges/effects-bridge";
import { AssetsPanel } from "../components/editor/AssetsPanel";
import { InspectorPanel } from "../components/editor/InspectorPanel";
import { KeyframesSection } from "../components/editor/inspector/KeyframesSection";
import { ShapeSection } from "../components/editor/inspector/ShapeSection";
import { TextSection } from "../components/editor/inspector/TextSection";
import { TextAnimationSection } from "../components/editor/inspector/TextAnimationSection";
import { SVGSection } from "../components/editor/inspector/SVGSection";
import { RecipesTab } from "../components/editor/panels/RecipesTab";
import { setPiEditorLocale, piEditorLocale } from "../pi/editor-copy-runtime";
import { createEmptyProject } from "../stores/project/project-helpers";
import { useProjectStore } from "../stores/project-store";
import { useTimelineStore } from "../stores/timeline-store";
import { useUIStore } from "../stores/ui-store";
import { deleteTimelineItem, splitTimelineItem, trimTimelineItemToPlayhead } from "../utils/timeline-item-actions";
import { recordEvidence } from "../test/agent-coverage";
import { editOperations } from "./edit-operations";
import { overlayOperations } from "./overlay-operations";
import { runOperation } from "./session";
import { checkParams, type Args } from "./operation-schema";

const operations = { ...editOperations, ...overlayOperations };
const store = useProjectStore.getState;
const snapshot = () => store().getFullProject();
const locale = piEditorLocale();
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100"><path fill="#ffffff" d="M20 8L92 50 20 92Z"/></svg>';

function load() {
  cleanup();
  useUIStore.getState().clearSelection();
  useTimelineStore.setState({ playheadPosition: 0 });
  const project = createEmptyProject("Graphics");
  const main = { ...createTrack("video"), id: "main" };
  main.clips.push({ ...createClip("asset", "main", 0, 8), id: "a" });
  project.timeline.tracks.push({ ...createTrack("video"), id: "art" }, main);
  project.mediaLibrary.items.push({
    id: "asset", name: "video.mp4", type: "video", blob: new File(["x"], "video.mp4"),
    metadata: { duration: 8, width: 640, height: 360, channels: 2, sampleRate: 48000, frameRate: 30,
      codec: "h264", fileSize: 1, hasVideo: true, hasAudio: true },
    fileHandle: null, thumbnailUrl: null, waveformData: null,
  });
  store().loadProject(project);
}
beforeAll(async () => {
  setPiEditorLocale("en");
  vi.spyOn(ColorGradingEngine.prototype, "initialize").mockImplementation(() => {});
  vi.spyOn(stickerLibrary, "emojiToDataUrl").mockReturnValue("data:image/png;base64,AA==");
  await getEffectsBridgeAsync();
});
beforeEach(load);
afterEach(cleanup);
afterAll(() => {
  disposeEffectsBridge();
  setPiEditorLocale(locale);
  vi.restoreAllMocks();
});

async function compare(name: keyof typeof operations, params: Args, read: () => unknown, manual: unknown) {
  const op = operations[name];
  const before = structuredClone(read());
  expect(manual).not.toEqual(before);
  checkParams(op.params, params);
  const result = await runOperation(() => op.run(params));
  expect(result).toBeTruthy();
  expect(read()).toEqual(manual);
  await store().undo();
  expect(read()).toEqual(before);
  await store().redo();
  expect(read()).toEqual(manual);
  recordEvidence("operation", name);
  recordEvidence("ui", name);
}

const title = () => store().createTextClip("art", 1, "Heading", 4)!.id;
it("adds and removes a title keyframe at the local time even when the title starts late", async () => {
  const id = title();
  const read = () => snapshot().textClips![0].keyframes.map(({ property, time, value, easing }) =>
    ({ property, time, value, easing }));
  useTimelineStore.setState({ playheadPosition: 2 });
  render(<KeyframesSection clipId={id} />);
  fireEvent.click(screen.getByRole("button", { name: /Select [Pp]roperty/ }));
  fireEvent.click(await screen.findByLabelText("Select Opacity"));
  fireEvent.click(screen.getByRole("button", { name: "Add Keyframe at 1.00s" }));
  const manual = read();
  expect(manual).toEqual([{ property: "opacity", time: 1, value: 1, easing: "linear" }]);
  fireEvent.click(screen.getByRole("button", { name: "Delete keyframe" }));
  expect(read()).toEqual([]);
  load();
  const target = { clipId: title(), property: "opacity", time: 1 };
  await compare("overlay.keyframe", { ...target, value: 1, easing: "linear" }, read, manual);
  await compare("overlay.removeKeyframe", target, read, []);
});
const titles = () => snapshot().textClips!.map(({ text, trackId, startTime, duration, style, animation, behindSubject }) =>
  ({ text, trackId, startTime, duration, style, animation, behindSubject }));

it.each(["overlay.trim", "overlay.split", "overlay.remove", "overlay.timing"] as const)(
  "%s matches the timeline's overlay action [handler]", async name => {
    const id = title();
    if (name === "overlay.trim") expect(await trimTimelineItemToPlayhead(store(), id, 3, true)).toBe(true);
    if (name === "overlay.split") expect(await splitTimelineItem(store(), id, 3)).toBe(true);
    if (name === "overlay.remove") expect(await deleteTimelineItem(store(), id)).toBe(true);
    if (name === "overlay.timing") expect((await store().moveTimelineItem(id, 3, "art")).success).toBe(true);
    const manual = titles();
    load();
    await compare(name, { clipId: title(), ...(name === "overlay.trim" && { time: 3, edge: "in" }),
      ...(name === "overlay.split" && { time: 3 }), ...(name === "overlay.timing" && { startTime: 3, duration: 4 }) },
      titles, manual);
  });

const shapes = () => snapshot().shapeClips!.map(({ shapeType, trackId, startTime, duration, style }) =>
  ({ shapeType, trackId, startTime, duration, style }));
const vectors = () => snapshot().svgClips!.map(({ trackId, startTime, duration, entryAnimation, svgContent }) =>
  ({ trackId, startTime, duration, entryAnimation, svgContent }));
const stickers = () => snapshot().stickerClips!.map(({ trackId, startTime, duration, imageUrl, name }) =>
  ({ trackId, startTime, duration, imageUrl, name }));
const placement = { trackId: "art", startTime: 0, duration: 5 };

it.each([
  ["shape.add", "Rectangle", { type: "rectangle" }, shapes],
  ["svg.add", "Import SVG File", { icon: "play" }, vectors],
  ["text.add", "Add Title", { text: "New Title", style: { fontSize: 96, fontWeight: 800, letterSpacing: -1 } }, titles],
  ["sticker.add", "Add Red Heart", { stickerId: "heart" }, stickers],
] as const)("%s matches Assets panel placement, content and history", async (name, label, args, read) => {
  render(<AssetsPanel />);
  if (name === "text.add") fireEvent.click(screen.getByRole("button", { name: "Text" }));
  else {
    fireEvent.keyDown(screen.getByRole("button", { name: "More media categories" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Graphics" }));
  }
  if (name === "svg.add") {
    const picker = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementationOnce(function(this: HTMLInputElement) {
      fireEvent.change(this, { target: { files: [{ name: "play.svg", text: async () => svg }] } });
    });
    fireEvent.click(screen.getByText(label));
    picker.mockRestore();
  } else {
    fireEvent.click(screen.getByRole("button", { name: label }));
  }
  await waitFor(() => expect(read()).toHaveLength(1));
  const manual = read();
  load();
  await compare(name, { ...placement, ...args }, read, manual);
});

it("shape.shader matches selecting a material on a rectangle", async () => {
  const create = () => store().createShapeClip("art", 1, "rectangle", 4)!.id;
  const id = create();
  render(<ShapeSection clipId={id} />);
  fireEvent.click(screen.getByText("Shader"));
  const manual = shapes();
  const shaderId = manual[0].style.fill.shader!.shaderId;
  expect(shaderId).toBeTruthy();
  load();
  await compare("shape.shader", { clipId: create(), shaderId }, shapes, manual);
});

it.each(["text.shader", "text.motion", "text.behind"] as const)("%s reproduces the title inspector", async name => {
  function create() {
    const id = title();
    if (name === "text.behind") store().updateTextBehindSubject(id, true);
    useUIStore.getState().select({ type: "text-clip", id, trackId: "art" });
    return id;
  }
  const clipId = create();
  const before = titles();
  if (name === "text.behind") render(<InspectorPanel />);
  if (name === "text.shader") render(<TextSection clipId={clipId} />);
  if (name === "text.motion") render(<TextAnimationSection clipId={clipId} />);
  const button = name === "text.behind" ? "Remove legacy text behind subject" :
    name === "text.shader" ? "Preview and select Glyph Dissolve" : "Preview and apply Wave";
  fireEvent.click(screen.getByRole("button", { name: button }));
  await waitFor(() => expect(titles()).not.toEqual(before));
  const manual = titles();
  load();
  await compare(name, { clipId: create(), ...(name === "text.shader" && { shaderId: "glyph-dissolve" }),
    ...(name === "text.motion" && { preset: "wave", inDuration: 0.5, outDuration: 0.5 }) }, titles, manual);
});

it("svg.animate matches changing the vector's entry animation", async () => {
  const create = () => store().importSVG(svg, "art", 0, 5)!.id;
  const id = create();
  render(<SVGSection clipId={id} />);
  fireEvent.click(screen.getByRole("combobox", { name: "Entry Animation" }));
  fireEvent.click((await screen.findAllByRole("option", { name: "Fade" }))[0]);
  const manual = vectors();
  expect(manual[0].entryAnimation?.type).toBe("fade");
  load();
  await compare("svg.animate", { clipId: create(), edge: "in", type: "fade", duration: 0.5 }, vectors, manual);
});

it("matches recipe creation, changing its title, and removing all generated graphics", async () => {
  const recipe = () => ({
    applied: store().getClip("a")!.metadata?.appliedTemplates?.map(({ templateId, controlValues }) =>
      ({ templateId, controlValues })) ?? [],
    text: titles().map(({ text, startTime, duration, style }) => ({ text, startTime, duration, style })),
    shapes: shapes().map(({ shapeType, startTime, duration, style }) => ({ shapeType, startTime, duration, style })),
  });
  const select = () => useUIStore.getState().select({ type: "clip", id: "a", trackId: "main" });
  select();
  render(<RecipesTab />);
  fireEvent.change(screen.getByRole("textbox", { name: "Search recipes" }), { target: { value: "Lower Third" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(recipe().applied).toHaveLength(1));
  const applied = recipe();
  cleanup();
  select();
  render(<InspectorPanel />);
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByDisplayValue("Open Reel"), { target: { value: "Dana" } });
  fireEvent.click(screen.getByRole("button", { name: "Update" }));
  await waitFor(() => expect(recipe().text.some(t => t.text === "Dana")).toBe(true));
  const updated = recipe();
  fireEvent.click(screen.getByRole("button", { name: "Remove recipe" }));
  expect(recipe()).toEqual({ applied: [], text: [], shapes: [] });
  load();
  select();
  await compare("recipe.apply", { clipId: "a", templateId: "branding-lower-third" }, recipe, applied);
  const applicationId = store().getClip("a")!.metadata!.appliedTemplates![0].applicationId;
  await compare("recipe.update", { clipId: "a", applicationId, overrides: { name: "Dana" } }, recipe, updated);
  await compare("recipe.remove", { clipId: "a", applicationId }, recipe, { applied: [], text: [], shapes: [] });
});
