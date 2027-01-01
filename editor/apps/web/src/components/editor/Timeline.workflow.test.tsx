import "../../test/install-local-storage-mock";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createClip, createTrack } from "@openreel/core";
import { createEmptyProject } from "../../stores/project/project-helpers";
import { useProjectStore } from "../../stores/project-store";
import { useUIStore } from "../../stores/ui-store";
import { useTimelineStore } from "../../stores/timeline-store";
import { viewOperations } from "../../dsh/view-operations";
import { setPiEditorLocale } from "../../pi/editor-copy-runtime";
import { Timeline } from "./Timeline";

const store = useProjectStore.getState;
const initialUI = useUIStore.getState();
const initialTimeline = useTimelineStore.getState();

afterEach(() => {
  cleanup();
  setPiEditorLocale("zh-CN");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  store().createNewProject();
  useUIStore.setState(initialUI);
  useTimelineStore.setState(initialTimeline);
});

it("reflects agent thumbnail, waveform and maximize controls in the visible timeline", () => {
  const project = createEmptyProject();
  for (const type of ["audio", "video", "image"] as const) {
    const track = createTrack(type);
    track.clips.push(createClip(type, track.id, 0, 4));
    project.timeline.tracks.push(track);
    project.mediaLibrary.items.push({
      id: type, type, name: type, fileHandle: null, blob: null,
      thumbnailUrl: type === "audio" ? null : "thumb.png",
      waveformData: type === "audio" ? new Float32Array([0.6, 0.8]) : null,
      metadata: { duration: 4, width: 320, height: 180, channels: 2, sampleRate: 48000, frameRate: 30, codec: "h264", fileSize: 1 },
    });
  }
  store().loadProject(project);
  render(<Timeline />);
  const clip = (type: string) => screen.getByLabelText("Select clip " + type);
  const video = () => clip("video").querySelector('[style*="thumb.png"]');
  const photo = () => clip("image").querySelector("img");
  const waveform = () => clip("audio").querySelector("svg rect");
  expect(video()).toBeInTheDocument();
  expect(photo()).toBeInTheDocument();
  expect(Number(waveform()?.getAttribute("height"))).toBeGreaterThan(0);
  act(() => { viewOperations["timeline.thumbnails"].run({ enabled: false }); });
  expect(video()).toBeNull();
  expect(photo()).toBeNull();
  expect(waveform()).toBeInTheDocument();
  act(() => {
    viewOperations["timeline.waveforms"].run({ enabled: false });
    viewOperations["timeline.thumbnails"].run({ enabled: true });
    viewOperations["timeline.maximize"].run({ enabled: true });
  });
  expect(waveform()).toBeNull();
  expect(video()).toBeInTheDocument();
  expect(photo()).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText("Restore layout"));
  expect(screen.getByLabelText("Maximize timeline (more room)")).toBeInTheDocument();
});

it("moves the lanes and headers together and follows playback only when enabled", () => {
  const project = createEmptyProject();
  const track = createTrack("video");
  track.clips.push(createClip("first", track.id, 0, 30));
  project.timeline.tracks.push(track);
  store().loadProject(project);
  render(<Timeline />);
  const lanes = screen.getByTestId("timeline-tracks-scroll");
  const headers = screen.getByTestId("timeline-track-headers-scroll");
  act(() => { viewOperations["timeline.scroll"].run({ x: 200, y: 90 }); });
  expect([lanes.scrollLeft, lanes.scrollTop, headers.scrollTop]).toEqual([200, 90, 90]);
  fireEvent.scroll(lanes, { target: { scrollLeft: 130, scrollTop: 60 } });
  expect(useTimelineStore.getState()).toMatchObject({ scrollX: 130, scrollY: 60 });
  expect(headers.scrollTop).toBe(60);
  act(() => {
    viewOperations["timeline.autoScroll"].run({ enabled: false });
    useTimelineStore.setState({ viewportWidth: 480, pixelsPerSecond: 100, playbackState: "playing", playheadPosition: 10 });
  });
  expect(lanes.scrollLeft).toBe(130);
  act(() => { viewOperations["timeline.autoScroll"].run({ enabled: true }); });
  expect(lanes.scrollLeft).toBeGreaterThan(800);
});

it.each([["en", "Rectangle"], ["zh-CN", "矩形"]])(
  "renders text and graphics edits, undo and redo even within a single timestamp in %s", async (locale, shape) => {
  setPiEditorLocale(locale);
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
  expect(screen.getByLabelText(`Select ${shape} clip`)).toBeInTheDocument();
  await act(async () => { await store().undo(); });
  expect(screen.queryByLabelText(`Select ${shape} clip`)).toBeNull();
  await act(async () => { await store().redo(); });
  expect(screen.getByLabelText(`Select ${shape} clip`)).toBeInTheDocument();
});

it("commits one edge trim with its source range and linked cues, even after dragging back over a cue", async () => {
  const project = createEmptyProject();
  const track = createTrack("video");
  const clip = createClip("take", track.id, 0, 4);
  track.clips.push(clip);
  project.timeline.tracks.push(track);
  project.mediaLibrary.items.push({
    id: "take", type: "video", name: "take.mp4", fileHandle: null, blob: null,
    thumbnailUrl: null, waveformData: null,
    metadata: { duration: 4, width: 320, height: 180, channels: 2, sampleRate: 48000, frameRate: 30, codec: "h264", fileSize: 1 },
  });
  store().loadProject(project);
  store().prepareCloudCaptions(clip.id, [
    { text: "Speech", startTime: 1, endTime: 3 },
    { text: "End", startTime: 3.5, endTime: 4 },
  ])!.apply();
  const before = store().getAllTextClips();
  useTimelineStore.setState({ pixelsPerSecond: 100 });
  render(<Timeline />);
  const trim = (edge: number, from: number, to: number) => {
    const element = screen.getByLabelText("Select clip take.mp4");
    fireEvent.mouseDown(element.querySelectorAll(".cursor-ew-resize")[edge], { clientX: from, button: 0 });
    fireEvent.mouseMove(window, { clientX: 50 });
    fireEvent.mouseMove(window, { clientX: to });
    fireEvent.mouseUp(window, { clientX: to });
  };
  trim(1, 400, 200);
  expect(store().getClip(clip.id)).toMatchObject({ duration: 2, inPoint: 0, outPoint: 2 });
  expect(store().getAllTextClips()).toMatchObject([{ startTime: 1, duration: 1 }]);
  await act(async () => { await store().undo(); });
  expect(store().getClip(clip.id)).toMatchObject({ duration: 4, outPoint: 4 });
  expect(store().getAllTextClips()).toEqual(before);
  await act(async () => { await store().redo(); });
  expect(store().getAllTextClips()).toMatchObject([{ startTime: 1, duration: 1 }]);
  trim(0, 0, 150);
  expect(store().getClip(clip.id)).toMatchObject({ startTime: 1.5, duration: 0.5, inPoint: 1.5, outPoint: 2 });
  expect(store().getAllTextClips()).toMatchObject([{ startTime: 1.5, duration: 0.5 }]);
  await act(async () => { await store().undo(); });
  await act(async () => { await store().lockTrack(before[0].trackId, true); });
  trim(1, 200, 100);
  expect(store().getClip(clip.id)).toMatchObject({ startTime: 0, duration: 2, inPoint: 0, outPoint: 2 });
  expect(store().getAllTextClips()).toMatchObject([{ startTime: 1, duration: 1 }]);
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
