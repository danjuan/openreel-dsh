import "../test/install-local-storage-mock";
import { ColorGradingEngine, createClip, createTrack } from "@openreel/core";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { disposeEffectsBridge, getEffectsBridgeAsync } from "../bridges/effects-bridge";
import { createEmptyProject } from "../stores/project/project-helpers";
import { useProjectStore } from "../stores/project-store";
import { editOperations } from "./edit-operations";
import { checkParams, type Args } from "./operation-schema";
import { runOperation } from "./session";
import { requireOperations } from "../test/agent-coverage";

const completed = requireOperations(editOperations);

const store = useProjectStore.getState;
const timeline = () => store().getFullProject().timeline;
const rows = () => timeline().tracks;
const main = () => store().getTrack("main")!;
const clip = (id = "a") => store().getClip(id)!;
const text = () => store().getFullProject().textClips!;
const shapes = () => store().getFullProject().shapeClips!;
const source = { clipId: "a" };
const track = { trackId: "main" };
const overlay = { trackId: "top", startTime: 1, duration: 4 };

function load(gap = 0) {
  const project = createEmptyProject("Sample");
  const main = { ...createTrack("video", "Main"), id: "main" };
  const top = { ...createTrack("video", "Overlay"), id: "top" };
  const items = ["a", "b", "c"].map((id, i) => ({
    ...createClip("asset", main.id, i * 4 + (i ? gap : 0), 4), id, inPoint: 2, outPoint: 6,
  }));
  main.clips.push(...items);
  project.timeline.tracks.push(top, main);
  project.mediaLibrary.items.push({
    id: "asset", name: "Sample.mp4", type: "video", blob: new File(["track"], "Sample.mp4"),
    metadata: { duration: 30, width: 640, height: 360, channels: 2, sampleRate: 48000, frameRate: 30,
      codec: "h264", fileSize: 5, hasVideo: true, hasAudio: true, audioTrackCount: 1 },
    fileHandle: null, thumbnailUrl: null, waveformData: null,
  });
  store().loadProject(project);
}

beforeAll(async () => {
  // jsdom cannot allocate a WebGL context. Keep the real preview bridge's
  // grading map, project serializer, effects engine and history.
  vi.spyOn(ColorGradingEngine.prototype, "initialize").mockImplementation(() => {});
  await getEffectsBridgeAsync();
});
afterAll(() => {
  disposeEffectsBridge();
  vi.restoreAllMocks();
});
beforeEach(() => load());

type Edit = keyof typeof editOperations;
async function run(name: Edit, params: Args = {}) {
  const op = editOperations[name];
  checkParams(op.params, params);
  const result = await runOperation(() => op.run(params));
  if (result === false || result === null || (result && typeof result === "object" && "success" in result && !result.success)) {
    throw new Error(name + " failed: " + JSON.stringify(result));
  }
  completed(name);
  return result;
}

// Read the same state as the timeline/inspector. Test that a single undo
// restores it and the operation survives redo before chaining further edits.
async function roundTrip<T>(name: Edit, params: Args, read: () => T) {
  const prior = structuredClone(read());
  await run(name, params);
  const edited = structuredClone(read());
  expect(edited, name + " should change the project").not.toEqual(prior);
  await run("undo");
  expect(read(), name + " undo").toEqual(prior);
  await run("redo");
  expect(read(), name + " redo").toEqual(edited);
  return edited;
}

it("trims the source and shifts the rest of its track together through one undo and redo", async () => {
  const bounds = () => main().clips.map(c => [c.id, c.startTime, c.duration, c.inPoint, c.outPoint]);
  expect(await roundTrip("clip.rippleTrim", { clipId: "b", edge: "start", seconds: 2 }, bounds)).toEqual([
    ["a", 0, 4, 2, 6], ["b", 4, 2, 4, 6], ["c", 6, 4, 2, 6],
  ]);
  expect(await roundTrip("clip.rippleTrim", { clipId: "a", edge: "end", seconds: 1 }, bounds)).toEqual([
    ["a", 0, 3, 2, 5], ["b", 3, 2, 4, 6], ["c", 5, 4, 2, 6],
  ]);
});

it("changes the draft name, canvas and frame clock through editor history", async () => {
  expect(await roundTrip("draft.rename", { name: "Film" }, () => store().project.name)).toBe("Film");
  const settings = { width: 1080, height: 1920, frameRate: 24 };
  expect(await roundTrip("draft.settings", settings, () => store().project.settings)).toMatchObject(settings);
  expect(await roundTrip("draft.background", { mode: "color", color: "#123456" },
    () => [timeline().backgroundFillMode, timeline().layoutBackgroundColor])).toEqual(["color", "#123456"]);
});

it("renames a media item and removes and restores all its timeline references", async () => {
  const media = { mediaId: "asset" };
  expect(await roundTrip("media.rename", { ...media, name: "Short.mp4" }, () => store().getMediaItem("asset")?.name))
    .toBe("Short.mp4");
  expect(editOperations["media.remove"].mode).toBe("review");
  expect(await roundTrip("media.remove", media, () => ({
    media: store().project.mediaLibrary.items.map(item => item.id), clips: main().clips.map(c => c.id),
  }))).toEqual({ media: [], clips: [] });
});

it("adds, moves, renames and removes a track with its stable identifier", async () => {
  const order = () => rows().map(row => row.id);
  const added = await roundTrip("track.add", { type: "audio", position: 1, name: "Voice" }, order);
  expect(rows()[1]).toMatchObject({ id: added[1], name: "Voice", type: "audio" });
  expect(await roundTrip("track.reorder", { ...track, position: 0 }, order)).toEqual(["main", "top", added[1]]);
  expect(await roundTrip("track.rename", { ...track, name: "Footage" }, () => main().name)).toBe("Footage");
  expect(await roundTrip("track.remove", track, () => rows().map(r => r.clips.map(c => c.id)))).toEqual([[], []]);
});

it("duplicates the media row without aliasing the original clips", async () => {
  const read = () => rows().map(r => r.clips.map(c => [c.mediaId, c.startTime]));
  const duplicated = await roundTrip("track.duplicate", track, read);
  expect(duplicated).toHaveLength(3);
  expect(duplicated[1]).toEqual(duplicated[2]);
  expect(new Set(rows().flatMap(r => r.clips.map(c => c.id))).size).toBe(6);
});

it.each([
  ["track.lock", "locked"], ["track.hide", "hidden"], ["track.mute", "muted"], ["track.solo", "solo"],
] as const)("applies %s to the chosen track only", async (name, key) => {
  expect(await roundTrip(name, { ...track, enabled: true }, () => rows().map(row => row[key]))).toEqual([false, true]);
});

it("groups and ungroups both rows together", async () => {
  const groups = () => rows().map(r => r.groupId);
  const [first, second] = await roundTrip("track.group", { ...track, partnerTrackId: "top" }, groups);
  expect(first).toBeTruthy();
  expect(second).toBe(first);
  expect(await roundTrip("track.group", track, groups)).toEqual([undefined, undefined]);
});

it.each(["track.consolidate", "clip.closeGap"] as const)("closes a real gap using %s", async name => {
  load(2);
  const starts = await roundTrip(name, name === "track.consolidate" ? track : { clipId: "b" }, () => main().clips.map(c => c.startTime));
  expect(starts[1]).toBe(4);
  expect(starts[0]).toBe(0);
});

it("duplicates a clip after the last cut", async () => {
  expect(await roundTrip("clip.duplicate", { clipId: "c" }, () => main().clips.map(c => c.startTime)))
    .toEqual([0, 4, 8, 12]);
  expect(main().clips[3].id).not.toBe("c");
});

it("slips the source window while retaining the timeline interval", async () => {
  expect(await roundTrip("clip.slip", { ...source, delta: 1 }, () => clip()))
    .toMatchObject({ startTime: 0, duration: 4, inPoint: 3, outPoint: 7 });
});

it("slides the middle cut and rolls its incoming edit point", async () => {
  const ranges = () => main().clips.map(c => [c.startTime, c.duration, c.inPoint, c.outPoint]);
  expect(await roundTrip("clip.slide", { clipId: "b", delta: 1 }, ranges))
    .toEqual([[0, 5, 2, 7], [5, 4, 2, 6], [9, 3, 3, 6]]);
  expect(await roundTrip("clip.roll", { ...source, rightClipId: "b", delta: -1 }, ranges))
    .toEqual([[0, 4, 2, 6], [4, 5, 1, 6], [9, 3, 3, 6]]);
  const before = ranges();
  await expect(run("clip.roll", { ...source, rightClipId: "c", delta: 1 })).rejects.toThrow("adjacent");
  await expect(run("clip.slide", { clipId: "b", delta: 4 })).rejects.toThrow("range");
  await expect(run("clip.slip", { ...source, delta: 50 })).rejects.toThrow("range");
  expect(ranges()).toEqual(before);
});

it("applies the same transform as the inspector and rejects unsupported coordinates", async () => {
  const settings = { rotation: 45, position: { x: 12, y: -8 }, scale: { x: 1.25, y: 1 } };
  await store().updateClipTransform(source.clipId, settings);
  const manual = structuredClone(clip().transform);
  load();
  const view = () => clip().transform;
  expect(await roundTrip("clip.transform", { ...source, settings }, view)).toEqual(manual);
  expect(await roundTrip("clip.opacity", { ...source, opacity: 0.4 }, view)).toMatchObject({ ...settings, opacity: 0.4 });
  await expect(run("clip.transform", { ...source, settings: { position: { x: 1, y: 2, z: 3 } } })).rejects.toThrow("parameter");
  expect(clip().transform.opacity).toBe(0.4);
});

it("sets speed, direction and pitch independently", async () => {
  expect(await roundTrip("clip.speed", { ...source, speed: 2 }, () => [clip().speed ?? 1, clip().duration])).toEqual([2, 2]);
  expect(await roundTrip("clip.reverse", { ...source, reversed: true }, () => !!clip().reversed)).toBe(true);
  expect(await roundTrip("clip.pitch", { ...source, pitchCorrection: true }, () => !!clip().pitchCorrection)).toBe(true);
});

it("persists motion keyframes with the editor's easing and validates nested property names", async () => {
  const keyframes = [{ id: "k", time: 1, easing: "linear", value: 0.6, property: "opacity" }];
  expect(await roundTrip("clip.keyframes", { ...source, keyframes }, () => clip().keyframes)).toEqual(keyframes);
  await expect(run("clip.keyframes", { ...source, keyframes: [{ ...keyframes[0], property: "constructor" }] }))
    .rejects.toThrow("property");
  expect(clip().keyframes).toEqual(keyframes);
});

it("separates the available audio and unlinks the new clip without changing its source", async () => {
  const linked = () => rows().map(row => row.clips.map(c => [c.id, c.mediaId, c.metadata]));
  await roundTrip("audio.separate", source, linked);
  const audio = rows().find(row => row.type === "audio")!.clips[0];
  expect(audio.metadata?.separatedFromClipId).toBe("a");
  await roundTrip("audio.unlink", { clipId: audio.id }, linked);
  expect(clip().metadata).toMatchObject({ audioDetached: true, audioLinkReleased: true });
  expect(clip(audio.id).metadata?.separatedFromClipId).toBeUndefined();
  expect(clip(audio.id).mediaId).toBe("asset");
});

it("edits volume and fades and refuses fades longer than half a clip", async () => {
  expect(await roundTrip("audio.volume", { ...source, volume: 0.25 }, () => clip().volume)).toBe(0.25);
  expect(await roundTrip("audio.fade", { ...source, fadeIn: 1, fadeOut: 0.5 },
    () => [clip().fade?.fadeIn ?? 0, clip().fade?.fadeOut ?? 0])).toEqual([1, 0.5]);
  await expect(run("audio.fade", { ...source, fadeIn: 3 })).rejects.toThrow("Fade");
  expect(clip().fade?.fadeIn).toBe(1);
});

it("adds, updates, disables and removes a compressor on one clip", async () => {
  const fx = () => clip().audioEffects;
  const [compressor] = await roundTrip("audio.add", { ...source, type: "compressor", settings: { ratio: 4 } }, fx);
  expect(compressor).toMatchObject({ type: "compressor", enabled: true,
    params: { ratio: 4, knee: 6, threshold: -20, attack: 0.01, release: 0.1 } });
  const effect = { ...source, effectId: compressor.id };
  await expect(run("audio.update", { ...effect, settings: { ratio: "loud" } })).rejects.toThrow("Invalid audio setting");
  await roundTrip("audio.update", { ...effect, settings: { knee: 14 } }, fx);
  expect(await roundTrip("audio.update", { ...effect, settings: { ratio: 8 } }, fx)).toMatchObject([{ params: { ratio: 8, knee: 14 } }]);
  expect(await roundTrip("audio.toggle", { ...effect, enabled: false }, fx)).toMatchObject([{ enabled: false }]);
  expect(await roundTrip("audio.remove", effect, fx)).toEqual([]);
});

it.each([
  ["eq", { bands: [{ frequency: 60 }, { frequency: 250 }, { frequency: 1000 }, { frequency: 4000 }, { frequency: 16000 }] }],
  ["delay", { time: 0.25, feedback: 0.3, wetLevel: 0.25 }],
  ["reverb", { roomSize: 0.5, damping: 0.5, wetLevel: 0.3, dryLevel: 1, preDelay: 0 }],
  ["noiseReduction", { threshold: -40, reduction: 0.5, attack: 10, release: 100, focus: "balanced" }],
] as const)("uses the editor's %s defaults on a new effect", async (type, params) => {
  const fx = () => clip().audioEffects;
  const [saved] = await roundTrip("audio.add", { ...source, type, settings: {} }, fx);
  expect(saved).toMatchObject({ type, enabled: true, params });
});

it("removes only the selected ducking envelope", async () => {
  const settings = { enabled: true, sourceTrackId: "top", threshold: -20, reduction: 0.5, attack: 0.1, release: 0.3, holdTime: 0.1 };
  for (const id of ["a", "b"]) store().setClipAudioDucking(id, settings, [{ time: 1, value: 0.5 }]);
  expect(await roundTrip("audio.clearDucking", source, () => [clip().automation?.volume, clip().metadata?.audioDucking]))
    .toEqual([undefined, undefined]);
  expect(clip("b").automation?.volume).toEqual([{ time: 1, value: 0.5 }]);
});

it("edits the ordered inspector effects and copies their settings to another clip", async () => {
  const fx = () => clip().effects;
  const [first] = await roundTrip("effect.add", { ...source, type: "brightness", settings: { value: 12 } }, fx);
  const effect = { ...source, effectId: first.id };
  expect(first).toMatchObject({ type: "brightness", params: { value: 12 }, enabled: true });
  expect(await roundTrip("effect.update", { ...effect, settings: { value: 20 } }, fx)).toMatchObject([{ params: { value: 20 } }]);
  const [, second] = await roundTrip("effect.duplicate", effect, fx);
  expect(second.id).not.toBe(first.id);
  expect(second.params).toEqual({ value: 20 });
  expect(await roundTrip("effect.toggle", { ...effect, enabled: false }, fx))
    .toMatchObject([{ enabled: false }, { enabled: true }]);
  const ids = [second.id, first.id];
  expect((await roundTrip("effect.reorder", { ...source, ids }, fx)).map(f => f.id)).toEqual(ids);
  expect(await roundTrip("effect.remove", effect, fx)).toEqual([second]);
  const prior = store().actionHistory.peekUndo();
  await run("effect.copy", source);
  expect(store().copiedEffects).toEqual([second]);
  expect(store().actionHistory.peekUndo()).toBe(prior);
  const pasted = await roundTrip("effect.paste", { clipId: "b" }, () => clip("b").effects.map(f => [f.type, f.params]));
  expect(pasted).toEqual([["brightness", { value: 20 }]]);
  expect(clip("b").effects[0].id).not.toBe(second.id);
});

it("uses the same white balance in persisted clip settings and the preview bridge", async () => {
  const balance = { temperature: 14, tint: -6 };
  const read = () => clip().colorGrading;
  expect(await roundTrip("color.balance", { ...source, ...balance }, read)).toEqual(balance);
  expect(store().getColorGrading("a")).toMatchObject(balance);
  expect(await roundTrip("color.reset", source, read)).toBeUndefined();
  expect(store().getColorGrading("a")).toEqual({});
});

it("uses the same blend modes and percent scale as the inspector",async () => {
  // Match BlendingSection and the renderer's effective defaults on an unedited clip.
  expect(await roundTrip("clip.blend",{ ...source,mode:"multiply" },()=>clip().blendMode ?? "normal")).toBe("multiply");
  expect(await roundTrip("clip.blendOpacity",{ ...source,percent:67 },()=>clip().blendOpacity ?? 100)).toBe(67);
});

it("edits curves, wheels and HSL bands without resetting the other grade settings",async () => {
  const read = () => clip().colorGrading;
  const shift = { r:0.3,g:-0.1,b:-0.1 };
  expect(await roundTrip("color.wheel",{ ...source,range:"shadows", ...shift },read))
    .toMatchObject({ colorWheels:{ shadows:shift } });
  const lgg = { shadowsLift:0.2,midtonesGamma:1.4,highlightsGain:1.1 };
  expect(await roundTrip("color.liftGammaGain",{ ...source,...lgg },read))
    .toMatchObject({ colorWheels:{...lgg,shadows:shift} });
  const points = [{x:0,y:0},{x:0.3,y:0.6},{x:1,y:1}];
  expect(await roundTrip("color.curve",{ ...source,channel:"red",points },read)).toMatchObject({ curves:{red:points} });
  expect((await roundTrip("color.hsl",{ ...source,band:2,hue:30,saturation:15,luminance:-5 },read))?.hsl?.hue)
    .toEqual([0,0,30,0,0,0,0,0]);
  expect(await roundTrip("color.copy",{ ...source,ids:["b","c"] },()=>[clip("b").colorGrading,clip("c").colorGrading]))
    .toEqual([read(),read()]);
  await expect(run("color.curve",{...source,channel:"blue",points:[...points].reverse()})).rejects.toThrow(/increasing/);
});

it("appends, replaces and clears effect stacks with independent ids in one undo step per batch",async () => {
  await run("effect.add",{...source,type:"brightness",settings:{value:40}});
  await run("effect.add",{clipId:"b",type:"blur",settings:{radius:4}});
  const ids = ["b","c"];
  const read = () => ids.map(id=>clip(id).effects.map(e=>e.type));
  expect(await roundTrip("effect.batch",{...source,ids,mode:"append"},read)).toEqual([["blur","brightness"],["brightness"]]);
  expect(await roundTrip("effect.batch",{...source,ids,mode:"replace"},read)).toEqual([["brightness"],["brightness"]]);
  expect(new Set(["a",...ids].map(id=>clip(id).effects[0].id)).size).toBe(3);
  expect(await roundTrip("effect.batch",{...source,ids,mode:"clear"},read)).toEqual([[],[]]);
  expect(clip().effects[0].params).toEqual({value:40});
});

it("keeps the entire lower-third recipe and its generated overlays in a single stage", async () => {
  const templateId = "branding-lower-third";
  const overrides = { name: "Ada", role: "Director" };
  const recipe = () => ({
    applied: clip().metadata?.appliedTemplates, text: text().map(title => title.text).sort(), shapes: shapes().length,
  });
  const before = recipe();
  const added = await roundTrip("recipe.apply", { ...source, templateId, overrides }, recipe);
  expect(added).toMatchObject({ applied: [{ templateId }], text: ["Ada", "Director"], shapes: 1 });
  const applicationId = added.applied![0].applicationId;
  expect(await roundTrip("recipe.update",{...source,applicationId,overrides:{name:"Bo",role:"Editor"}},recipe))
    .toMatchObject({text:["Bo","Editor"]});
  expect(await roundTrip("recipe.remove", { ...source, applicationId }, recipe)).toEqual(before);
});

it("creates a real crossfade between adjacent cuts, changes duration, then removes it", async () => {
  const read = () => main().transitions;
  const [transition] = await roundTrip("transition.add", {
    ...source, rightClipId: "b", type: "crossfade", duration: 0.5, settings: { curve: "ease" },
  }, read);
  expect(transition).toMatchObject({ clipAId: "a", clipBId: "b", duration: 0.5, params: { curve: "ease" } });
  const key = { transitionId: transition.id };
  expect(await roundTrip("transition.update", { ...key, type: "crossfade", duration: 1 }, read))
    .toMatchObject([{ duration: 1 }]);
  expect(await roundTrip("transition.remove", key, read)).toEqual([]);
});

it("round-trips a marker's position, label and color", async () => {
  const read = () => timeline().markers;
  const [marker] = await roundTrip("marker.add", { time: 1, label: "Start", color: "#aa0011" }, read);
  expect(marker).toMatchObject({ time: 1, label: "Start", color: "#aa0011" });
  const key = { markerId: marker.id };
  const changed = { time: 2, label: "Speech", color: "#44bb00" };
  expect(await roundTrip("marker.update", { ...key, ...changed }, read)).toMatchObject([changed]);
  expect(await roundTrip("marker.remove", key, read)).toEqual([]);
});

it("creates a title then edits its content, style and animation in independent stages", async () => {
  const [title] = await roundTrip("text.add", { ...overlay, text: "Title", style: { fontSize: 42 } }, text);
  expect(title).toMatchObject({ ...overlay, text: "Title", style: { fontSize: 42 } });
  const target = { clipId: title.id };
  expect(await roundTrip("text.content", { ...target, text: "New" }, text)).toMatchObject([{ text: "New" }]);
  const style = { fontSize: 52, color: "#123456", textDecoration: "underline" };
  expect(await roundTrip("text.style", { ...target, style }, text)).toMatchObject([{ text: "New", style }]);
  expect(await roundTrip("text.style", { ...target, style: { textDecoration: "none" } }, text))
    .toMatchObject([{ style: { ...style, textDecoration: "none" } }]);
  await expect(run("text.style", { ...target, style: { textDecoration: "unknown" } })).rejects.toThrow();
  const animation = { preset: "fade", inDuration: 0.2, outDuration: 0.3 };
  expect(await roundTrip("text.animate", { ...target, ...animation }, text)).toMatchObject([{ animation }]);
});

it("creates and retimes a shape, splits the range, then removes the second half", async () => {
  const [shape] = await roundTrip("shape.add", { ...overlay, type: "rectangle" }, shapes);
  expect(shape).toMatchObject({ ...overlay, shapeType: "rectangle" });
  const target = { clipId: shape.id };
  const timing = { startTime: 2, duration: 5 };
  expect(await roundTrip("overlay.timing", { ...target, ...timing }, shapes)).toMatchObject([timing]);
  const split = await roundTrip("overlay.split", { ...target, time: 4 }, shapes);
  expect(split).toMatchObject([{ startTime: 2, duration: 2 }, { startTime: 4, duration: 3 }]);
  expect(await roundTrip("overlay.remove", { clipId: split[1].id }, shapes)).toEqual([split[0]]);
});

it("turns SRT into bound editable text with a reversible style preset", async () => {
  const srt = "1\n00:00:00,500 --> 00:00:01,500\nSpeech\n\n2\n00:00:02,000 --> 00:00:03,000\nCut\n";
  const cues = await roundTrip("captions.import", { ...source, text: srt }, text);
  expect(cues).toMatchObject([
    { text: "Speech", startTime: 0.5, duration: 1, metadata: { captionSourceClipId: "a" } },
    { text: "Cut", startTime: 2, duration: 1, metadata: { captionSourceClipId: "a" } },
  ]);
  expect(rows().find(row => row.role === "captions")?.groupId).toBe(main().groupId);
  expect((await roundTrip("captions.style", { preset: "bold" }, text)).map(title => title.style.fontFamily))
    .toEqual(["Impact", "Impact"]);
  expect(await store().exportSRT()).toContain("00:00:00,500 --> 00:00:01,500");
});

it("uses the editor clipboard without copying media and pastes at the requested timeline position", async () => {
  await run("clipboard.copy", { ids: ["a"] });
  expect(store().clipboard).toHaveLength(1);
  expect(store().canUndo()).toBe(false);
  const pasted = await roundTrip("clipboard.paste", { trackId: "top", time: 3 },
    () => store().getTrack("top")!.clips.map(c => [c.startTime, c.duration, c.mediaId, c.inPoint, c.outPoint]));
  expect(pasted).toEqual([[3, 4, "asset", 2, 6]]);
  expect(store().getTrack("top")!.clips[0].id).not.toBe("a");
  expect(store().project.mediaLibrary.items).toHaveLength(1);
});
