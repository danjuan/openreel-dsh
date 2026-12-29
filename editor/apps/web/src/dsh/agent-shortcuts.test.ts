import "../test/install-local-storage-mock";
import { act, fireEvent, renderHook } from "@testing-library/react";
import { afterAll, beforeAll, it, expect, vi } from "vitest";
import { ColorGradingEngine, createTrack, createClip } from "@openreel/core";
import { disposeEffectsBridge, getEffectsBridgeAsync } from "../bridges/effects-bridge";
import { useKeyboardShortcuts } from "../hooks/useKeyboardShortcuts";
import { keyboardShortcuts } from "../services/keyboard-shortcuts";
import { useProjectStore } from "../stores/project-store";
import { createEmptyProject } from "../stores/project/project-helpers";
import { useUIStore } from "../stores/ui-store";
import { useTimelineStore } from "../stores/timeline-store";
import { viewOperations } from "./view-operations";

const store = useProjectStore.getState;
const forceSave = store().forceSave;
beforeAll(async () => {
  vi.spyOn(ColorGradingEngine.prototype,"initialize").mockImplementation(()=>{});
  await getEffectsBridgeAsync();
});
afterAll(() => {
  useProjectStore.setState({ forceSave });
  disposeEffectsBridge();
  vi.restoreAllMocks();
});

// Run the registered keyboard handler from a fresh draft twice. Compare
// observable results, ignoring only generated IDs and wall-clock stamps.
async function perform(action:string, keys:string, viaTool:boolean) {
  const project = createEmptyProject("Shortcuts");
  const track = { ...createTrack("video"),id:"v" };
  for (const [i,id] of ["a","b"].entries()) {
    track.clips.push({ ...createClip("sample",track.id,i*5,5),id });
  }
  project.timeline.tracks.push(track);
  project.mediaLibrary.items.push({
    id:"sample",name:"Sample.mp4",type:"video",blob:new File(["test"],"Sample.mp4"),
    metadata:{duration:20,width:640,height:360,channels:2,sampleRate:48000,frameRate:30,codec:"h264",fileSize:4},
    fileHandle:null,thumbnailUrl:null,waveformData:null,
  });
  store().loadProject(project);
  const save = vi.fn(async()=>{});
  useProjectStore.setState({forceSave:save,clipboard:[],lastPastedClipIds:[]});
  useTimelineStore.setState({ ...useTimelineStore.getInitialState(),playheadPosition:action==="editing.paste" ? 10 : 2,
    pixelsPerSecond:80,viewportWidth:1200 },true);
  useUIStore.setState(useUIStore.getInitialState(),true);
  useUIStore.getState().selectMultiple([{type:"clip",id:"a",trackId:"v"}]);
  if (action==="editing.paste") store().copyClips(["a"]);
  if (action==="editing.undo" || action==="editing.redo") {
    await store().renameProject("Changed");
    if (action==="editing.redo") await store().undo();
  }
  const hook = renderHook(()=>useKeyboardShortcuts());
  function read() {
    const p = store(), t = useTimelineStore.getState(), u = useUIStore.getState();
    return {
      project:p.project.name,clipboard:p.clipboard.length,save:save.mock.calls.length,
      clips:p.project.timeline.tracks.map(row=>row.clips.map(c=>[c.startTime,c.duration,c.inPoint,c.outPoint,c.mediaId])),
      markers:p.project.timeline.markers.map(m=>[m.time,m.label]), selection:u.selectedItems.map(item=>item.type),
      playhead:t.playheadPosition,playback:t.playbackState,zoom:t.pixelsPerSecond,
      snap:{...u.snapSettings},dialog:hook.result.current.showShortcutsOverlay,
    };
  }
  try {
    expect(keyboardShortcuts.availableCommands().some(s=>s.action===action)).toBe(true);
    const before = read();
    await act(async()=>{
      if (viaTool) await viewOperations.shortcut.run({action});
      else {
        const parts = keys.split("+");
        const key = parts.at(-1)!;
        fireEvent.keyDown(window,{ key:key==="space" ? " " : key,code:key,
          metaKey:parts.includes("cmd"),altKey:parts.includes("alt"),shiftKey:parts.includes("shift") });
      }
      await new Promise(resolve=>setTimeout(resolve,0));
    });
    const after = read();
    expect(after,action+" must change something observable").not.toEqual(before);
    return after;
  } finally { hook.unmount(); }
}

it.each(keyboardShortcuts.getAllShortcuts())("$action matches its actual shortcut $currentKey",async entry=>{
  const manual = await perform(entry.action,entry.currentKey,false);
  const agent = await perform(entry.action,entry.currentKey,true);
  expect(agent).toEqual(manual);
});
