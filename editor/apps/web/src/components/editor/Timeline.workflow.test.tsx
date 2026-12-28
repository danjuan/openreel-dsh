import "../../test/install-local-storage-mock";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createClip, createTrack } from "@openreel/core";
import { createEmptyProject } from "../../stores/project/project-helpers";
import { useProjectStore } from "../../stores/project-store";
import { useUIStore } from "../../stores/ui-store";
import { useTimelineStore } from "../../stores/timeline-store";
import { Timeline } from "./Timeline";

const store = useProjectStore.getState;
const initialUI = useUIStore.getState();
const initialTimeline = useTimelineStore.getState();

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  store().createNewProject();
  useUIStore.setState(initialUI);
  useTimelineStore.setState(initialTimeline);
});

it("renders text and graphics edits, undo and redo even within a single timestamp", async () => {
  vi.spyOn(Date, "now").mockReturnValue(42);
  const project = createEmptyProject();
  const text = createTrack("video", "Text");
  const shapes = createTrack("video", "Shapes");
  project.timeline.tracks.push(text, shapes);
  store().loadProject(project);
  render(<Timeline />);
  act(() => {
    store().createTextClip(text.id, 0, "Caption A");
    store().createShapeClip(shapes.id, 2, "rectangle");
  });
  expect(screen.getByLabelText("Select text clip Caption A")).toBeInTheDocument();
  expect(screen.getByLabelText("Select Rectangle clip")).toBeInTheDocument();
  await act(async () => { await store().undo(); });
  expect(screen.queryByLabelText("Select Rectangle clip")).toBeNull();
  await act(async () => { await store().redo(); });
  expect(screen.getByLabelText("Select Rectangle clip")).toBeInTheDocument();
});

it("keeps multi-drag offsets and one undo group across intermediate project updates", async () => {
  const project = createEmptyProject();
  const track = createTrack("video", "Cuts");
  const first = createClip("first", track.id, 1, 1);
  const second = createClip("second", track.id, 7, 1);
  track.clips.push(first, second);
  project.timeline.tracks.push(track);
  store().loadProject(project);
  useTimelineStore.setState({ pixelsPerSecond: 100 });
  useUIStore.setState({ snapSettings: { ...initialUI.snapSettings, enabled: false } });
  useUIStore.getState().selectMultiple([
    { id: first.id, type: "clip" }, { id: second.id, type: "clip" },
  ]);
  const starts = () => [first, second].map(c => store().getClip(c.id)?.startTime);
  const frames = new Map<number, FrameRequestCallback>();
  let nextId = 0;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    frames.set(++nextId, cb);
    return nextId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const flush = () => act(async () => {
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach(cb => cb(performance.now()));
  });
  render(<Timeline />);
  const firstElement = screen.getByLabelText("Select clip first");
  fireEvent.mouseDown(firstElement, { clientX: 110, clientY: 10, button: 0 });
  fireEvent.mouseMove(window, { clientX: 120, clientY: 10 });
  fireEvent.mouseMove(window, { clientX: 210, clientY: 10 });
  await flush();
  expect(starts()).toEqual([2, 8]);
  act(() => useTimelineStore.getState().setZoom(150));
  fireEvent.mouseMove(window, { clientX: 460, clientY: 10 });
  await act(async () => { fireEvent.mouseUp(window, { clientX: 460, clientY: 10 }); });
  expect(starts()).toEqual([3, 9]);
  await act(async () => { await store().undo(); });
  expect(starts()).toEqual([1, 7]);
});

it("updates the split boundary but reads the latest playhead inside a clip on click", async () => {
  const project = createEmptyProject();
  const track = createTrack("video", "Cuts");
  const first = createClip("first", track.id, 1, 4);
  track.clips.push(first);
  project.timeline.tracks.push(track);
  store().loadProject(project);
  useUIStore.getState().selectMultiple([{ id: first.id, type: "clip" }]);
  render(<Timeline />);
  const split = () => screen.getByLabelText("Split (S)");
  act(() => useTimelineStore.getState().setPlayheadPosition(1));
  expect(split()).toBeDisabled();
  act(() => useTimelineStore.getState().setPlayheadPosition(2));
  expect(split()).toBeEnabled();
  act(() => useTimelineStore.getState().setPlayheadPosition(3.5));
  const call = vi.spyOn(store(), "splitClip");
  await act(async () => { fireEvent.click(split()); });
  expect(call).toHaveBeenCalledWith(first.id, 3.5);
});
