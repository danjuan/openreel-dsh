import "../test/install-local-storage-mock";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createClip, createTrack } from "@openreel/core";
import { keyboardShortcuts } from "../services/keyboard-shortcuts";
import { createEmptyProject } from "../stores/project/project-helpers";
import { useProjectStore } from "../stores/project-store";
import { useThemeStore } from "../stores/theme-store";
import { useTimelineStore } from "../stores/timeline-store";
import { useUIStore } from "../stores/ui-store";
import { checkParams, type Args } from "./operation-schema";
import { usePreviewOptions } from "./preview-options";
import { viewOperations, viewState } from "./view-operations";
import { requireOperations } from "../test/agent-coverage";

const completed = requireOperations(viewOperations);

function run(name: keyof typeof viewOperations, params: Args = {}) {
  const op = viewOperations[name];
  checkParams(op.params, params);
  op.run(params);
  completed(name);
  return viewState();
}

const track = createTrack("video");
const clip = createClip("media", track.id, 0, 10);
track.clips.push(clip);
const timeline = useTimelineStore.getState;
const ui = useUIStore.getState;
const initial = useProjectStore.getState().project;
let baseline: string;

beforeEach(() => {
  const project = createEmptyProject("View");
  project.timeline.tracks.push(track);
  useProjectStore.setState({ project });
  baseline = JSON.stringify(project);
});

afterEach(() => {
  document.body.replaceChildren();
  const actual = JSON.stringify(useProjectStore.getState().project);
  useProjectStore.setState({ project: initial });
  useTimelineStore.setState(useTimelineStore.getInitialState(), true);
  useUIStore.setState(useUIStore.getInitialState(), true);
  usePreviewOptions.setState(usePreviewOptions.getInitialState(), true);
  keyboardShortcuts.stopListening();
  expect(actual).toBe(baseline);
});

it("selection.set resolves only current track and clip identities, atomically", () => {
  const selected = run("selection.set", { ids: [track.id, clip.id] }).selection;
  expect(selected).toEqual([{ type: "track", id: track.id }, { type: "clip", trackId: track.id, id: clip.id }]);
  expect(() => run("selection.set", { ids: [clip.id, "unknown"] })).toThrow();
  expect(ui().selectedItems).toEqual(selected);
});

it("selection.clear removes both the current selection and its anchor", () => {
  ui().selectMultiple([{ id: track.id, type: "track" }]);
  expect(run("selection.clear").selection).toEqual([]);
  expect(ui().lastSelectedItem).toBeNull();
});

it("preview.play respects the editor playback lock", () => {
  timeline().lockPlayback("Rendering");
  expect(() => run("preview.play")).toThrow(/locked/);
  expect(timeline().playbackState).not.toBe("playing");
  timeline().unlockPlayback();
  expect(run("preview.play").playback).toBe("playing");
});

it("preview.pause retains the current playhead", () => {
  timeline().seekTo(2);
  timeline().play();
  expect(run("preview.pause")).toMatchObject({ playback: "paused", playhead: 2 });
});

it("preview.stop stops active playback", () => {
  timeline().seekTo(2);
  timeline().play();
  expect(run("preview.stop")).toMatchObject({ playback: "stopped", playhead: 0 });
});

it("preview.seek rejects negative and non-finite times", () => {
  expect(run("preview.seek", { time: 2.25 }).playhead).toBe(2.25);
  for (const time of [-1, Infinity, NaN]) expect(() => run("preview.seek", { time })).toThrow();
  expect(timeline().playheadPosition).toBe(2.25);
});

it("preview.rate updates actual playback speed", () => {
  expect(run("preview.rate", { rate: 1.5 }).preview.rate).toBe(1.5);
  expect(timeline().playbackRate).toBe(1.5);
});

it("preview.quality validates the editor quality choices", () => {
  expect(run("preview.quality", { quality: "quarter" }).preview.quality).toBe("quarter");
  expect(() => run("preview.quality", { quality: "8k" })).toThrow();
});

it("preview.grid enables composition guides", () => {
  expect(run("preview.grid", { enabled: true }).preview.showCompositionGrid).toBe(true);
  expect(usePreviewOptions.getState().showCompositionGrid).toBe(true);
});

it("preview.margins enables title-safe margins", () => {
  expect(run("preview.margins", { enabled: true }).preview.showSafeMargins).toBe(true);
});

it("preview.mute changes preview monitoring only", () => {
  expect(run("preview.mute", { enabled: true }).preview.isMuted).toBe(true);
});

it("preview.snap controls canvas snapping independently", () => {
  const snap = ui().snapSettings.enabled;
  expect(run("preview.snap", { enabled: false }).preview.canvasSnappingEnabled).toBe(false);
  expect(ui().snapSettings.enabled).toBe(snap);
});

it("preview.zoom enforces viewport limits", () => {
  expect(run("preview.zoom", { zoom: 1.75 }).preview.zoomLevel).toBe(1.75);
  expect(() => run("preview.zoom", { zoom: 3 })).toThrow();
});

it("timeline.zoom sets pixels per second", () => {
  expect(run("timeline.zoom", { pixelsPerSecond: 137 }).timeline.zoom).toBe(137);
});

it("timeline.fit fits the actual ten-second project and restores its origin", () => {
  useTimelineStore.setState({ viewportWidth: 900, scrollX: 123 });
  expect(run("timeline.fit").timeline).toMatchObject({ zoom: 80, x: 0 });
});

it("timeline.scroll positions both axes", () => {
  expect(run("timeline.scroll", { x: 75, y: 120 }).timeline).toMatchObject({ x: 75, y: 120 });
});

it("timeline.loop rejects reversed ranges without changing the last loop", () => {
  expect(run("timeline.loop", { enabled: true, start: 2, end: 6 }).timeline)
    .toMatchObject({ loop: true, loopStart: 2, loopEnd: 6 });
  expect(() => run("timeline.loop", { enabled: false, start: 7, end: 1 })).toThrow(/end/);
  expect(() => run("timeline.loop", { enabled:true,start:7,end:11 })).toThrow(/within/);
  expect(() => run("timeline.loop", { enabled:true,start:10,end:14 })).toThrow(/within/);
  expect(viewState().timeline).toMatchObject({loopStart:2,loopEnd:6});
  expect(timeline().loopEnabled).toBe(true);
});

it("timeline.trackHeight changes one existing track only", () => {
  run("timeline.trackHeight", { trackId: track.id, height: 113 });
  expect(timeline().getTrackHeight(track.id)).toBe(113);
  expect(() => run("timeline.trackHeight", { trackId: "missing", height: 120 })).toThrow(/Track/);
});

it("timeline.snap toggles magnetic editing", () => {
  const enabled = !ui().snapSettings.enabled;
  expect(run("timeline.snap", { enabled }).timeline.snap.enabled).toBe(enabled);
});

it("timeline.waveforms hides the waveform layer", () => {
  expect(run("timeline.waveforms", { enabled: false }).timeline.showWaveforms).toBe(false);
});

it("timeline.thumbnails hides preview thumbnails", () => {
  expect(run("timeline.thumbnails", { enabled: false }).timeline.showThumbnails).toBe(false);
});

it("timeline.autoScroll changes following behavior", () => {
  const enabled = !ui().autoScroll;
  expect(run("timeline.autoScroll", { enabled }).timeline.autoScroll).toBe(enabled);
});

it("timeline.maximize expands the timeline", () => {
  expect(run("timeline.maximize", { enabled: true }).timeline.maximized).toBe(true);
});

it("workspace.theme updates the document and the active preference", () => {
  const previous = useThemeStore.getState().mode;
  try {
    const mode = previous === "light" ? "dark" : "light";
    expect(run("workspace.theme", { mode }).workspace.theme).toBe(mode);
    expect(document.documentElement.dataset.theme).toBe(mode);
  } finally {
    useThemeStore.getState().setMode(previous);
  }
});

function mountInspector() {
  document.body.innerHTML = `
    <button data-pi-panel-toggle="inspector" aria-expanded="false"></button>
    <div id="pi-inspector-pane"><section data-section-id="auto-captions">
      <button data-slot="toolcraft-panel-section-header" aria-expanded="false"></button>
    </section></div>`;
  const buttons = document.querySelectorAll("button");
  for (const button of buttons) button.onclick = () =>
    button.setAttribute("aria-expanded",String(button.getAttribute("aria-expanded") !== "true"));
  document.querySelector("section")!.scrollIntoView = () => {};
  return { toggle:buttons[0], header:buttons[1] };
}

it("workspace.panel follows both the user's compact layout switch and the mounted caption panel", () => {
  const { toggle,header } = mountInspector();
  expect(run("workspace.panel", { panel:"inspector",enabled:true }).workspace.panels.inspector.visible).toBe(true);
  toggle.click();
  expect(viewState().workspace.panels.inspector.visible).toBe(false);
  expect(run("workspace.panel", { panel:"subtitles",enabled:true }).workspace.panels.subtitles.visible).toBe(true);
  expect(header.getAttribute("aria-expanded")).toBe("true");
  expect(() => run("workspace.panel", { panel:"settings",enabled:true })).toThrow();
  toggle.remove();
  expect(() => run("workspace.panel", { panel:"inspector",enabled:false })).toThrow(/Wide layout/);
});

it("workspace.tab expands and focuses an available section and rejects absent sections", () => {
  const { toggle,header } = mountInspector();
  expect(run("workspace.tab", { tab: "captions" }).workspace.inspector).toBe("captions");
  expect(document.activeElement).toBe(header);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(header.getAttribute("aria-expanded")).toBe("true");
  expect(() => run("workspace.tab", { tab:"audio" })).toThrow(/selection/);
});

it("workspace.section accepts only IDs discovered on this selection and reads manual changes", () => {
  const { header } = mountInspector();
  const params = { id:"auto-captions",enabled:true };
  const state = run("workspace.section",params);
  expect(state.workspace.sections).toEqual([{id:params.id,tab:"captions",expanded:true}]);
  header.click();
  expect(viewState().workspace.sections[0].expanded).toBe(false);
  run("workspace.section",params);
  run("workspace.section",{...params,enabled:false});
  expect(header.getAttribute("aria-expanded")).toBe("false");
  expect(() => run("workspace.section",{ ...params,id:'"] button' })).toThrow(/selection/);
});

it("workspace.keyframes opens the keyframe editor", () => {
  expect(run("workspace.keyframes", { enabled: true }).workspace.keyframes).toBe(true);
});

it("workspace.history opens the history dialog", () => {
  expect(run("workspace.history").workspace.modal).toBe("history");
});

it("workspace.close closes an open modal", () => {
  ui().openModal("history");
  expect(run("workspace.close").workspace.modal).toBeNull();
});

it("shortcut requires an enabled, mounted keyboard handler", () => {
  const action = "playback.playPause";
  const unregister = keyboardShortcuts.registerHandler(action, () => timeline().togglePlayback());
  try {
    keyboardShortcuts.startListening();
    expect(run("shortcut", { action }).playback).toBe("playing");
    expect(() => run("shortcut", { action: "not.a.shortcut" })).toThrow(/unavailable/);
  } finally {
    unregister();
  }
  expect(() => run("shortcut", { action })).toThrow(/unavailable/);
});
