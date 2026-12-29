import { useProjectStore } from "../stores/project-store";
import { getPlaybackBridge } from "../bridges/playback-bridge";
import { useTimelineStore } from "../stores/timeline-store";
import { useUIStore, type SelectionItem } from "../stores/ui-store";
import { useThemeStore } from "../stores/theme-store";
import { getTimelineSelectionItem } from "../utils/timeline-item-actions";
import { keyboardShortcuts } from "../services/keyboard-shortcuts";
import { PREVIEW_QUALITY_OPTIONS } from "../components/editor/preview/preview-resolution";
import { setTimelineLoop } from "../components/editor/timeline/timeline-loop";
import { usePreviewOptions } from "./preview-options";
import { flushSync } from "react-dom";
import { revealInspectorSection } from "../components/editor/inspector/reveal-section";
import { operation, number, seconds, string, pick, flag, track, type Args } from "./operation-schema";

const ui = useUIStore.getState;
const timeline = useTimelineStore.getState;
const store = useProjectStore.getState;
const view = (spec: Record<string, string>, fn: (data: Args) => void) => operation("view", spec, fn);
const enabled = (a: Args) => a.enabled as boolean;

// DSH mounts accordion sections, not the standalone editor's tab strip.
// Read their actual state, including changes made by hand in compact layout.
const sectionIds: Record<string, string[]> = {
  transform: ["transform", "crop", "alignment"],
  color: ["color-grading"],
  effects: ["video-effects", "particle-effects", "applied-effects", "motion-tracking", "pip", "masking",
    "green-screen", "nested-sequences", "adjustment-layers"],
  audio: ["clip-audio", "audio-effects", "background-noise-removal", "audio-ducking"],
  speed: ["speed", "speed-curves"],
  animate: ["keyframes", "transitions", "motion-presets", "motion-path", "emphasis-animation", "text-animation"],
  captions: ["auto-captions", "editable-captions"],
  style: ["text-properties", "shape-properties", "svg-properties"],
};
const panelTabs: Record<string, string> = { effects:"effects", colorGrading:"color", subtitles:"captions" };
function sections() {
  const list = document.querySelectorAll<HTMLElement>("#pi-inspector-pane [data-section-id]");
  return Array.from(list).flatMap(el => {
    const id = el.dataset.sectionId;
    const header = el.querySelector<HTMLElement>('[data-slot="toolcraft-panel-section-header"][aria-expanded]');
    if (!id || !/^[a-z0-9-]+$/.test(id) || !header) return [];
    const tab = Object.keys(sectionIds).find(k => sectionIds[k].includes(id));
    return [{ id, tab, header, expanded:header.getAttribute("aria-expanded") === "true" }];
  });
}
function sidePanel(name: "media" | "inspector", show: boolean) {
  const button = document.querySelector<HTMLButtonElement>('[data-pi-panel-toggle="'+name+'"]');
  if (!button) {
    if (!document.getElementById("pi-"+name+"-pane")) throw new Error("Editor panels are not mounted.");
    if (!show) throw new Error("Wide layout always shows both side panels. Toggle them in compact layout.");
    return;
  }
  if (button.getAttribute("aria-expanded") !== String(show)) flushSync(() => button.click());
  if (button.getAttribute("aria-expanded") !== String(show)) throw new Error("Panel could not be toggled.");
}
function setSection(ids: string[], show: boolean) {
  const list = sections();
  const item = ids.map(id => list.find(s => s.id === id)).find(Boolean);
  if (!item) throw new Error("Section unavailable for this selection. Inspect state for mounted sections.");
  if (show) {
    sidePanel("inspector", true);
    const pane = document.getElementById("pi-inspector-pane")!;
    flushSync(() => revealInspectorSection(pane,item.id));
  } else if (item.expanded) flushSync(() => item.header.click());
  if (sections().find(s => s.id === item.id)?.expanded !== show) throw new Error("Section did not change as requested.");
}
function workspaceState() {
  const list = sections();
  const visible = (name: string) => {
    const button = document.querySelector('[data-pi-panel-toggle="'+name+'"]');
    return button ? button.getAttribute("aria-expanded") === "true" : !!document.getElementById("pi-"+name+"-pane");
  };
  const inspector = visible("inspector");
  const opened = (tab: string) => inspector &&
    !!sectionIds[tab].map(id => list.find(s => s.id === id)).find(Boolean)?.expanded;
  return {
    layout:document.querySelector(".pi-editor-workspace")?.getAttribute("data-pi-layout"),
    panels: { mediaLibrary:{ visible:visible("media") }, inspector:{ visible:inspector },
      effects:{ visible:opened("effects") }, colorGrading:{ visible:opened("color") }, subtitles:{ visible:opened("captions") } },
    inspector:inspector ? list.find(item => item.header.contains(document.activeElement))?.tab : undefined,
    sections:list.map(({id,tab,expanded}) => ({id,tab,expanded})),
  };
}

function selection(id: string): SelectionItem {
  const p = store();
  if (p.getTrack(id)) return { type: "track", id };
  if (p.getMarker(id)) return { type: "marker", id };
  for (const row of p.project.timeline.tracks) {
    if (row.transitions?.some(t => t.id === id)) return { type: "transition", id, trackId: row.id };
  }
  if (p.getMotionInstance(id)) return { type: "motion-instance", id };
  const item = getTimelineSelectionItem(p, id);
  if (!item) throw new Error("Unknown timeline selection. Inspect items again.");
  return item;
}

export const viewOperations = {
  "selection.set": view({ ids: "ids" }, a => ui().selectMultiple((a.ids as string[]).map(selection))),
  "selection.clear": view({}, () => ui().clearSelection()),
  "preview.play": view({}, () => {
    if (timeline().playbackLockedReason) throw new Error("Preview playback is locked.");
    timeline().play();
  }),
  "preview.pause": view({}, () => timeline().pause()),
  "preview.stop": view({}, () => getPlaybackBridge().stop()),
  "preview.seek": view({ time: seconds }, a => timeline().seekTo(number(a, "time"))),
  "preview.rate": view({ rate: "number 0.1 4" }, a => timeline().setPlaybackRate(number(a, "rate"))),
  "preview.quality": view({ quality: "auto|full|half|quarter" }, a =>
    ui().setPlaybackQuality(pick(a.quality, PREVIEW_QUALITY_OPTIONS.map(v => v.value)))),
  "preview.grid": view(flag, a => usePreviewOptions.setState({ showCompositionGrid: enabled(a) })),
  "preview.margins": view(flag, a => usePreviewOptions.setState({ showSafeMargins: enabled(a) })),
  "preview.mute": view(flag, a => usePreviewOptions.setState({ isMuted: enabled(a) })),
  "preview.snap": view(flag, a => usePreviewOptions.setState({ canvasSnappingEnabled: enabled(a) })),
  "preview.zoom": view({ zoom: "number 0.5 2" }, a => usePreviewOptions.setState({ zoomLevel: number(a, "zoom") })),
  "timeline.zoom": view({ pixelsPerSecond: "number 10 500" }, a => timeline().setZoom(number(a, "pixelsPerSecond"))),
  "timeline.fit": view({}, () => timeline().zoomToFit(store().getTimelineDuration())),
  "timeline.scroll": view({ x: "number 0 100000000", y: "number 0 100000000" }, a => {
    timeline().setScrollX(number(a, "x"));
    timeline().setScrollY(number(a, "y"));
  }),
  "timeline.loop": view({ ...flag, start: seconds, end: seconds }, a => {
    const error = setTimelineLoop(enabled(a), number(a, "start"), number(a, "end"));
    if (error === "order") throw new Error("Loop end must follow its start.");
    if (error) throw new Error("Loop end must be within the timeline.");
  }),
  "timeline.trackHeight": view({ ...track, height: "integer 40 200" }, a => {
    if (!store().getTrack(string(a, "trackId"))) throw new Error("Track not found.");
    timeline().setTrackHeightById(string(a, "trackId"), number(a, "height"));
  }),
  "timeline.snap": view(flag, a => ui().setSnapEnabled(enabled(a))),
  "timeline.waveforms": view(flag, a => ui().setShowWaveforms(enabled(a))),
  "timeline.thumbnails": view(flag, a => ui().setShowThumbnails(enabled(a))),
  "timeline.autoScroll": view(flag, a => ui().setAutoScroll(enabled(a))),
  "timeline.maximize": view(flag, a => ui().setTimelineMaximized(enabled(a))),
  "workspace.theme": view({ mode: "light|dark|auto" }, a => useThemeStore.getState().setMode(pick(a.mode, ["light","dark","auto"]))),
  "workspace.panel": view({ panel: "mediaLibrary|inspector|effects|colorGrading|subtitles", ...flag }, a => {
    const panel = string(a,"panel");
    if (panel === "mediaLibrary" || panel === "inspector") sidePanel(panel === "mediaLibrary" ? "media" : panel, enabled(a));
    else setSection(sectionIds[panelTabs[panel]], enabled(a));
  }),
  "workspace.tab": view({ tab: "transform|color|effects|audio|speed|animate|captions|style" }, a =>
    setSection(sectionIds[string(a,"tab")], true)),
  "workspace.section": view({ id: "string", ...flag }, a => setSection([string(a,"id")], enabled(a))),
  "workspace.keyframes": view(flag, a => ui().setKeyframeEditorOpen(enabled(a))),
  "workspace.history": view({}, () => ui().openModal("history")),
  "workspace.close": view({}, () => ui().closeModal()),
  "shortcut": operation("control", { action: "string" }, a => keyboardShortcuts.invokeCommand(string(a, "action"))),
};

export function viewState() {
  const t = timeline(), u = ui();
  return {
    selection: u.selectedItems, playhead: t.playheadPosition, playback: t.playbackState,
    preview: { ...usePreviewOptions.getState(), quality: u.playbackQuality, rate: t.playbackRate },
    timeline: { zoom: t.pixelsPerSecond, x: t.scrollX, y: t.scrollY, loop: t.loopEnabled, trackHeights: t.trackHeights,
      loopStart: t.loopStart, loopEnd: t.loopEnd, snap: u.snapSettings, autoScroll: u.autoScroll,
      showWaveforms: u.showWaveforms, showThumbnails: u.showThumbnails, maximized: u.timelineMaximized },
    workspace: { theme: useThemeStore.getState().mode, ...workspaceState(), modal: u.activeModal, keyframes: u.keyframeEditorOpen },
  };
}
