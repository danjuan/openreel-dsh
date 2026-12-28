import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_CHROMA_KEY_SETTINGS, type Clip } from "@openreel/core";
import { serializeDraft } from "../../../dsh/draft";
import { useEngineStore } from "../../../stores/engine-store";
import { useProjectStore } from "../../../stores/project-store";
import { createEmptyProject } from "../../../stores/project/project-helpers";
import { getAnimatedTransform } from "../preview/canvas-renderers";
import { GreenScreenSection } from "./GreenScreenSection";
import { MotionPathSection } from "./MotionPathSection";

const store = useProjectStore.getState;
const clip = () => store().getFullProject().timeline.tracks[0].clips[0];
const click = (element: Element) => act(async () => { fireEvent.click(element); });

beforeEach(() => {
  const project = createEmptyProject("Effects");
  const item: Clip = {
    id: "clip", trackId: "track", mediaId: "media", startTime: 0,
    duration: 6, inPoint: 0, outPoint: 6, volume: 1, effects: [], audioEffects: [],
    keyframes: [{ id: "opacity", time: 0, property: "opacity", value: 0.7, easing: "linear" }],
    transform: {
      position: { x: 10, y: 20 }, scale: { x: 1, y: 1 },
      rotation: 0, anchor: { x: 0.5, y: 0.5 }, opacity: 1,
    },
  };
  store().loadProject({
    ...project,
    timeline: {
      ...project.timeline,
      tracks: [{
        id: "track", type: "video", name: "Track", clips: [item], transitions: [],
        hidden: false, locked: false, muted: false, solo: false,
      }],
    },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("persists the path without overwriting other keyframes and undoes one step at a time", async () => {
  render(<MotionPathSection clipId="clip" />);
  const base = serializeDraft(store().getFullProject());
  await click(screen.getByLabelText("Enable motion path"));
  await click(screen.getByLabelText("Add point"));
  expect(serializeDraft(store().getFullProject())).not.toEqual(base);
  expect(clip().transform.motionPath?.points.map(p => p.time)).toEqual([0, 0.5, 1]);
  expect(clip().keyframes[0].id).toBe("opacity");
  await act(async () => { await store().undo(); });
  expect(clip().transform.motionPath?.points).toHaveLength(2);
  await act(async () => { await store().undo(); });
  expect(clip().transform.motionPath).toBeUndefined();
  await act(async () => { await store().redo(); await store().redo(); });
  const saved = structuredClone(store().getFullProject());
  await click(screen.getByLabelText("Clear path"));
  expect(clip().transform.motionPath).toBeUndefined();
  act(() => store().loadProject(saved));
  expect(screen.getByText("3 points")).toBeTruthy();
  const { transform, keyframes, duration } = clip();
  const result = getAnimatedTransform(transform, keyframes, 3, duration);
  expect(result.position).toEqual({ x: 110, y: 20 });
  expect(result.opacity).toBeCloseTo(0.7);
});

it("commits enable, preset, reset and disable as separate reversible chroma-key edits", async () => {
  const engine = await useEngineStore.getState().getChromaKeyEngine();
  const spy = vi.spyOn(store(), "executeAction");
  await act(async () => { render(<GreenScreenSection clipId="clip" />); });
  await click(screen.getByRole("button", { name: "Enable Green Screen" }));
  expect(clip().chromaKey).toEqual({ ...DEFAULT_CHROMA_KEY_SETTINGS, enabled: true });
  await click(screen.getByText("Blue"));
  expect(spy).toHaveBeenCalledTimes(2);
  expect(clip().chromaKey?.keyColor.b).toBe(1);
  const saved = structuredClone(store().getFullProject());
  await click(screen.getByRole("button", { name: "Reset to Defaults" }));
  expect(clip().chromaKey?.keyColor.g).toBe(1);
  await act(async () => { await store().undo(); });
  expect(clip().chromaKey?.keyColor.b).toBe(1);
  await click(screen.getByRole("button", { name: "Disable chroma key" }));
  expect(clip().chromaKey?.enabled).toBe(false);
  expect(engine.getSettings("clip")).toEqual(clip().chromaKey);
  await act(async () => { await store().undo(); });
  expect(clip().chromaKey?.enabled).toBe(true);
  await act(async () => { await store().redo(); });
  expect(clip().chromaKey?.enabled).toBe(false);
  act(() => store().loadProject(saved));
  expect(screen.getByRole("button", { name: "Disable chroma key" })).toBeTruthy();
  expect(engine.getSettings("clip")).toEqual(clip().chromaKey);
  expect(clip().effects).toEqual([]);
});

it("groups only changes to the same chroma-key slider, preserving the preceding toggle", async () => {
  render(<GreenScreenSection clipId="clip" />);
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  await click(screen.getByRole("button", { name: "Enable Green Screen" }));
  const [tolerance, softness] = screen.getAllByRole("slider");
  const increase = async (slider: HTMLElement) => {
    now += 5;
    await act(async () => { fireEvent.keyDown(slider, { key: "ArrowRight" }); });
  };
  await increase(tolerance);
  await increase(tolerance);
  await increase(softness);
  expect(clip().chromaKey?.tolerance).toBeCloseTo(DEFAULT_CHROMA_KEY_SETTINGS.tolerance + 0.02);
  expect(clip().chromaKey?.edgeSoftness).toBeCloseTo(DEFAULT_CHROMA_KEY_SETTINGS.edgeSoftness + 0.01);
  await act(async () => { await store().undo(); });
  expect(clip().chromaKey?.edgeSoftness).toBe(DEFAULT_CHROMA_KEY_SETTINGS.edgeSoftness);
  expect(clip().chromaKey?.tolerance).toBeCloseTo(DEFAULT_CHROMA_KEY_SETTINGS.tolerance + 0.02);
  await act(async () => { await store().undo(); });
  expect(clip().chromaKey).toEqual({ ...DEFAULT_CHROMA_KEY_SETTINGS, enabled: true });
});
