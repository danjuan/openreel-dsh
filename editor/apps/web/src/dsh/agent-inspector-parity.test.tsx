import "../test/install-local-storage-mock";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { ColorGradingEngine, createClip, createTrack, SPEED_CURVE_PRESETS, type Project } from "@openreel/core";
import { getEffectsBridgeAsync, disposeEffectsBridge } from "../bridges/effects-bridge";
import { createNoiseReductionEffect, DEFAULT_NOISE_REDUCTION } from "../bridges/audio-bridge-effects";
import { AudioEffectsSection } from "../components/editor/inspector/AudioEffectsSection";
import { DraftMenu } from "../components/editor/ProjectSwitcher";
import { AssetsPanel } from "../components/editor/AssetsPanel";
import { piEditorLocale, setPiEditorLocale } from "../pi/editor-copy-runtime";
import { AudioDuckingSection } from "../components/editor/inspector/AudioDuckingSection";
import { NoiseReductionSection } from "../components/editor/inspector/NoiseReductionSection";
import { ColorGradingSection } from "../components/editor/inspector/ColorGradingSection";
import { MotionPresetsPanel } from "../components/editor/inspector/MotionPresetsPanel";
import { MotionPathSection } from "../components/editor/inspector/MotionPathSection";
import { SpeedRampSection } from "../components/editor/inspector/SpeedRampSection";
import { SpeedSection } from "../components/editor/inspector/SpeedSection";
import { VideoEffectsSection } from "../components/editor/inspector/VideoEffectsSection";
import { MultiClipInspector } from "../components/editor/inspector/MultiClipInspector";
import { useClipContextMenuItems } from "../components/editor/timeline/ClipContextMenu";
import { parseCubeLUT } from "../components/editor/inspector/lut-file";
import { useEngineStore } from "../stores/engine-store";
import { createEmptyProject } from "../stores/project/project-helpers";
import { useProjectStore } from "../stores/project-store";
import { useTimelineStore } from "../stores/timeline-store";
import { useUIStore } from "../stores/ui-store";
import { recordEvidence } from "../test/agent-coverage";
import { createAgentEditor } from "./agent-editor";
import { editOperations } from "./edit-operations";
import { createSession } from "./session";
import { openStorage } from "./storage";

vi.mock("./storage", () => ({ openStorage: vi.fn() }));

const store = useProjectStore.getState;
const savedLocale = piEditorLocale();
const clip = (id = "a") => store().getClip(id)!;
const cube = "LUT_3D_SIZE 2\n0 0 0\n0.8 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n";
const call = () => ({ deadline: Date.now() + 30000, signal: new AbortController().signal, isActive: async () => true });

function fixture() {
  const p = createEmptyProject("Inspector comparison");
  const track = { ...createTrack("video", "Main"), id: "main" };
  track.clips.push({ ...createClip("source", "main", 0, 4), id: "a" },
    { ...createClip("source", "main", 12, 4), id: "b" });
  p.timeline.tracks.push(track);
  p.mediaLibrary.items.push({
    id: "source", type: "video", name: "sample.mp4", blob: new File(["x"], "sample.mp4"),
    fileHandle: null, thumbnailUrl: null, waveformData: null,
    metadata: { duration: 16, width: 960, height: 540, channels: 2, sampleRate: 48000, frameRate: 30,
      codec: "h264", fileSize: 1, hasVideo: true, hasAudio: true, audioTrackCount: 1 },
  });
  return p;
}

beforeAll(async () => {
  // jsdom does not provide GPU initialization. Grading, effects and history stay real.
  vi.spyOn(ColorGradingEngine.prototype, "initialize").mockImplementation(() => {});
  await getEffectsBridgeAsync();
  vi.spyOn(useEngineStore.getState(), "initialize").mockResolvedValue(undefined);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  if (!globalThis.PointerEvent) vi.stubGlobal("PointerEvent", MouseEvent);
  HTMLDialogElement.prototype.showModal = HTMLDialogElement.prototype.show = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  if (!globalThis.DataTransfer) vi.stubGlobal("DataTransfer", class {
    files: File[] = [];
    items = {add: (file: File) => this.files.push(file)};
  });
  if (!AbortSignal.any) vi.stubGlobal("AbortSignal", class extends AbortSignal {
    static any(signals: AbortSignal[]) {
      const ctrl = new AbortController();
      for (const signal of signals) {
        if (signal.aborted) ctrl.abort();
        else signal.addEventListener("abort", () => ctrl.abort(), { once: true });
      }
      return ctrl.signal;
    }
  });
});
beforeEach(() => {
  setPiEditorLocale("en");
  useTimelineStore.setState(useTimelineStore.getInitialState(),true);
  useUIStore.setState(useUIStore.getInitialState(),true);
  useProjectStore.setState({ copiedEffects: [] });
  store().loadProject(fixture());
});
afterEach(cleanup);
afterAll(() => {
  setPiEditorLocale(savedLocale);
  disposeEffectsBridge();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const toggle = (name: string) => fireEvent.click(screen.getByLabelText(name));
function slider(label: string, value: number) {
  click("Edit " + label + " value");
  const field = screen.getByLabelText(label + " value");
  fireEvent.change(field, { target: { value: String(value) } });
  fireEvent.keyDown(field, { key: "Enter" });
}

// Compare independently executed paths against a snapshot taken before the UI gesture.
// Only replace the storage transport. The Agent uses its normal session and save path.
async function compare(name: string, params: Record<string,unknown>, manual: () => unknown, read: () => unknown,
  prepare?: () => void) {
  const project = store().getFullProject();
  const seed = structuredClone({ ...project, mediaLibrary: { items: [] } });
  const mediaLibrary = { ...project.mediaLibrary, items: [...project.mediaLibrary.items] };
  prepare?.();
  const previous = structuredClone(read());
  await manual();
  await waitFor(() => expect(read()).not.toEqual(previous));
  const expected = structuredClone(read());
  cleanup();
  if (["speed.smoothSlowMo","draft.background","media.rename","audio.remove"].includes(name)) {
    // A plain setState used to skip history, undoing the earlier speed edit.
    expect((await store().undo()).success).toBe(true);
    expect(read()).toEqual(previous);
    expect((await store().redo()).success).toBe(true);
    expect(read()).toEqual(expected);
  }
  let disk: Project = { ...seed, mediaLibrary };
  vi.mocked(openStorage).mockResolvedValue({
    load: async () => ({ version:2,revision:3,project:disk }), loadCaptionTasks:async () => [],
    commit: async (next: Project, revision: number, live: () => boolean) => {
      if (!live()) throw new Error("Expired comparison");
      disk = next;
      return revision + 1;
    },
    backup:vi.fn(),discard:vi.fn(),loadRecovery:vi.fn(),close:vi.fn(),
  } as unknown as Awaited<ReturnType<typeof openStorage>>);
  const editor = await createSession({ sessionId:"parity",workspaceId:"test",locale:"en" });
  editor.setCaptionBridge({
    signal:call().signal, configure:vi.fn(), transcribe:vi.fn(),
    settings:async () => ({version:"fixture",endpoint:"https://invalid.example"}),
    readInput:async id => {
      expect(id).toBe("local-lut");
      return { name:"sample.cube",type:"text/plain",done:true,base64:btoa(cube) };
    },
  });
  const agent = createAgentEditor(editor);
  try {
    useProjectStore.setState({copiedEffects:[]});
    prepare?.();
    expect(read()).toEqual(previous);
    const args = ["draft.background","media.rename"].includes(name) ? params : {clipId:"a",...params};
    const response = await agent.execute({action:"operate",operation:name,params:args,
      expectedRevision:3}, call());
    const view = ["effect.copy","audio.preview"].includes(name);
    expect(response).toMatchObject({operation:name, status:view?"view":"saved", revision:view?3:4});
    expect(read()).toEqual(expected);
    const checkDraft = async () => {
      if (name === "draft.background") {
        const { backgroundFillMode, layoutBackgroundColor } = disk.timeline;
        expect(background()).toEqual({ backgroundFillMode, layoutBackgroundColor });
        const inspected = await agent.execute({ action:"inspect",operation:"state" },call());
        expect(inspected).toMatchObject({ backgroundFillMode: backgroundFillMode ?? "none" });
        if (backgroundFillMode === "color") expect(inspected).toMatchObject({ layoutBackgroundColor });
        else expect(inspected).not.toHaveProperty("layoutBackgroundColor");
      }
      if (name === "media.rename") {
        expect(disk.mediaLibrary.items[0].name).toEqual(store().getMediaItem("source")!.name);
        expect(disk.mediaLibrary.items[0].blob).toBe(mediaLibrary.items[0].blob);
      }
    };
    if (!view) {
      expect(disk.timeline.tracks).toEqual(store().getFullProject().timeline.tracks);
      await checkDraft();
      const undone = await agent.execute({action:"operate", operation:"undo",expectedRevision:4,params:{}},call());
      expect(undone).toMatchObject({status:"saved",revision:5});
      expect(read()).toEqual(previous);
      expect(disk.timeline.tracks).toEqual(store().getFullProject().timeline.tracks);
      await checkDraft();
    }
    recordEvidence("operation",name);
    recordEvidence("ui",name);
  } finally {
    agent.dispose();
    editor.dispose();
  }
}

function background() {
  const {backgroundFillMode,layoutBackgroundColor} = store().project.timeline;
  return {backgroundFillMode,layoutBackgroundColor};
}
async function openBackground(label = "Canvas background") {
  fireEvent.keyDown(screen.getByRole("button",{name:store().project.name}), {key:"Enter"});
  fireEvent.click(await screen.findByRole("menuitem",{name:label}));
  await screen.findByRole("dialog",{name:label});
}
const change = (label:string, value:string) => fireEvent.change(screen.getByLabelText(label),{target:{value}});

it.each(["color","blur","none"])("draft.background matches the draft menu in %s mode and clears unused color",async mode => {
  if (mode !== "color") await store().setCanvasBackground("color","#abcdef");
  const params = mode === "color" ? {mode,color:"#123456"} : {mode};
  await compare("draft.background",params,async () => {
    render(<DraftMenu disabled={false} reload={vi.fn()}/>);
    await openBackground();
    expect(screen.getByRole("button",{name:"Apply background"})).toBeDisabled();
    change("Fill mode",mode);
    if (mode === "color") {
      change("Background hex color","red");
      expect(screen.getByRole("button",{name:"Apply background"})).toBeDisabled();
      change("Pick background color","#123456");
      expect(screen.getByLabelText("Background hex color")).toHaveValue("#123456");
    }
    click("Apply background");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(background()).toEqual({backgroundFillMode:mode==="none"?undefined:mode,layoutBackgroundColor:params.color});
  },background);
});
it("draft.background allows cancelling the Chinese dialog and blocks an obsolete background",async () => {
  setPiEditorLocale("zh-CN");
  render(<DraftMenu disabled={false} reload={vi.fn()}/>);
  await openBackground("画布背景");
  change("填充方式","color");
  change("背景色值","#00aaff");
  click("取消");
  expect(store().canUndo()).toBe(false);
  await openBackground("画布背景");
  change("填充方式","blur");
  await act(async () => { await store().setCanvasBackground("color","#123456"); });
  expect(screen.getByRole("button",{name:"应用背景"})).toBeDisabled();
  fireEvent(screen.getByRole("dialog"),new Event("cancel",{cancelable:true}));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(background().layoutBackgroundColor).toBe("#123456");
});

it("media.rename matches editing a library label without changing the source file or timeline references",async () => {
  const blob = store().getMediaItem("source")!.blob;
  const read = () => ({
    name:store().getMediaItem("source")!.name, sameFile:store().getMediaItem("source")!.blob === blob,
    clips:store().project.timeline.tracks[0].clips.map(c => [c.id,c.mediaId]),
  });
  await compare("media.rename",{mediaId:"source",name:"  Morning light  "},async () => {
    render(<AssetsPanel/>);
    click("Rename media sample.mp4");
    expect(screen.getByRole("button",{name:"Save name"})).toBeDisabled();
    change("Media name","   ");
    expect(screen.getByRole("button",{name:"Save name"})).toBeDisabled();
    change("Media name","Other");
    click("Cancel");
    expect(store().canUndo()).toBe(false);
    click("Rename media sample.mp4");
    change("Media name","  Morning light  ");
    click("Save name");
    await screen.findByRole("button",{name:"Rename media Morning light"});
    expect(read()).toEqual({name:"Morning light",sameFile:true,clips:[["a","source"],["b","source"]]});
  },read);
});

it("media.rename keeps a concurrent rename and blocks editing while exporting",async () => {
  setPiEditorLocale("zh-CN");
  render(<AssetsPanel/>);
  click("重命名素材 sample.mp4");
  change("素材名称","测试素材");
  await act(async () => { await store().renameMedia("source","外部修改"); });
  expect(screen.getByRole("button",{name:"保存名称"})).toBeDisabled();
  click("取消");
  act(() => useUIStore.getState().setExportState({isExporting:true,progress:0,phase:"rendering"}));
  expect(screen.getByRole("button",{name:"重命名素材 外部修改"})).toBeDisabled();
});

it("rejects invalid background, label and missing effect before creating history",() => {
  for (const params of [{mode:"color"},{mode:"color",color:"url(test)"},{mode:"blur",color:"#abcdef"}]) {
    expect(()=>editOperations["draft.background"].run(params)).toThrow(/#RRGGBB/);
  }
  for (const name of ["   ","a\nb"]) {
    expect(()=>editOperations["media.rename"].run({mediaId:"source",name})).toThrow(/media name/);
  }
  expect(()=>editOperations["audio.remove"].run({clipId:"a",effectId:"unknown"})).toThrow(/audio effect/);
  expect(store().canUndo()).toBe(false);
});

it("retains all three manual edits through draft save, reload and the next inspection",async () => {
  await store().addAudioEffect("a",{id:"comp",type:"compressor",enabled:true,params:compressor});
  // Copy the project on both sides of the storage boundary, retaining only immutable File references.
  function clone(project:Project):Project {
    const mediaLibrary = {...project.mediaLibrary,items:project.mediaLibrary.items.map(item => ({...item}))};
    return {...structuredClone({...project,mediaLibrary:{items:[]}}),mediaLibrary};
  }
  let disk = clone(store().getFullProject()), revision = 1;
  vi.mocked(openStorage).mockResolvedValue({
    load:async () => ({version:2,revision,project:clone(disk)}), loadCaptionTasks:async () => [],
    commit:async (next:Project, previous:number,live:()=>boolean) => {
      expect(previous).toBe(revision);
      expect(live()).toBe(true);
      disk = clone(next);
      return ++revision;
    },
    backup:vi.fn(),discard:vi.fn(),loadRecovery:vi.fn(),close:vi.fn(),
  } as unknown as Awaited<ReturnType<typeof openStorage>>);
  const editor = await createSession({sessionId:"manual",workspaceId:"test",locale:"en"});
  const agent = createAgentEditor(editor);
  try {
    render(<><DraftMenu disabled={false} reload={vi.fn()}/><AssetsPanel/><AudioEffectsSection clipId="a"/></>);
    click("Rename media sample.mp4");
    change("Media name","New label");
    click("Save name");
    await screen.findByRole("button",{name:"Rename media New label"});
    await openBackground();
    change("Fill mode","color");
    change("Background hex color","#1256ab");
    click("Apply background");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    click("Remove audio effect 1. Compressor");
    await waitFor(() => expect(clip().audioEffects).toHaveLength(0));
    expect(disk.mediaLibrary.items[0].name).toBe("sample.mp4");
    expect(disk.timeline.backgroundFillMode).toBeUndefined();
    expect(disk.timeline.tracks[0].clips[0].audioEffects).toHaveLength(1);
    expect(editor.getState()).toMatchObject({dirty:true,revision:1});
    cleanup();
    await editor.save();
    expect(editor.getState()).toMatchObject({dirty:false,revision:2});
    await editor.reload();
    expect(await agent.execute({action:"inspect"},call())).toMatchObject({
      revision:2,dirty:false,backgroundFillMode:"color",layoutBackgroundColor:"#1256ab",
    });
    expect(await agent.execute({action:"inspect",operation:"media"},call())).toMatchObject({
      entries:[{id:"source",name:"New label"}],
    });
    expect(await agent.execute({action:"inspect",operation:"items",clipId:"a"},call())).toMatchObject({
      entries:[{id:"a",mediaId:"source",audioEffects:[]}],
    });
  } finally {
    cleanup();
    agent.dispose();
    editor.dispose();
  }
});

const withoutId = <T extends {id:string}>({id: _id,...rest}: T) => rest;
const ramp = () => ({
  duration:clip().duration, speed:clip().speed ?? 1, reversed:clip().reversed ?? false,
  pitch:clip().pitchCorrection ?? true, smooth:clip().smoothSlowMo ?? false,
  quality:clip().interpolationQuality,
  keyframes:clip().speedKeyframes?.map(withoutId) ?? [], freezes:clip().freezeFrames?.map(withoutId) ?? [],
});
const speedPanel = () => render(<SpeedRampSection clip={clip()} />);

it("speed.preset matches the first speed curve button",async () => {
  const preset = SPEED_CURVE_PRESETS[0];
  await compare("speed.preset",{preset:preset.id},()=>{speedPanel();click(preset.name);},ramp);
});
it.each(["speed.freeze","speed.unfreeze"])("%s matches the freeze controls at one second",async name => {
  const prepare = () => useTimelineStore.setState({playheadPosition:1});
  if (name === "speed.unfreeze") {
    prepare();
    speedPanel();
    click(/Freeze Frames/);
    click("Add Freeze Frame at Playhead");
    await waitFor(()=>expect(clip().freezeFrames).toHaveLength(1));
    cleanup();
  }
  const removing = name === "speed.unfreeze";
  await compare(name,removing ? { freezeId:clip().freezeFrames![0].id } : {timelineTime:1,duration:2},()=>{
    speedPanel();
    click(/Freeze Frames/);
    click(removing?"Remove freeze frame":"Add Freeze Frame at Playhead");
  },ramp,prepare);
});
it.each(["speed.reset","speed.smoothSlowMo"])("%s matches the inspector on a half-speed clip",async name => {
  await store().executeAction({type:"clip/setSpeed",id:"slow",timestamp:1,params:{clipId:"a",speed:0.5}});
  if (name === "speed.reset") await compare(name,{},()=>{speedPanel();click("Reset Speed & Effects");},ramp);
  else await compare(name,{enabled:true},()=>{render(<SpeedSection clip={clip()}/>);toggle("Smooth Slow Motion");},ramp);
});
it("speed.smoothSlowMo matches the Quality selector and undoes quality independently of enabling",async () => {
  await store().executeAction({type:"clip/setSpeed",id:"slow",timestamp:1,params:{clipId:"a",speed:0.5}});
  render(<SpeedSection clip={clip()}/>);
  toggle("Smooth Slow Motion");
  cleanup();
  expect(clip().smoothSlowMo).toBe(true);
  await compare("speed.smoothSlowMo",{enabled:true,quality:"high"},()=>{
    render(<SpeedSection clip={clip()}/>);
    fireEvent.change(screen.getByRole("combobox",{name:"Quality"}),{target:{value:"high"}});
  },ramp);
});
function speedGraph() {
  speedPanel();
  click(/Speed Ramping/);
  const canvas = document.querySelector("canvas")!;
  vi.spyOn(canvas,"getBoundingClientRect").mockReturnValue(new DOMRect(0,0,280,120));
  return canvas;
}
const centre = {clientX:140,clientY:60};
function addPoint() {
  const canvas = speedGraph();
  fireEvent.mouseDown(canvas,centre);
  fireEvent.mouseUp(canvas,centre);
}
it.each(["speed.keyframeAdd","speed.keyframeRemove","speed.keyframeUpdate"])("%s matches a real graph interaction",async name => {
  // The middle of a logarithmic 0.1–20 range is the geometric mean.
  if (name === "speed.keyframeAdd") {
    await compare(name,{sourceTime:2,speed:Math.SQRT2},addPoint,ramp);
    return;
  }
  addPoint();
  await waitFor(()=>expect(clip().speedKeyframes).toHaveLength(1));
  cleanup();
  const keyframeId = clip().speedKeyframes![0].id;
  if (name === "speed.keyframeRemove") {
    await compare(name,{keyframeId},()=>{speedGraph();click("Remove speed keyframe");},ramp);
  } else {
    await compare(name,{keyframeId,sourceTime:3},()=>{
      const canvas = speedGraph();
      fireEvent.mouseDown(canvas,centre);
      fireEvent.mouseMove(canvas,{...centre,clientX:200});
      fireEvent.mouseUp(canvas,{...centre,clientX:200});
    },ramp);
  }
});

it.each(["motion.path","motion.clearPath"])("%s matches the motion path inspector",async name => {
  const enable = () => { render(<MotionPathSection clipId="a"/>); toggle("Enable motion path"); };
  const path = () => clip().transform.motionPath;
  if (name === "motion.path") await compare(name,{enabled:true},enable,path);
  else {
    enable();
    await waitFor(()=>expect(path()?.enabled).toBe(true));
    cleanup();
    await compare(name,{},()=>{render(<MotionPathSection clipId="a"/>);click("Clear path");},path);
  }
});
it.each(["motion.preset","motion.removePreset"])("%s matches the entrance preset controls",async name => {
  const apply = () => { render(<MotionPresetsPanel clipId="a"/>);click("Apply Fade In"); };
  const frames = () => clip().keyframes.map(withoutId);
  if (name === "motion.preset") await compare(name,{preset:"fade-in"},apply,frames);
  else {
    apply();
    await waitFor(()=>expect(frames().length).toBeGreaterThan(0));
    cleanup();
    await compare(name,{category:"entrance"},()=>{render(<MotionPresetsPanel clipId="a"/>);click("Entry x");},frames);
  }
});

function colorPanel(label: string) {
  const panel = render(<ColorGradingSection clipId="a"/>);
  fireEvent.click(panel.container.querySelector("summary")!);
  click(label);
  return panel.container;
}
const grade = () => clip().colorGrading;
it("color.copy reproduces applying the source white balance manually on another clip", async () => {
  const applyTungsten = (clipId: string) => {
    render(<ColorGradingSection clipId={clipId}/>);
    click("Apply Tungsten white balance");
  };
  applyTungsten("a");
  await waitFor(() => expect(grade()).toMatchObject({ temperature: -40, tint: 8 }));
  cleanup();
  await compare("color.copy", { ids: ["b"] }, () => applyTungsten("b"),
    () => [clip("a").colorGrading, clip("b").colorGrading]);
});
it("color.wheel matches dragging the shadow wheel",async () => {
  await compare("color.wheel",{range:"shadows",r:0.5,g:-0.5,b:0.5},()=>{
    colorPanel("Color Wheels");
    const wheel = screen.getAllByTitle(/Drag to adjust color/)[0];
    vi.spyOn(wheel,"getBoundingClientRect").mockReturnValue(new DOMRect(0,0,100,100));
    fireEvent.mouseDown(wheel,{clientX:75,clientY:25});
    fireEvent.mouseUp(document);
  },grade);
});
it("color.liftGammaGain matches the midtone gamma slider", async () => {
  await compare("color.liftGammaGain",{shadowsLift:0,midtonesGamma:1.25,highlightsGain:1},()=>{
    colorPanel("Color Wheels");
    slider("Gamma (Midtones)",1.25);
  },grade);
});
it("color.hsl matches a red channel hue adjustment",async () => {
  await compare("color.hsl",{band:0,hue:35,saturation:0,luminance:0},()=>{
    colorPanel("HSL");
    slider("Hue",35);
  },grade);
});
it("color.curve matches placing an RGB control point on the graph", async () => {
  await compare("color.curve",{channel:"rgb",points:[{x:0,y:0},{x:0.5,y:0.75},{x:1,y:1}]},()=>{
    const panel = colorPanel("Curves");
    fireEvent.click(panel.querySelector('svg[width="200"]')!,{clientX:100,clientY:54});
  },grade);
});
it("color.loadLUT matches choosing the same synthetic .cube file",async () => {
  await compare("color.loadLUT",{inputId:"local-lut"},async ()=>{
    const panel = colorPanel("LUT");
    const file = Object.assign(new File([cube],"sample.cube"),{text:async()=>cube});
    await act(async () => {
      fireEvent.change(panel.querySelector('input[type="file"]')!,{target:{files:[file]}});
    });
  },grade);
});
it.each(["color.lutIntensity","color.removeLUT"])("%s matches editing a loaded LUT",async name => {
  await store().updateColorGrading("a",{lut:parseCubeLUT(cube)});
  const remove = name==="color.removeLUT";
  await compare(name,remove?{}:{intensity:0.4},()=>{
    colorPanel("LUT");
    if (remove) click("Remove LUT");
    else slider("Intensity",40);
  },grade);
});

// The inspector supplies no knee. Its bridge and the Agent should resolve
// the same value instead of silently leaving the audio engine's fallback.
const compressor = {threshold:-20,ratio:4,attack:0.01,release:0.1};
const sound = () => clip().audioEffects.map(withoutId);
it("audio.remove confirms a specific effect in an ordered chain, preserving duplicates through undo",async () => {
  for (const [id,enabled] of [["first",false],["second",true]] as const) {
    await store().addAudioEffect("a",{id,type:"compressor",enabled,params:compressor});
  }
  await store().addAudioEffect("a",createNoiseReductionEffect(DEFAULT_NOISE_REDUCTION));
  const remaining = clip().audioEffects.filter(e => e.id !== "second");
  await compare("audio.remove",{effectId:"second"},async () => {
    render(<AudioEffectsSection clipId="a"/>);
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    click("Remove audio effect 2. Compressor");
    expect(clip().audioEffects).toHaveLength(3);
    click("Remove audio effect 2. Compressor");
    await waitFor(() => expect(clip().audioEffects).toEqual(remaining));
    await screen.findByRole("button",{name:"Remove audio effect 2. Noise reduction"});
    expect(screen.getByLabelText("Compressor enabled")).toHaveAttribute("aria-checked","false");
  },() => clip().audioEffects);
});
it("audio.remove respects locks and reflects removal and undo without reopening the inspector",async () => {
  setPiEditorLocale("zh-CN");
  await store().addAudioEffect("a",{id:"comp",type:"compressor",enabled:true,params:compressor});
  await store().lockTrack("main",true);
  render(<AudioEffectsSection clipId="a"/>);
  const remove = "移除音频效果 1. 压缩器";
  expect(screen.getByRole("button",{name:remove})).toBeDisabled();
  await act(async () => { await store().lockTrack("main",false); });
  click(remove);
  await waitFor(() => expect(clip().audioEffects).toEqual([]));
  expect(screen.getByLabelText("Compressor enabled")).toHaveAttribute("aria-checked","false");
  await act(async () => { await store().undo(); });
  expect(screen.getByLabelText("Compressor enabled")).toHaveAttribute("aria-checked","true");
  expect(screen.getByRole("button",{name:remove})).toBeEnabled();
});
it.each(["audio.add","audio.toggle","audio.update"])("%s matches the compressor controls",async name => {
  if (name!=="audio.add") await store().addAudioEffect("a",{id:"comp",type:"compressor",enabled:true,params:compressor});
  const params = name==="audio.add" ? {type:"compressor",settings:compressor} :
    name==="audio.toggle" ? {effectId:"comp",enabled:false} : {effectId:"comp",settings:{ratio:7}};
  await compare(name,params,()=>{
    render(<AudioEffectsSection clipId="a"/>);
    if (name==="audio.update") {
      click("Expand Compressor");
      slider("Ratio",7);
    } else toggle("Compressor enabled");
  },sound);
});
it("audio.add preserves the reverb panel's dry level and pre-delay defaults",async () => {
  await compare("audio.add",{type:"reverb",settings:{roomSize:0.5,damping:0.5,wetLevel:0.3}},()=>{
    render(<AudioEffectsSection clipId="a"/>);
    toggle("Reverb enabled");
  },sound);
});
it("audio.update converts delay milliseconds to seconds and preserves custom feedback",async () => {
  await store().addAudioEffect("a",{id:"echo",type:"delay",enabled:true,
    params:{time:0.2,feedback:0.45,wetLevel:0.3}});
  await compare("audio.update",{effectId:"echo",settings:{time:0.375}},()=>{
    render(<AudioEffectsSection clipId="a"/>);
    click("Expand Delay");
    slider("Time",375);
  },sound);
});
it("audio.clearDucking matches removing the existing volume envelope",async () => {
  const p = fixture();
  const voice = {...createTrack("audio","Voice"),id:"voice"};
  voice.clips.push({...createClip("source",voice.id,0,2),id:"speech"});
  p.timeline.tracks.push(voice);
  store().loadProject(p);
  const settings = {enabled:true,sourceTrackId:"voice",threshold:-20,reduction:0.5,attack:0.1,release:0.3,holdTime:0.1};
  store().setClipAudioDucking("a",settings,[{time:1,value:0.5}]);
  await compare("audio.clearDucking",{},()=>{
    render(<AudioDuckingSection clipId="a"/>);
    click("Remove");
  },()=>[clip().automation?.volume,clip().metadata?.audioDucking]);
});
it("audio.preview matches Hear Original in the noise reduction inspector",async () => {
  await store().addAudioEffect("a",createNoiseReductionEffect(DEFAULT_NOISE_REDUCTION));
  await compare("audio.preview",{mode:"original"},async ()=>{
    render(<NoiseReductionSection clipId="a"/>);
    fireEvent.click(await screen.findByRole("button",{name:"Hear Original"}));
  },()=>store().getAudioEffects("a")[0].metadata?.previewBypass);
});

async function contextAction(id: string,label: string) {
  const {result,unmount} = renderHook(()=>useClipContextMenuItems({clip:clip(id),track:store().getTrack("main")!}));
  const entries = result.current.flatMap(entry=>"items" in entry?entry.items:[entry]);
  const item = entries.find(entry=>"label" in entry && entry.label===label);
  if (!item || !("onClick" in item) || !item.onClick || item.isDisabled) throw new Error("Unavailable menu entry "+label);
  await act(async ()=>{await item.onClick?.();});
  unmount();
}
it("audio.unlink [handler] matches the video context menu",async () => {
  await store().separateAudio("a");
  await compare("audio.unlink",{},()=>contextAction("a","Unlink Audio and Video"),
    ()=>store().project.timeline.tracks.flatMap(t=>t.clips.map(c=>[c.id,c.metadata])));
});

const effects = () => [clip().effects.map(withoutId),clip("b").effects.map(withoutId)];
async function sourceEffect() {
  await store().addVideoEffect("a","brightness",{value:17});
}
it("effect.copy [handler] matches the context menu effect clipboard",async () => {
  await sourceEffect();
  await compare("effect.copy",{},()=>contextAction("a","Copy Effects"),()=>store().copiedEffects);
});
it("effect.paste [handler] matches the context menu on another clip",async () => {
  await sourceEffect();
  await compare("effect.paste",{clipId:"b"},()=>contextAction("b","Paste Effects"),effects,()=>store().copyEffects("a"));
});
it("effect.remove matches the selected effect's trash button",async () => {
  await sourceEffect();
  await compare("effect.remove",{effectId:clip().effects[0].id},()=>{
    render(<VideoEffectsSection clipId="a"/>);
    click("Remove effect");
  },effects);
});
it("effect.reorder matches moving a brightness effect below the blur",async () => {
  await sourceEffect();
  await store().addVideoEffect("a","blur",{radius:4});
  await compare("effect.reorder",{ids:clip().effects.map(e=>e.id).reverse()},()=>{
    render(<VideoEffectsSection clipId="a"/>);
    click("Move Brightness down");
  },effects);
});
it("effect.batch matches copying and appending the first selected effect stack",async () => {
  await sourceEffect();
  await store().addVideoEffect("b","blur",{radius:4});
  await compare("effect.batch",{ids:["a","b"],mode:"append"},async ()=>{
    render(<MultiClipInspector clipIds={["a","b"]}/>);
    click("Copy first effect stack");
    click("Append effects to selection");
    await waitFor(()=>expect(clip("b").effects).toHaveLength(2));
  },effects);
});
