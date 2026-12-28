import "../../test/install-local-storage-mock";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createClip, createTrack, type Clip } from "@openreel/core";
import { useEngineStore } from "../../stores/engine-store";
import { createEmptyProject } from "../../stores/project/project-helpers";
import { useProjectStore } from "../../stores/project-store";
import { useUIStore } from "../../stores/ui-store";
import { EditorInterface } from "./EditorInterface";

vi.mock("../../bridges/playback-bridge");
vi.mock("../../bridges/media-bridge");
vi.mock("../../bridges/render-bridge");
vi.mock("../../bridges/effects-bridge");
vi.mock("../../bridges/transition-bridge");
vi.mock("../../hooks/useKeyboardShortcuts", () => ({ useKeyboardShortcuts: () => ({}) }));
vi.mock("./Toolbar", () => ({ Toolbar: () => null }));
vi.mock("./EditorActionRail", () => ({ EditorActionRail: () => null }));
vi.mock("./AssetsPanel", () => ({ AssetsPanel: () => null }));
vi.mock("./Preview", () => ({ Preview: () => null }));
vi.mock("./InspectorPanel", () => ({ InspectorPanel: () => null }));
vi.mock("./Timeline", () => ({ Timeline: () => null }));
vi.mock("./KeyboardShortcutsOverlay", () => ({ KeyboardShortcutsOverlay: () => null }));
vi.mock("./tour", () => ({ SpotlightTour: () => null }));

const draft = { dirty: false, busy: false, revision: 0, pickFiles: vi.fn(), save: vi.fn(), reload: vi.fn() };

beforeEach(() => {
  useEngineStore.setState({ initialized: true, initializing: false });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useEngineStore.setState({ initialized: false });
  useUIStore.getState().clearSelection();
  useUIStore.setState({ keyframeEditorOpen: false });
  useProjectStore.setState({ project: createEmptyProject("Reset") });
});

it("connects compact workspace controls to the panes and expands only the current one", async () => {
  render(<EditorInterface draft={draft} />);
  const media = await screen.findByRole("button", { name: "Media", expanded: false });
  const properties = screen.getByRole("button", { name: "Properties", expanded: false });
  for (const button of [media, properties]) {
    expect(document.getElementById(button.getAttribute("aria-controls")!)).toBeInTheDocument();
    expect(button.tabIndex).toBe(0);
  }
  fireEvent.click(media);
  expect(media).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(properties);
  expect(media).toHaveAttribute("aria-expanded", "false");
  expect(properties).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(properties);
  expect(properties).toHaveAttribute("aria-expanded", "false");
});

it("edits only the newly selected clip when the timeline has not changed", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const project = createEmptyProject("Selection");
  const track = createTrack("video");
  const clips: Clip[] = ["a", "b"].map((id, index) => ({
    ...createClip("source", track.id), id, startTime: index * 5, duration: 5, outPoint: 5,
    keyframes: [{ id, property: index ? "rotation" : "opacity", time: index + 1, value: 1, easing: "linear" }],
  }));
  const tracks = [{ ...track, clips }];
  useProjectStore.setState({ project: { ...project, timeline: { ...project.timeline, tracks } } });
  useUIStore.setState({ keyframeEditorOpen: true });
  useUIStore.getState().select({ type: "clip", id: "a", trackId: track.id });
  render(<EditorInterface draft={draft} />);
  fireEvent.click(await screen.findByText("1.000s"));
  expect(screen.getByRole("button", { name: "Delete" })).toBeEnabled();

  act(() => useUIStore.getState().select({ type: "clip", id: "b", trackId: track.id }));
  expect(screen.queryByText("1.000s")).toBeNull();
  expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
  fireEvent.click(screen.getByText("2.000s"));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  expect(useProjectStore.getState().getClip("a")?.keyframes).toHaveLength(1);
  expect(useProjectStore.getState().getClip("b")?.keyframes).toHaveLength(0);
  act(() => useUIStore.getState().clearSelection());
  expect(screen.getByText("Select a clip with keyframes to edit")).toBeInTheDocument();
});
