import "../test/install-local-storage-mock";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { createClip, createTrack, type Project } from "@openreel/core";
import { getPlaybackBridge } from "../bridges/playback-bridge";
import { getMediaBridge } from "../bridges/media-bridge";
import { getTransitionBridge } from "../bridges/transition-bridge";
import { AssetsPanel } from "../components/editor/AssetsPanel";
import { Timeline } from "../components/editor/Timeline";
import { EmphasisAnimationSection } from "../components/editor/inspector/EmphasisAnimationSection";
import { KeyframesSection } from "../components/editor/inspector/KeyframesSection";
import { TransitionHandle } from "../components/editor/timeline/TransitionHandle";
import { setPiEditorLocale } from "../pi/editor-copy-runtime";
import { useEngineStore } from "../stores/engine-store";
import { createEmptyProject } from "../stores/project/project-helpers";
import { useProjectStore } from "../stores/project-store";
import { useTimelineStore } from "../stores/timeline-store";
import { useUIStore } from "../stores/ui-store";
import { recordEvidence } from "../test/agent-coverage";
import { createAgentEditor } from "./agent-editor";
import { createSession } from "./session";
import { openStorage } from "./storage";

vi.mock("./storage", () => ({ openStorage: vi.fn() }));

const store = useProjectStore.getState;
const time = useTimelineStore.getState;
const button = (name: string | RegExp) => screen.getByRole("button", {name});
const click = (name: string | RegExp) => fireEvent.click(button(name));
let session: Awaited<ReturnType<typeof createSession>> | undefined;
let agent: ReturnType<typeof createAgentEditor> | undefined;
let disk: Project;

function draft(test: string) {
  const p = createEmptyProject("Timeline parity");
  if (test === "timeline.empty") return p;
  const groupId = test === "track.group" ? "linked" : undefined;
  const main = { ...createTrack("video", "Main"), id:"main", groupId };
  const other = { ...createTrack("video", "Other"), id:"other", groupId };
  for (const [index,id] of ["a","b","c"].entries()) {
    if (test === "clip.rippleTrim" || test === "clip.rippleTrim.transitions") {
      main.clips.push({ ...createClip("source", main.id, index * 5, 5), id,
        inPoint:3, outPoint:8, volume:id === "b" ? 0.63 : 1 });
      continue;
    }
    const start = test === "track.consolidate" && index === 2 ? 5 : index*2;
    main.clips.push({ ...createClip("source", main.id, start, 2), id, inPoint:1, outPoint:3 });
  }
  if (test === "transition.remove" || test === "transition.update") {
    main.transitions.push({id:"cut",clipAId:"a",clipBId:"b",duration:1,type:"crossfade",params:{}});
  }
  if (test === "clip.rippleTrim.transitions") {
    main.transitions.push(
      {id:"ab",clipAId:"a",clipBId:"b",duration:0.5,type:"crossfade",params:{curve:"ease",audioFade:true}},
      {id:"bc",clipAId:"b",clipBId:"c",duration:0.4,type:"blur",params:{intensity:1.25,audioFade:false}},
    );
  }
  p.timeline.tracks.push(main, other);
  p.timeline.markers.push({id:"mark",label:"Cue",color:"#aabbcc",time:1});
  p.mediaLibrary.items.push({
    id:"source",name:"Shot.mp4",type:"video",fileHandle:null,
    blob:new File(["old"],"Shot.mp4",{type:"video/mp4"}), thumbnailUrl:"still.png",waveformData:null,
    metadata:{ duration:8, width:640,height:360,frameRate:30,sampleRate:48000,channels:2,codec:"h264",
      fileSize:3,hasVideo:true,hasAudio:true },
  });
  if (test === "timeline.waveforms") {
    const audio = createTrack("audio", "Voice");
    audio.clips.push({...createClip("voice", audio.id, 0, 2), id:"voice-clip"});
    p.timeline.tracks.push(audio);
    p.mediaLibrary.items.push({...p.mediaLibrary.items[0], id:"voice", name:"Voice.wav", type:"audio",
      thumbnailUrl:null, waveformData:new Float32Array([0.6,0.8,0.2,0.3])});
  }
  return p;
}

function close() {
  cleanup();
  agent?.dispose();
  session?.dispose();
  agent = undefined;
  session = undefined;
}
async function open(name:string) {
  close();
  useUIStore.setState(useUIStore.getInitialState(),true);
  useTimelineStore.setState(useTimelineStore.getInitialState(),true);
  disk = draft(name);
  vi.mocked(openStorage).mockResolvedValue({
    load:async () => ({version:2,revision:3,project:disk}), loadRecovery:vi.fn(), loadCaptionTasks:async () => [],
    commit:async (next:Project, revision:number, current:()=>boolean) => {
      if (!current()) throw new Error("Stale draft");
      disk = next;
      return revision + 1;
    },
    close:vi.fn(), backup:vi.fn(), discard:vi.fn(),
  } as unknown as Awaited<ReturnType<typeof openStorage>>);
  session = await createSession({workspaceId:"timeline",sessionId:"paired",locale:"en"});
  session.setCaptionBridge({
    signal:new AbortController().signal,settings:vi.fn(),configure:vi.fn(),transcribe:vi.fn(),
    readInput:async () => ({name:"New.mp4",type:"video/mp4",size:4,base64:btoa("next"),done:true}),
  });
  agent = createAgentEditor(session);
  useTimelineStore.setState({pixelsPerSecond:100, playheadPosition:1});
  useUIStore.getState().setSnapEnabled(false);
}
beforeEach(() => {
  vi.spyOn(useEngineStore.getState(),"initialize").mockResolvedValue(undefined);
  vi.spyOn(window,"confirm").mockReturnValue(true);
  if (!AbortSignal.any) vi.stubGlobal("AbortSignal",class extends AbortSignal {
    static any(signals:AbortSignal[]) {
      const controller = new AbortController();
      for (const signal of signals) signal.addEventListener("abort",()=>controller.abort(),{once:true});
      return controller.signal;
    }
  });
});
afterEach(() => {
  close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function operate(name:string, params:object) {
  const result = await agent!.execute({action:"operate",operation:name,params,expectedRevision:3},
    {signal:new AbortController().signal,deadline:Date.now()+20000,isActive:async()=>true});
  expect(result).toMatchObject({operation:name,action:"operate"});
  return result;
}
const range = (p:Project) => p.timeline.tracks.map(t => ({
  name:t.name, type:t.type, group:t.groupId, locked:t.locked,
  clips:[...t.clips].sort((a,b)=>a.startTime-b.startTime).map(c => ({media:c.mediaId,at:c.startTime,length:c.duration,in:c.inPoint,out:c.outPoint})),
}));

// Independently load a fresh session for each path. The manual path operates
// on mounted editor controls; the agent path also has to commit the same edit.
async function compare(name:string, params:object, manual:()=>unknown, projectView:(project:Project)=>unknown = range, fixture=name) {
  await open(fixture);
  const initial = projectView(store().getFullProject());
  await manual();
  await waitFor(()=>expect(projectView(store().getFullProject())).not.toEqual(initial));
  const expected = projectView(store().getFullProject());
  await open(fixture);
  expect(projectView(store().getFullProject())).toEqual(initial);
  const reply = await operate(name,params);
  expect(reply).toMatchObject({revision:4,status:"saved"});
  expect(projectView(store().getFullProject())).toEqual(expected);
  expect(projectView(disk)).toEqual(expected);
  await operateUndo();
  expect(projectView(store().getFullProject())).toEqual(initial);
  recordEvidence("operation",name);
  recordEvidence("ui",name);
}
async function operateUndo() {
  await agent!.execute({action:"operate", operation:"undo",expectedRevision:4},
    {signal:new AbortController().signal,deadline:Date.now()+20000,isActive:async()=>true});
}

function unchangedProject() {
  expect(session!.getState()).toMatchObject({revision:3,dirty:false});
  expect(store().canUndo()).toBe(false);
}

async function settings(name:string) {
  await open(name);
  render(<Timeline />);
  click("Timeline settings");
  await screen.findByRole("dialog",{name:"Timeline settings"});
}

it.each([
  ["timeline.autoScroll","Follow playhead","autoScroll"],
  ["timeline.thumbnails","Show thumbnails","showThumbnails"],
  ["timeline.waveforms","Show waveforms","showWaveforms"],
])("%s matches toggling the mounted controls and the corresponding lane change",async(name,label,property)=>{
  const checkbox = () => screen.getByRole("checkbox",{name:label}) as HTMLInputElement;
  const visible = () => {
    if (name === "timeline.thumbnails") return !!cut("a").querySelector('[style*="still.png"]');
    if (name === "timeline.waveforms") {
      return Number(cut("voice-clip").querySelector("svg rect")?.getAttribute("height")) > 0;
    }
    return screen.getByTestId("timeline-tracks-scroll").scrollLeft > 0;
  };
  const play = () => {
    if (name === "timeline.autoScroll") {
      act(()=>useTimelineStore.setState({viewportWidth:320,playheadPosition:5.5,playbackState:"playing"}));
    }
  };
  await settings(name);
  expect(checkbox().checked).toBe(true);
  fireEvent.click(checkbox());
  play();
  const hidden = [checkbox().checked, visible()];
  expect(hidden).toEqual([false,false]);
  fireEvent.click(checkbox());
  const shown = [checkbox().checked, visible()];
  expect(shown).toEqual([true,true]);
  unchangedProject();

  await settings(name);
  await expect(operate(name,{enabled:"false"})).rejects.toThrow(/enabled/);
  expect(checkbox().checked).toBe(true);
  for (const enabled of [false,true]) {
    await act(async()=>{
      expect(await operate(name,{enabled})).toMatchObject({revision:3,status:"view",timeline:{[property]:enabled}});
    });
    if (!enabled) play();
    expect([checkbox().checked, visible()]).toEqual(enabled ? shown : hidden);
  }
  unchangedProject();
  recordEvidence("operation",name);
  recordEvidence("ui",name);
});

const loopState = () => ({loop:time().loopEnabled,loopStart:time().loopStart,loopEnd:time().loopEnd});
function enterRange(start:number|string,end:number|string) {
  fireEvent.change(screen.getByLabelText("Start (s)"),{target:{value:String(start)}});
  fireEvent.change(screen.getByLabelText("End (s)"),{target:{value:String(end)}});
}

it("timeline.loop matches enabling, editing and disabling a fractional range without changing history",async()=>{
  const name = "timeline.loop";
  await settings(name);
  expect(screen.getByLabelText("End (s)")).toHaveValue(6);
  enterRange(0.25,4.5);
  click("Enable loop");
  const active = loopState();
  expect(active).toEqual({loop:true,loopStart:0.25,loopEnd:4.5});
  enterRange(1,6);
  click("Update loop");
  const edited = loopState();
  expect(edited).toEqual({loop:true,loopStart:1,loopEnd:6});
  click("Disable loop");
  const disabled = loopState();
  expect(disabled).toEqual({...edited,loop:false});
  unchangedProject();

  await settings(name);
  for (const expected of [active,edited,disabled]) {
    await act(async()=>{
      const result = await operate(name,{enabled:expected.loop,start:expected.loopStart,end:expected.loopEnd});
      expect(result).toMatchObject({revision:3,status:"view",timeline:expected});
    });
    expect(loopState()).toEqual(expected);
    expect(screen.getByLabelText("Start (s)")).toHaveValue(expected.loopStart);
    expect(screen.getByLabelText("End (s)")).toHaveValue(expected.loopEnd);
    expect(button(expected.loop ? "Disable loop" : "Enable loop")).toBeEnabled();
  }
  unchangedProject();
  recordEvidence("operation",name);
  recordEvidence("ui",name);
});

it("rejects blank, negative, reversed, empty and out-of-bounds ranges and retains the previous loop",async()=>{
  await settings("timeline.loop");
  enterRange(1,4);
  click("Enable loop");
  const current = loopState();
  for (const [start,end] of [["",3],[1,""],[-1,3],[3,2],[2,2],[1,6.001],[1,86401]]) {
    enterRange(start,end);
    click("Update loop");
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(loopState()).toEqual(current);
    await expect(operate("timeline.loop",{enabled:true,start,end})).rejects.toThrow();
    expect(loopState()).toEqual(current);
  }
  click("Disable loop");
  expect(loopState()).toEqual({...current,loop:false});
  unchangedProject();
});

it("keeps settings available in the compact toolbar and localizes an empty timeline without permitting a loop",async()=>{
  await settings("timeline.empty");
  expect(button("Timeline settings").closest("[data-pi-compact-tools]")).toBeTruthy();
  expect(screen.getByText("Add a clip to set a loop.")).toBeInTheDocument();
  expect(screen.queryByRole("button",{name:"Enable loop"})).toBeNull();
  await expect(operate("timeline.loop",{enabled:true,start:0,end:1})).rejects.toThrow(/within/);
  try {
    act(()=>setPiEditorLocale("zh-CN"));
    expect(screen.getByRole("dialog",{name:"时间线设置"})).toBeInTheDocument();
    for (const name of ["跟随播放头","显示缩略图","显示音频波形"]) {
      expect(screen.getByRole("checkbox",{name})).toBeChecked();
    }
    expect(screen.getByText("添加片段后即可设置循环。")).toBeInTheDocument();
  } finally {
    act(()=>setPiEditorLocale("en"));
  }
  expect(loopState()).toEqual({loop:false,loopStart:0,loopEnd:0});
  unchangedProject();
});

it.each(["marker.update","marker.remove"])("%s matches editing a visible timeline flag", async name => {
  await compare(name, {markerId:"mark", ...(name==="marker.update" && {label:"Beat"})}, () => {
    render(<Timeline />);
    const label = screen.getByText("Cue");
    if (name==="marker.remove") {
      fireEvent.mouseEnter(label);
      click("Remove marker");
    } else {
      fireEvent.doubleClick(label);
      const input = screen.getByRole("textbox",{name:"Marker label"});
      fireEvent.change(input,{target:{value:"  Beat  "}});
      fireEvent.keyDown(input,{key:"Enter"});
    }
  }, p=>p.timeline.markers.map(m=>({...m})));
});

it.each(["track.add","track.duplicate","track.remove","track.reorder","track.consolidate","track.group"])(
  "%s matches the track header, layer panel or context menu", async name => {
    const params = name==="track.add" ? {type:"video"} : {trackId:"main",...(name==="track.reorder" && {position:1})};
    await compare(name,params,async () => {
      render(<Timeline />);
      const headers = screen.getByTestId("timeline-track-headers-scroll");
      if (name==="track.add") return fireEvent.click(within(headers).getByLabelText("Add track"));
      if (name==="track.consolidate" || name==="track.group") {
        fireEvent.contextMenu(within(headers).getByText("Main"),{clientX:48,clientY:12});
        return fireEvent.click(await screen.findByText(name==="track.group" ? "Ungroup Track" : "Remove Gaps"));
      }
      click("Manage track layers");
      await screen.findByLabelText("Duplicate Main");
      if (name==="track.duplicate") click("Duplicate Main");
      if (name==="track.reorder") click("Move Main down");
      if (name==="track.remove") {
        click("Delete Main");
        click("Delete track");
      }
    });
  },
);

it("track.group matches creating a first pair from two ungrouped track headers",async()=>{
  await compare("track.group",{trackId:"main",partnerTrackId:"other"},async()=>{
    render(<Timeline />);
    const headers = screen.getByTestId("timeline-track-headers-scroll");
    fireEvent.contextMenu(within(headers).getByText("Main"),{clientX:48,clientY:12});
    fireEvent.click(await screen.findByText("Group with Other"));
    await waitFor(()=>expect(store().getTrack("main")!.groupId).toBeTruthy());
    expect(store().getTrack("main")!.groupId).toEqual(store().getTrack("other")!.groupId);
  },p=>range(p).map(row=>({
    ...row,
    group:row.group && p.timeline.tracks.filter(t=>t.groupId===row.group).map(t=>t.id),
  })),"ungrouped");
});

const cut = (id:string) => document.querySelector<HTMLElement>('[data-or-clip-id="'+id+'"]')!;

async function openCaptionedSplit() {
  await open("clip.rippleTrim");
  await operate("captions.import", { clipId:"b", text:[
    "1\n00:00:01,250 --> 00:00:01,750\nLeft",
    "2\n00:00:02,000 --> 00:00:03,000\nCrossing",
    "3\n00:00:03,500 --> 00:00:04,500\nRight",
  ].join("\n\n") });
  expect(store().getAllTextClips()).toHaveLength(3);
  time().seekTo(7.5);
  return (command:object) => agent!.execute({ ...command, expectedRevision:session!.getState().revision },
    { signal:new AbortController().signal, deadline:Date.now()+20000, isActive:async()=>true });
}

async function splitAtPlayhead() {
  render(<Timeline />);
  fireEvent.contextMenu(cut("b"),{ clientX:120,clientY:18 });
  fireEvent.click(await screen.findByText("Split at Playhead"));
  cleanup();
}

it.each(["manual","agent"])("keeps both caption halves through a %s split, undo, redo and subsequent ripple trim", async mode => {
  const send = await openCaptionedSplit();
  const snapshot = () => structuredClone({ clips:store().project.timeline.tracks.find(t=>t.id==="main")!.clips,
    captions:store().getAllTextClips() });
  const original = snapshot();
  if (mode === "manual") {
    await splitAtPlayhead();
    await session!.save();
  } else await send({ action:"split", clipId:"b", time:7.5 });
  expect(session!.getState()).toMatchObject({ revision:5, dirty:false });
  const split = snapshot();
  const right = split.clips[2];
  expect(split.clips).toHaveLength(4);
  expect(split.clips[1]).toMatchObject({ id:"b", startTime:5, duration:2.5, inPoint:3, outPoint:5.5 });
  expect(right).toMatchObject({ startTime:7.5, duration:2.5, inPoint:5.5, outPoint:8 });
  expect(right.id).not.toBe("b");
  const cues = (project:Project) => project.textClips!.map(c=>[c.text,c.metadata?.captionSourceClipId,c.startTime,c.duration]);
  expect(cues(disk)).toEqual([
    ["Left","b",6.25,0.5],["Crossing","b",7,0.5],["Crossing",right.id,7.5,0.5],["Right",right.id,8.5,1],
  ]);
  expect(new Set(split.captions.map(c=>c.id)).size).toBe(4);
  expect(split.captions[3].id).toBe(original.captions[2].id);
  await send({ action:"operate", operation:"undo" });
  expect(snapshot()).toEqual(original);
  await send({ action:"operate", operation:"redo" });
  expect(snapshot()).toEqual(split);
  await send({ action:"operate", operation:"clip.rippleTrim", params:{clipId:"b",edge:"start",seconds:1} });
  expect(store().getClip(right.id)?.startTime).toBe(6.5);
  expect(cues(disk)).toEqual([
    ["Left","b",5.25,0.5],["Crossing","b",6,0.5],["Crossing",right.id,6.5,0.5],["Right",right.id,7.5,1],
  ]);
  await send({ action:"operate", operation:"undo" });
  expect(snapshot()).toEqual(split);
});

it("refuses both split paths when the linked caption track is locked, without adding history",async()=>{
  const send = await openCaptionedSplit();
  const trackId = store().getAllTextClips()[0].trackId;
  await send({ action:"operate", operation:"track.lock", params:{trackId,enabled:true} });
  const before = structuredClone(store().project.timeline);
  const titles = structuredClone(store().getAllTextClips());
  await splitAtPlayhead();
  await expect(send({ action:"split", clipId:"b", time:7.5 })).rejects.toMatchObject({ code:"TRACK_LOCKED" });
  expect(session!.getState()).toMatchObject({ revision:5, dirty:false });
  expect(store().project.timeline).toEqual(before);
  expect(store().getAllTextClips()).toEqual(titles);
  await send({ action:"operate", operation:"undo" });
  expect(store().getTrack(trackId)?.locked).toBe(false);
});

async function showRippleTrim() {
  // jsdom lacks modal presentation. Leave all form, edit and history logic intact.
  const proto = HTMLDialogElement.prototype;
  if (typeof proto.showModal !== "function") {
    proto.showModal = function () { this.open = true; };
    proto.close = function () { this.open = false; };
    onTestFinished(() => {
      cleanup();
      Reflect.deleteProperty(proto,"showModal");
      Reflect.deleteProperty(proto,"close");
    });
  }
  fireEvent.contextMenu(cut("b"),{clientX:120,clientY:18});
  fireEvent.click(await screen.findByText("Ripple trim…"));
  return within(await screen.findByRole("dialog",{name:"Ripple trim"}));
}

const rippleState = (p:Project) => p.timeline.tracks[0].clips.map(
  c => [c.id,c.startTime,c.duration,c.inPoint,c.outPoint,c.volume],
);

it.each(["start","end"])("clip.rippleTrim from %s matches the clip menu, keeping gain and undoing the entire edit",async edge=>{
  await compare("clip.rippleTrim",{clipId:"b",edge,seconds:2},async()=>{
    render(<Timeline/>);
    const original = rippleState(store().getFullProject());
    const form = await showRippleTrim();
    fireEvent.change(form.getByRole("combobox"),{target:{value:edge}});
    fireEvent.change(form.getByRole("spinbutton"),{target:{value:"2"}});
    fireEvent.click(form.getByRole("button",{name:"Apply"}));
    expect(screen.queryByRole("dialog")).toBeNull();
    const edited = [
      ["a",0,5,3,8,1],
      ["b",5,3,edge==="start" ? 5 : 3,edge==="start" ? 8 : 6,0.63],
      ["c",8,5,3,8,1],
    ];
    expect(rippleState(store().getFullProject())).toEqual(edited);
    await act(async()=>{ expect((await store().undo()).success).toBe(true); });
    expect(rippleState(store().getFullProject())).toEqual(original);
    expect(store().canUndo()).toBe(false);
    await act(async()=>{ expect((await store().redo()).success).toBe(true); });
    expect(rippleState(store().getFullProject())).toEqual(edited);
  },rippleState);
});

it.each(["start","end"])("clip.rippleTrim from %s retains both cut effects and their settings through undo and redo",async edge=>{
  const view = (p:Project) => ({
    clips:rippleState(p), transitions:structuredClone(p.timeline.tracks[0].transitions),
  });
  const state = () => view(store().getFullProject());
  await compare("clip.rippleTrim",{clipId:"b",edge,seconds:2},async()=>{
    render(<Timeline/>);
    const original = state();
    expect(original.transitions).toHaveLength(2);
    const form = await showRippleTrim();
    const apply = form.getByRole("button",{name:"Apply"});
    const setSeconds = (value:string) => fireEvent.change(form.getByRole("spinbutton"),{target:{value}});
    fireEvent.change(form.getByRole("combobox"),{target:{value:edge}});
    expect(form.getByRole("status")).toHaveTextContent("0.45 s");
    setSeconds("4.551");
    expect(form.getByRole("alert")).toHaveTextContent("0.45 s");
    expect(apply).toBeDisabled();
    fireEvent.click(apply);
    expect(state()).toEqual(original);
    unchangedProject();
    setSeconds("4.55");
    expect(apply).toBeEnabled();
    setSeconds("2");
    fireEvent.click(apply);
    expect(screen.queryByRole("dialog")).toBeNull();
    const edited = {
      clips:[["a",0,5,3,8,1],["b",5,3,edge==="start" ? 5 : 3,edge==="start" ? 8 : 6,0.63],["c",8,5,3,8,1]],
      transitions:original.transitions,
    };
    expect(state()).toEqual(edited);
    await act(async()=>{ expect((await store().undo()).success).toBe(true); });
    expect(state()).toEqual(original);
    expect(store().canUndo()).toBe(false);
    await act(async()=>{ expect((await store().redo()).success).toBe(true); });
    expect(state()).toEqual(edited);
  },view,"clip.rippleTrim.transitions");
});

it("cancels a localized ripple trim, rejects invalid ranges and protects concurrent hand edits",async()=>{
  await open("clip.rippleTrim");
  render(<Timeline/>);
  const before = rippleState(store().getFullProject());
  const form = await showRippleTrim();
  for (const value of ["","-1","0.0001","5","6"]) {
    fireEvent.change(form.getByRole("spinbutton"),{target:{value}});
    expect(form.getByRole("alert")).toBeVisible();
    expect(form.getByRole("button",{name:"Apply"})).toBeDisabled();
  }
  try {
    act(()=>setPiEditorLocale("zh-CN"));
    expect(screen.getByRole("dialog",{name:"裁短并接上"})).toBeVisible();
    fireEvent.click(form.getByRole("button",{name:"取消"}));
  } finally { act(()=>setPiEditorLocale("en")); }
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(rippleState(store().getFullProject())).toEqual(before);
  unchangedProject();
  const reopened = await showRippleTrim();
  await act(async()=>{ expect((await store().moveClip("c",11)).success).toBe(true); });
  const changed = rippleState(store().getFullProject());
  expect(changed[2][1]).toBe(11);
  fireEvent.click(reopened.getByRole("button",{name:"Apply"}));
  expect(reopened.getByRole("alert")).toHaveTextContent("draft changed");
  expect(rippleState(store().getFullProject())).toEqual(changed);
  fireEvent.click(reopened.getByRole("button",{name:"Cancel"}));
  await act(async()=>{ expect((await store().undo()).success).toBe(true); });
  expect(rippleState(store().getFullProject())).toEqual(before);
});

function trimHandle(id:string,side:"left"|"right",pixels:number) {
  const handles = cut(id).querySelectorAll(".cursor-ew-resize");
  fireEvent.mouseDown(handles[side==="left"?0:1],{button:0,clientX:100});
  fireEvent.mouseMove(window,{clientX:100+pixels});
  fireEvent.mouseUp(window,{clientX:100+pixels});
}
async function drag(id:string,pixels:number) {
  const x = store().getClip(id)!.startTime * 100+60;
  fireEvent.mouseDown(cut(id),{button:0,clientX:x,clientY:10});
  fireEvent.mouseMove(window,{clientX:x+Math.sign(pixels)*8,clientY:10});
  fireEvent.mouseMove(window,{clientX:x+pixels,clientY:10});
  await act(async()=>{fireEvent.mouseUp(window,{clientX:x+pixels,clientY:10});});
}
it.each(["clip.roll","clip.slide","clip.slip"])("%s matches a sequence of edge and body drags",async name => {
  const params = name==="clip.roll" ? {clipId:"a",rightClipId:"b"} : {clipId:name==="clip.slide"?"b":"c"};
  await compare(name,{...params,delta:0.5},async () => {
    render(<Timeline />);
    if (name==="clip.slip") {
      trimHandle("c","left",50);
      trimHandle("c","right",50);
      await drag("c",-50);
    } else {
      trimHandle(name==="clip.roll"?"b":"c","left",50);
      if (name==="clip.slide") await drag("b",50);
      trimHandle("a","right",50);
    }
  });
});

it("clip.emphasis matches the Pulse preset",async () => {
  await compare("clip.emphasis",{clipId:"a",type:"pulse"},()=>{
    render(<EmphasisAnimationSection clipId="a"/>);
    click("Pulse");
  },p=>{
    const emphasis = p.timeline.tracks[0].clips[0].emphasisAnimation;
    return emphasis && {...emphasis,startTime:emphasis.startTime??0};
  });
});
it("clip.keyframes matches adding opacity at the current playhead",async () => {
  await compare("clip.keyframes",{clipId:"a",keyframes:[{property:"opacity",time:1,easing:"linear",value:1}]},async()=>{
    render(<KeyframesSection clipId="a"/>);
    click(/Animate property|Select Property|Select property/);
    fireEvent.click(await screen.findByLabelText("Select Opacity"));
    click("Add Keyframe at 1.00s");
  },p=>p.timeline.tracks[0].clips[0].keyframes.map(({property,time,value,easing})=>({property,time,value,easing})));
});

it.each(["transition.add","transition.update","transition.remove"])("%s matches the cut handle menu",async name => {
  const bridge = getTransitionBridge();
  if (!bridge.isInitialized()) bridge.initialize(640,360);
  const params = name==="transition.add" ? {clipId:"a",rightClipId:"b",type:"crossfade",duration:1,
    settings:bridge.getDefaultParams("crossfade")} : {transitionId:"cut",...(name==="transition.update" && {duration:1,type:"dipToBlack"})};
  await compare(name,params,()=>{
    const track = store().getTrack("main")!;
    render(<TransitionHandle handle={{clipA:track.clips[0],clipB:track.clips[1],centerX:200,transition:track.transitions[0]}}
      trackId="main" isSelected={false} onSelect={()=>{}}/>);
    click(/Edit transition between clips/);
    fireEvent.click(screen.getByText(name==="transition.add"?"Crossfade":name==="transition.update"?"Dip to Black":"Remove transition"));
  },p=>p.timeline.tracks[0].transitions.map(({clipAId,clipBId,duration,type,params})=>({clipAId,clipBId,duration,type,params})));
});

it.each(["preview.rate","preview.stop"])("%s [handler] matches the playback bridge with a nonzero starting cursor",async name=>{
  const state = () => ({position:time().playheadPosition,playback:time().playbackState,rate:time().playbackRate});
  await open(name);
  time().play();
  const before = state();
  if (name==="preview.stop") getPlaybackBridge().stop();
  else getPlaybackBridge().setPlaybackRate(1.5);
  const expected = state();
  expect(expected).not.toEqual(before);
  expect(before.position).toBe(1);
  if (name==="preview.stop") expect(expected.position).toBe(0);
  else expect(expected.rate).toBe(1.5);
  await open(name);
  time().play();
  expect(state()).toEqual(before);
  await operate(name,name==="preview.stop"?{}:{rate:1.5});
  expect(state()).toEqual(expected);
  recordEvidence("operation",name);
  recordEvidence("ui",name);
  expect(session!.getState()).toMatchObject({revision:3,dirty:false});
});

const mediaState = (p:Project) => ({
  library:p.mediaLibrary.items.map(({id,name,type,metadata,blob}) => ({
    id,name,type,size:blob?.size,width:metadata.width,height:metadata.height,duration:metadata.duration,
  })),
  rows:range(p),
});

it("media.rename changes the displayed label while retaining the source and cuts through undo",async()=>{
  await open("media.rename");
  render(<AssetsPanel/>);
  const initial = mediaState(store().getFullProject());
  const renamed = "镜头 初剪.mp4";
  expect(screen.getByText("Shot.mp4")).toBeTruthy();
  await act(async()=>{
    expect(await operate("media.rename",{mediaId:"source",name:renamed})).toMatchObject({revision:4,status:"saved"});
  });
  expect(screen.getByText(renamed)).toBeTruthy();
  expect(screen.queryByText("Shot.mp4")).toBeNull();
  expect(mediaState(disk)).toEqual({...initial,library:[{...initial.library[0],name:renamed}]});
  await act(operateUndo);
  expect(screen.getByText("Shot.mp4")).toBeTruthy();
  expect(mediaState(store().getFullProject())).toEqual(initial);
  expect(mediaState(disk)).toEqual(initial);
  recordEvidence("operation","media.rename");
});

it("media.remove matches confirming all referenced cuts in the library dialog",async()=>{
  // jsdom has no native modal implementation. Only dialog presentation is shimmed.
  const proto = HTMLDialogElement.prototype;
  const support = typeof proto.showModal === "function";
  if (!support) {
    proto.showModal = function () { this.open = true; };
    proto.close = function () { this.open = false; };
  }
  try {
    await compare("media.remove",{mediaId:"source"},async()=>{
      const {container} = render(<AssetsPanel/>);
      fireEvent.mouseOver(container.querySelector("[data-pi-media-id] [draggable=true]")!);
      click("Delete");
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getAllByRole("listitem")).toHaveLength(3);
      fireEvent.click(within(dialog).getByText("Remove source and 3 clip(s)"));
      await waitFor(()=>expect(store().getMediaItem("source")).toBeUndefined());
      expect(store().getTrack("main")!.clips).toHaveLength(0);
    },mediaState);
  } finally {
    if (!support) {
      Reflect.deleteProperty(proto,"showModal");
      Reflect.deleteProperty(proto,"close");
    }
  }
});

it("media.replace matches the library file picker and keeps all three cut references",async()=>{
  // Browser decoding is unavailable in jsdom. Both paths still use prepareMedia,
  // the real replacement handler, history and the original timeline references.
  const decoder = getMediaBridge();
  vi.spyOn(decoder,"isInitialized").mockReturnValue(true);
  vi.spyOn(decoder,"generateThumbnailsForMedia").mockResolvedValue([{timestamp:0,dataUrl:"preview"}]);
  vi.spyOn(decoder,"importFile").mockImplementation(async file => ({
    success:true, hasWaveform:false,
    media:{id:file.name,name:file.name,type:"video",blob:file,thumbnails:[],waveformData:null,
      metadata:{duration:12,width:1280,height:720,frameRate:30,codec:"h264",sampleRate:48000,channels:2,
        fileSize:file.size,mimeType:file.type,rotation:0,canDecode:true,hasVideo:true,hasAudio:true}},
  }));
  const nativeClick = vi.spyOn(HTMLInputElement.prototype,"click").mockImplementation(()=>{});
  await compare("media.replace",{mediaId:"source",inputId:"replacement"},async()=>{
    render(<AssetsPanel/>);
    click("Replace asset");
    const picker = nativeClick.mock.instances.at(-1) as unknown as HTMLInputElement;
    expect(picker.type).toBe("file");
    const file = new File(["next"],"New.mp4",{type:"video/mp4"});
    fireEvent.change(picker,{target:{files:[file]}});
    await waitFor(()=>expect(store().getMediaItem("source")?.blob).toBe(file));
    expect(store().getTrack("main")!.clips.map(c=>c.mediaId)).toEqual(["source","source","source"]);
  },mediaState);
});
