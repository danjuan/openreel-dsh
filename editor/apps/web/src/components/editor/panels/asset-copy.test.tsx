import "../../../test/install-local-storage-mock";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  ColorGradingEngine, createClip, createTrack, EDITING_TEMPLATE_CATEGORIES, getBuiltInEditingTemplates, stickerLibrary,
} from "@openreel/core";
import { disposeEffectsBridge, getEffectsBridgeAsync } from "../../../bridges/effects-bridge";
import { createControls } from "../../../dsh/agent-controls";
import { editOperations } from "../../../dsh/edit-operations";
import { runOperation } from "../../../dsh/session";
import { assetLabel } from "../../../pi/asset-copy";
import { piEditorLocale, setPiEditorLocale } from "../../../pi/editor-copy-runtime";
import { BACKGROUND_PRESETS } from "../../../services/background-generator";
import { createEmptyProject } from "../../../stores/project/project-helpers";
import { useProjectStore } from "../../../stores/project-store";
import { useTimelineStore } from "../../../stores/timeline-store";
import { useUIStore } from "../../../stores/ui-store";
import { AssetsPanel, DEFAULT_TITLE_STYLE, TEXT_STYLE_PRESETS } from "../AssetsPanel";
import { StickerPickerPanel } from "../inspector/StickerPickerPanel";
import { RecipesTab } from "./RecipesTab";

const locale = piEditorLocale();
const store = useProjectStore.getState;
const titles = () => store().getFullProject().textClips!.map(({ text, style, duration, startTime, trackId }) =>
  ({ text, style, duration, startTime, trackId }));

function start() {
  cleanup();
  useUIStore.getState().clearSelection();
  useTimelineStore.setState({ playheadPosition: 0 });
  const project = createEmptyProject("Demo");
  const main = { ...createTrack("video"), id: "main" };
  main.clips.push({ ...createClip("video", "main", 0, 6), id: "clip" });
  project.timeline.tracks.push({ ...createTrack("video"), id: "art" }, main);
  project.mediaLibrary.items.push({
    id: "video", name: "Heading", type: "video", blob: new File(["x"], "video.mp4"),
    metadata: { duration: 6, width: 640, height: 360, channels: 2, sampleRate: 48000, frameRate: 30,
      codec: "h264", fileSize: 1, hasVideo: true, hasAudio: true },
    fileHandle: null, thumbnailUrl: null, waveformData: null,
  });
  store().loadProject(project);
}

beforeAll(async () => {
  // jsdom has no WebGL context. The title and graphic engines are real.
  const init = vi.spyOn(ColorGradingEngine.prototype, "initialize").mockImplementation(() => {});
  try { await getEffectsBridgeAsync(); } finally { init.mockRestore(); }
});
afterAll(disposeEffectsBridge);
beforeEach(() => {
  setPiEditorLocale("zh-CN");
  start();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setPiEditorLocale(locale);
});

it("covers every bundled name, description and default without altering tokens or English templates", () => {
  const original = getBuiltInEditingTemplates();
  const saved = structuredClone(original);
  const labels = [
    ...BACKGROUND_PRESETS, ...stickerLibrary.getAllEmojis(), ...stickerLibrary.getCategories(),
    ...stickerLibrary.getEmojiCategories(), ...EDITING_TEMPLATE_CATEGORIES, ...TEXT_STYLE_PRESETS,
  ];
  for (const { name } of labels) expect(assetLabel(name), name).toMatch(/\p{Script=Han}/u);
  const localized = store().getEditingTemplates();
  expect(localized).toHaveLength(43);
  for (const [i, item] of localized.entries()) {
    expect(item.id).toBe(original[i].id);
    expect(item.name, item.id).toMatch(/\p{Script=Han}/u);
    expect(item.description).not.toMatch(/[a-zA-Z]/);
    for (const control of item.controls ?? []) {
      expect(control.label).toMatch(/\p{Script=Han}/u);
      if (control.type === "text") expect(control.defaultValue).toMatch(/\p{Script=Han}/u);
    }
    for (const [index, overlay] of item.recipe.overlays.entries()) {
      if (overlay.type !== "text") continue;
      const initial = original[i].recipe.overlays[index];
      if (initial.type !== "text") throw new Error("Overlay type changed");
      const tokens = /\{[^}]+\}/g;
      expect(overlay.content.text.match(tokens)).toEqual(initial.content.text.match(tokens));
      expect(overlay.content.text.replace(tokens, "")).not.toMatch(/[a-zA-Z]/);
    }
  }
  setPiEditorLocale("en");
  expect(store().getEditingTemplates()).toEqual(saved);
  for (const { name } of labels) expect(assetLabel(name)).toBe(name);
});

function showTitles() {
  render(<div className="pi-draft-editor"><AssetsPanel /></div>);
  fireEvent.click(screen.getByRole("button", { name: "文字" }));
}

it("matches each localized preset's real button with its discovered Agent control and undo/redo", async () => {
  // jsdom has no layout. Supply visible rectangles, leaving the controls and handlers intact.
  const rect = new DOMRect(0, 0, 120, 48);
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([rect] as unknown as DOMRectList);
  if (!globalThis.PointerEvent) vi.stubGlobal("PointerEvent", MouseEvent);
  const controls = createControls();
  for (const preset of TEXT_STYLE_PRESETS) {
    start();
    showTitles();
    const label = assetLabel(preset.name);
    fireEvent.click(screen.getByRole("button", { name: label }));
    await waitFor(() => expect(titles()).toHaveLength(1));
    const manual = titles();
    expect(manual[0].text).toMatch(/\p{Script=Han}/u);
    expect(manual[0].text).toBe(assetLabel(preset.text));
    start();
    showTitles();
    const suggestion = controls.list().find(item => item.label === label);
    expect(suggestion?.disabled).toBe(false);
    await act(async () => { await controls.operations["control.click"].run({ ref: suggestion!.ref }); });
    expect(titles()).toEqual(manual);
    cleanup();
    await store().undo();
    expect(titles()).toEqual([]);
    await store().redo();
    expect(titles()).toEqual(manual);
  }
});

it("inserts a Chinese starter title and preserves explicit English titles", async () => {
  showTitles();
  // Vitest omits the Vite copy compiler for static JSX, so the control retains its source label.
  fireEvent.click(screen.getByRole("button", { name: "Add Title" }));
  await waitFor(() => expect(titles()[0]?.text).toBe("新建标题"));
  const manual = titles();
  const add = (text: string) => runOperation(() => editOperations["text.add"].run({
    trackId: "art", text, style: DEFAULT_TITLE_STYLE, duration: 5, startTime: 0,
  }));
  start();
  await add("新建标题");
  expect(titles()).toEqual(manual);
  await store().undo();
  await add("New Title");
  expect(titles()[0].text).toBe("New Title");
});

it("localizes recipe search and controls, preserves user input, and shares defaults with the Agent", async () => {
  useUIStore.getState().select({ type: "clip", id: "clip", trackId: "main" });
  render(<RecipesTab />);
  expect(screen.getByText("Heading")).toBeInTheDocument();
  expect(screen.getByText("6.0 秒 · 已应用 0 个剪辑方案")).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "品牌" })).toBeInTheDocument();
  const search = screen.getByRole("textbox", { name: "Search recipes" });
  for (const value of ["Lower Third", "姓名条"]) {
    fireEvent.change(search, { target: { value } });
    expect(screen.getByText("人物姓名条")).toBeInTheDocument();
  }
  fireEvent.click(screen.getByRole("button", { name: "Edit recipe controls" }));
  fireEvent.change(screen.getByDisplayValue("姓名"), { target: { value: "Heading" } });
  fireEvent.change(search, { target: { value: "Lower Third" } });
  act(() => setPiEditorLocale("en"));
  expect(screen.getByDisplayValue("Creator")).toBeInTheDocument();
  act(() => setPiEditorLocale("zh-CN"));
  expect(screen.getByDisplayValue("创作者")).toBeInTheDocument();
  expect(screen.getByDisplayValue("Heading")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(titles().map(t => t.text).sort()).toEqual(["Heading", "创作者"]));
  expect(screen.getByText("6.0 秒 · 已应用 1 个剪辑方案")).toBeInTheDocument();
  expect(screen.getByText("1 次")).toBeInTheDocument();
  const result = () => ({
    titles: titles().map(({ text, style }) => ({ text, style })),
    tracks: store().project.timeline.tracks.map(track => track.name),
    controls: store().getClip("clip")?.metadata?.appliedTemplates?.[0].controlValues,
  });
  const manual = result();
  expect(manual.tracks).toEqual(expect.arrayContaining(["方案文字", "方案图形"]));
  start();
  await runOperation(() => editOperations["recipe.apply"].run({
    templateId: "branding-lower-third", clipId: "clip", overrides: { name: "Heading" },
  }));
  expect(result()).toEqual(manual);
  await store().undo();
  expect(titles()).toEqual([]);
  setPiEditorLocale("en");
  await store().redo();
  expect(result()).toEqual(manual);
});

it("uses Chinese categories and search for built-in emojis without breaking English queries", () => {
  render(<StickerPickerPanel />);
  expect(screen.getByRole("button", { name: /手势/ })).toBeInTheDocument();
  const search = screen.getByRole("textbox", { name: "Search emojis" });
  for (const value of ["红心", "red heart"]) {
    fireEvent.change(search, { target: { value } });
    expect(screen.getByRole("button", { name: /红心/ })).toHaveTextContent("❤️");
  }
});
