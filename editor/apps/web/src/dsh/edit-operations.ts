import {
  EASING_TYPES, SHAPE_TYPES, TRANSITION_TYPES, recordTrackEdit, getAvailableBlendModes,
  DEFAULT_COLOR_WHEELS, DEFAULT_HSL, DEFAULT_CURVES,
  type Keyframe, type TextStyle, type Transform,
} from "@openreel/core";
import { useProjectStore } from "../stores/project-store";
import { validCanvasColor, validMediaLabel } from "../services/draft-fields";
import {
  DEFAULT_EQ_BANDS, validateCompressor, validateDelay, validateEQBand, validateNoiseReduction, validateReverb,
} from "../bridges/audio-bridge-effects";
import { audibleTarget } from "./audio-operations";
import { assertSpeedEditable } from "./speed-operations";
import { applyRippleTrim } from "./ripple-trim";
import { useTimelineStore } from "../stores/timeline-store";
import { duplicateTimelineItem } from "../utils/timeline-item-actions";
import { checkParams, operation, number, string, pick, duration, seconds, target, track,
  flag, type Args, type Spec } from "./operation-schema";

const store = useProjectStore.getState;
const edit = (params: Spec, fn: (a: Args) => unknown) => operation("edit", params, fn);
const review = (params: Spec, fn: (a: Args) => unknown) => operation("review", params, fn);
const clip = (a: Args) => string(a, "clipId");
const row = (a: Args) => string(a, "trackId");
const id = (a: Args) => string(a, "effectId");
const data = (a: Args) => a.settings as Args;

// Resolve the same defaults and limits as AudioEffectsSection before saving.
// Merge partial edits first so changing one slider preserves all the others.
function audioSettings(type: string, patch: Args, current: Args = {}): Args {
  const params = { ...current, ...patch };
  const numeric = (values: Args, keys: string[]) => {
    for (const key of keys) {
      if (values[key] !== undefined && !Number.isFinite(values[key])) throw new Error("Invalid audio setting: " + key);
    }
  };
  if (type === "eq") {
    const bands = params.bands ?? DEFAULT_EQ_BANDS;
    if (!Array.isArray(bands)) throw new Error("Expected EQ bands.");
    return { bands: bands.map(band => {
      if (!band || typeof band !== "object" || Array.isArray(band)) throw new Error("Expected an EQ band.");
      numeric(band, ["frequency", "gain", "q"]);
      return validateEQBand(band);
    }) };
  }
  if (type === "compressor") {
    numeric(params, ["threshold", "ratio", "attack", "release", "knee"]);
    return { ...validateCompressor(params) };
  }
  if (type === "delay") {
    numeric(params, ["time", "feedback", "wetLevel"]);
    return { ...validateDelay(params) };
  }
  if (type === "reverb") {
    numeric(params, ["roomSize", "damping", "wetLevel", "dryLevel", "preDelay"]);
    return { ...validateReverb(params) };
  }
  if (type === "noiseReduction") {
    numeric(params, ["threshold", "reduction", "attack", "release"]);
    return { ...validateNoiseReduction(params) };
  }
  return patch;
}
const effect = { ...target, effectId: "string" };
const trackFlag = { ...track, ...flag };
const overlay = { ...track, startTime: seconds, duration };
const blendModes = getAvailableBlendModes();
const grade = (a:Args) => store().getColorGrading(clip(a));
const updateGrade = (a:Args, settings:Parameters<ReturnType<typeof store>["updateColorGrading"]>[1]) =>
  store().updateColorGrading(clip(a),settings);
const shift = "number -1 1";
const videoTypes = ["brightness","contrast","saturation","grayscale","sepia","invert","hue","blur",
  "sharpen","vignette","grain","temperature","tint","tonal","chromaKey","shadow","glow",
  "motion-blur","radial-blur","chromatic-aberration"] as const;

function dispatch(type: string, params: Args) {
  return store().executeAction({ type, id: crypto.randomUUID(), timestamp: Date.now(), params });
}

function transform(a: Args) {
  const patch = data(a);
  const coordinate = "number -100000 100000";
  checkParams({ position: "object?", scale: "object?", anchor: "object?", rotation: coordinate + "?",
    opacity: "number 0 1?", borderRadius: "number 0 8192?", fitMode: "contain|cover|stretch|none?",
    perspective: "number 0 100000?", rotate3d: "object?", transformStyle: "flat|preserve-3d?", crop: "object?" }, patch);
  for (const key of ["position", "scale", "anchor"]) {
    if (patch[key]) checkParams({ x: coordinate, y: coordinate }, patch[key] as Args);
  }
  if (patch.rotate3d) checkParams({ x: coordinate, y: coordinate, z: coordinate }, patch.rotate3d as Args);
  if (patch.crop) checkParams({ x: coordinate, y: coordinate, width: "number 0 100000", height: "number 0 100000" }, patch.crop as Args);
  const changes: Partial<Transform> = patch;
  if (store().getClip(clip(a))) return store().updateClipTransform(clip(a), changes);
  if (store().getTextClip(clip(a))) return store().updateTextTransform(clip(a), changes);
  return store().updateShapeTransform(clip(a), changes);
}

function keyframes(a: Args) {
  const list = a.keyframes as Args[];
  const frames = list.map(k => {
    if (!k || typeof k !== "object") throw new Error("Invalid keyframe.");
    const { id = crypto.randomUUID(), property, time, easing, value } = k;
    checkParams({ id: "string", property: "string", time: seconds, easing: EASING_TYPES.join("|") },
      { id, property, time, easing });
    if (value === undefined || typeof value === "string" && value.length > 256 ||
        typeof property !== "string" || !/^[a-zA-Z][a-zA-Z0-9_.-]*$/.test(property) ||
        /constructor|prototype/i.test(property)) throw new Error("Invalid keyframe property or value.");
    return { ...k, id } as unknown as Keyframe;
  });
  return store().getTextClip(clip(a)) ? store().updateTextClipKeyframes(clip(a), frames) :
    store().updateClipKeyframes(clip(a), frames);
}

function textStyle(a: Args): Partial<TextStyle> {
  const style = (a.style ?? {}) as Args;
  checkParams({ fontFamily:"string?", fontSize:"number 1 2048?", fontWeight:"value?",
    fontStyle:"normal|italic?", textDecoration:"none|underline|line-through|overline?",
    color:"string?", backgroundColor:"string?", strokeColor:"string?",
    strokeWidth:"number 0 200?", shadowColor:"string?", shadowBlur:"number 0 200?",
    shadowOffsetX:"number -1024 1024?", shadowOffsetY:"number -1024 1024?",
    textAlign:"left|center|right?", lineHeight:"number 0 100?", letterSpacing:"number -500 500?" }, style);
  return style;
}

export const editOperations = {
  undo: edit({}, () => store().undo()),
  redo: edit({}, () => store().redo()),
  "draft.rename": edit({ name: "string" }, a => store().renameProject(string(a, "name").trim())),
  "draft.settings": edit({ width: "integer 1 16384", height: "integer 1 16384", frameRate: "number 1 240?" },
    a => store().updateSettings(a)),
  "draft.background": edit({ mode: "blur|color|none", color: "string?" }, a => {
    const mode = pick(a.mode, ["blur","color","none"] as const);
    const color = string(a, "color");
    if (mode === "color" ? !validCanvasColor(color) : color !== undefined) {
      throw new Error("Supply a #RRGGBB color only for color mode.");
    }
    return store().setCanvasBackground(mode === "none" ? undefined : mode, color);
  }),
  "media.rename": edit({ mediaId: "string", name: "string" }, a => {
    const name = string(a, "name");
    if (!validMediaLabel(name)) throw new Error("Enter a non-empty media name without control characters.");
    return store().renameMedia(string(a, "mediaId"), name.trim());
  }),
  "media.remove": review({ mediaId: "string" }, a => {
    const mediaId = string(a, "mediaId");
    const refs = store().project.timeline.tracks.flatMap(t => t.clips.filter(c => c.mediaId === mediaId));
    return store().deleteMedia(mediaId, refs.map(c => c.id));
  }),
  "track.add": edit({ type: "video|audio|image|text|graphics", position: "integer 0 5000?", name: "string?" }, a =>
    store().addTrack(pick(a.type, ["video","audio","image","text","graphics"]), number(a, "position"),
      { mode: "standard", name: string(a, "name") })),
  "track.duplicate": edit(track, a => store().duplicateTrack(row(a))),
  "track.remove": review(track, a => store().removeTrack(row(a))),
  "track.rename": edit({ ...track, name: "string" }, a => store().renameTrack(row(a), string(a, "name"))),
  "track.reorder": edit({ ...track, position: "integer 0 5000" }, a => store().reorderTrack(row(a), number(a, "position"))),
  "track.lock": edit(trackFlag, a => store().lockTrack(row(a), Boolean(a.enabled))),
  "track.hide": edit(trackFlag, a => store().hideTrack(row(a), Boolean(a.enabled))),
  "track.mute": edit(trackFlag, a => store().muteTrack(row(a), Boolean(a.enabled))),
  "track.solo": edit(trackFlag, a => store().soloTrack(row(a), Boolean(a.enabled))),
  "track.group": edit({ ...track, partnerTrackId: "string?" }, a => {
    const before = store().project.timeline.tracks;
    const changed = store().groupTracks(row(a), string(a, "partnerTrackId"));
    if (changed) recordTrackEdit(store().actionHistory, before, store().project.timeline.tracks, "Group tracks");
    return changed;
  }),
  "track.consolidate": edit(track, a => store().consolidateTrack(row(a))),
  "clip.duplicate": edit(target, a => duplicateTimelineItem(store(), clip(a))),
  "clip.closeGap": edit(target, a => store().closeGapBeforeClip(clip(a))),
  "clip.rippleTrim": edit({ ...target, edge: "start|end", seconds: duration }, a =>
    applyRippleTrim(clip(a), pick(a.edge, ["start", "end"] as const), number(a, "seconds"))),
  "clip.slip": edit({ ...target, delta: "number -86400 86400" }, a => store().slipClip(clip(a), number(a,"delta"))),
  "clip.slide": edit({ ...target, delta: "number -86400 86400" }, a => store().slideClip(clip(a), number(a,"delta"))),
  "clip.roll": edit({ ...target, rightClipId:"string", delta:"number -86400 86400" },
    a => store().rollEdit(clip(a), string(a,"rightClipId"), number(a,"delta"))),
  "clip.transform": edit({ ...target, settings: "object" }, transform),
  "clip.opacity": edit({ ...target, opacity: "number 0 1" }, a => transform({ ...a, settings:{ opacity:a.opacity } })),
  "clip.blend": edit({ ...target, mode:blendModes.join("|") }, a => store().updateClipBlendMode(clip(a),pick(a.mode,blendModes))),
  "clip.blendOpacity": edit({ ...target, percent:"number 0 100" }, a => store().updateClipBlendOpacity(clip(a),number(a,"percent"))),
  "clip.speed": edit({ ...target, speed:"number 0.1 20" }, a => {
    assertSpeedEditable(clip(a));
    return dispatch("clip/setSpeed", a);
  }),
  "clip.reverse": edit({ ...target, reversed:"boolean" }, a => {
    assertSpeedEditable(clip(a));
    return dispatch("clip/setReverse", a);
  }),
  "clip.pitch": edit({ ...target, pitchCorrection:"boolean" }, a => dispatch("clip/setPitchCorrection", a)),
  "clip.keyframes": edit({ ...target, keyframes:"array" }, keyframes),
  "audio.separate": edit(target, a => store().separateAudio(clip(a))),
  "audio.unlink": edit(target, a => store().unlinkAudio(clip(a))),
  "audio.volume": edit({ ...target, volume:"number 0 4" }, a => dispatch("audio/setVolume", a)),
  "audio.fade": edit({ ...target, fadeIn: seconds+"?", fadeOut: seconds+"?" }, a => {
    const c = store().getClip(clip(a));
    if (!c || (a.fadeIn === undefined && a.fadeOut === undefined) ||
        Math.max(Number(a.fadeIn ?? 0),Number(a.fadeOut ?? 0)) > c.duration / 2) throw new Error("Fade must fit half the clip.");
    return dispatch("audio/setFade", a);
  }),
  "audio.add": edit({ ...target, type:"eq|compressor|reverb|delay|noiseReduction", settings:"object" }, a => {
    const type = string(a,"type");
    return store().addAudioEffect(clip(a), { id: crypto.randomUUID(), type, params:audioSettings(type, data(a)), enabled:true });
  }),
  "audio.update": edit({ ...effect, settings:"object" }, a => {
    const existing = store().getAudioEffects(clip(a)).find(item => item.id === id(a));
    if (!existing) throw new Error("Select an audio effect on this clip.");
    return store().updateAudioEffect(clip(a), id(a), audioSettings(existing.type, data(a), existing.params));
  }),
  "audio.toggle": edit({ ...effect, ...flag }, a => store().toggleAudioEffect(clip(a), id(a), Boolean(a.enabled))),
  "audio.remove": review(effect, a => {
    if (!store().getAudioEffects(clip(a)).some(item => item.id === id(a))) {
      throw new Error("Select an audio effect on this clip.");
    }
    return store().removeAudioEffect(clip(a), id(a));
  }),
  "audio.clearDucking": edit(target, a => store().clearClipAudioDucking(audibleTarget(clip(a)).id)),
  "effect.add": edit({ ...target, type: videoTypes.join("|"), settings:"object?" }, a =>
    store().addVideoEffect(clip(a), pick(a.type,videoTypes), data(a))),
  "effect.duplicate": edit(effect, a => store().duplicateVideoEffect(clip(a), id(a))),
  "effect.update": edit({ ...effect, settings:"object" }, a => store().updateVideoEffect(clip(a), id(a), data(a))),
  "effect.toggle": edit({ ...effect, ...flag }, a => store().toggleVideoEffect(clip(a), id(a), Boolean(a.enabled))),
  "effect.remove": review(effect, a => store().removeVideoEffect(clip(a), id(a))),
  "effect.reorder": edit({ ...target, ids:"ids" }, a => store().reorderVideoEffects(clip(a), a.ids as string[])),
  "effect.copy": operation("view", target, a => store().copyEffects(clip(a))),
  "effect.paste": edit(target, a => store().pasteEffects(clip(a))),
  "effect.batch": review({ ...target, ids:"ids", mode:"append|replace|clear" }, async a => {
    const p = store(), ids = new Set(a.ids as string[]);
    const effects = p.getVideoEffects(clip(a));
    if (!ids.size || !effects.length && a.mode !== "clear") throw new Error("Choose a source effect stack and valid destinations.");
    const updated = [];
    for (const id of ids) {
      const copies = effects.map(f => ({ ...structuredClone(f), id:crypto.randomUUID() }));
      const next = a.mode === "append" ? [...p.getVideoEffects(id), ...copies] : a.mode === "clear" ? [] : copies;
      updated.push(await p.replaceVideoEffects(id,next));
    }
    return updated;
  }),
  "color.balance": edit({ ...target, temperature:"number -100 100?", tint:"number -100 100?" }, a => {
    const {clipId, ...rest} = a;
    if (!Object.keys(rest).length) throw new Error("Specify tint or temperature.");
    return store().updateColorGrading(clipId as string, rest);
  }),
  "color.reset": edit(target, a => store().resetColorGrading(clip(a))),
  "color.wheel": edit({ ...target, range:"shadows|midtones|highlights", r:shift, g:shift, b:shift }, a =>
    updateGrade(a,{colorWheels:{ ...DEFAULT_COLOR_WHEELS,...grade(a).colorWheels,
      [string(a,"range")]: { r:a.r,g:a.g,b:a.b } }})),
  "color.liftGammaGain": edit({ ...target, shadowsLift:shift, midtonesGamma:"number 0.1 4", highlightsGain:"number 0 4" }, a =>
    updateGrade(a,{colorWheels:{ ...DEFAULT_COLOR_WHEELS,...grade(a).colorWheels,
      shadowsLift:number(a,"shadowsLift"),midtonesGamma:number(a,"midtonesGamma"),highlightsGain:number(a,"highlightsGain") }})),
  "color.hsl": edit({ ...target, band:"integer 0 7", hue:"number -180 180", saturation:"number -100 100", luminance:"number -100 100" }, a => {
    const hsl = structuredClone(grade(a).hsl ?? DEFAULT_HSL);
    for (const key of ["hue","saturation","luminance"] as const) hsl[key][number(a,"band")] = number(a,key);
    return updateGrade(a,{hsl});
  }),
  "color.curve": edit({ ...target, channel:"rgb|red|green|blue", points:"array" }, a => {
    const points = a.points as {x:number;y:number}[];
    if (points.length < 2) throw new Error("Choose two or more curve points.");
    for (const [i,pt] of points.entries()) {
      checkParams({ x:"number 0 1", y:"number 0 1" },pt);
      if (i && pt.x <= points[i-1].x) throw new Error("Curve points must be sorted by increasing x.");
    }
    return updateGrade(a,{curves:{ ...DEFAULT_CURVES,...grade(a).curves,[string(a,"channel")]:points }});
  }),
  "color.copy": review({ ...target, ids:"ids" }, async a => {
    const ids = new Set(a.ids as string[]);
    if (!ids.size) throw new Error("Choose the destination clips.");
    const settings = structuredClone(grade(a)), results = [];
    for (const id of ids) results.push(await store().updateColorGrading(id,settings));
    return results;
  }),
  "recipe.apply": edit({ ...target, templateId:"string", overrides:"object?" }, a =>
    store().applyEditingTemplate(string(a,"templateId"),clip(a),a.overrides as Record<string,string>)),
  "recipe.update": edit({ ...target, applicationId:"string", overrides:"object" }, a =>
    store().updateEditingTemplateApplication(clip(a),string(a,"applicationId"),a.overrides as Record<string,string>)),
  "recipe.remove": review({ ...target, applicationId:"string" }, a => store().removeEditingTemplateApplication(clip(a),string(a,"applicationId"))),
  "transition.add": edit({ ...target, rightClipId:"string?", edge:"in|out?", type:TRANSITION_TYPES.join("|"), duration, settings:"object?" }, a =>
    store().addClipTransition({ id:crypto.randomUUID(), clipAId:clip(a), clipBId:string(a,"rightClipId"), edge:a.edge as "in"|"out"|undefined,
      type:pick(a.type,TRANSITION_TYPES), duration:number(a,"duration"), params:data(a) ?? {} })),
  "transition.update": edit({ transitionId:"string", duration, type:TRANSITION_TYPES.join("|") }, a =>
    store().updateClipTransition(string(a,"transitionId"), { duration:number(a,"duration"), type:pick(a.type,TRANSITION_TYPES) })),
  "transition.remove": review({ transitionId:"string" }, a => store().removeClipTransition(string(a,"transitionId"))),
  "marker.add": edit({ time:seconds, label:"string?", color:"string?" }, a =>
    store().addMarker(number(a,"time"),string(a,"label"),string(a,"color"))),
  "marker.update": edit({ markerId:"string", time:seconds+"?", label:"string?", color:"string?" }, a => {
    const {markerId,...rest}=a;
    return store().updateMarker(markerId as string, rest);
  }),
  "marker.remove": review({ markerId:"string" }, a => store().removeMarker(string(a,"markerId"))),
  "text.add": edit({ ...overlay, text:"string", style:"object?" }, a =>
    store().createTextClip(row(a),number(a,"startTime"),string(a,"text"),number(a,"duration"),textStyle(a))),
  "text.content": edit({ ...target, text:"string" }, a => store().updateTextContent(clip(a),string(a,"text"))),
  "text.style": edit({ ...target, style:"object" }, a => store().updateTextStyle(clip(a),textStyle(a))),
  "text.animate": edit({ ...target, preset:"string", inDuration:seconds+"?", outDuration:seconds+"?" }, a =>
    store().applyTextAnimationPreset(clip(a),pick(a.preset,store().getAvailableAnimationPresets()),number(a,"inDuration"),number(a,"outDuration"))),
  "shape.add": edit({ ...overlay, type:SHAPE_TYPES.join("|") }, a =>
    store().createShapeClip(row(a),number(a,"startTime"),pick(a.type,SHAPE_TYPES),number(a,"duration"))),
  "overlay.timing": edit({ ...target, startTime:seconds, duration }, a =>
    store().updateOverlayClipTiming(clip(a), { startTime:number(a,"startTime"), duration:number(a,"duration") })),
  "overlay.split": edit({ ...target, time:seconds }, a => store().splitOverlayClip(clip(a),number(a,"time"))),
  "overlay.remove": review(target, a => {
    const p=store(), key=clip(a);
    if (p.getTextClip(key)) return p.deleteTextClip(key);
    if (p.getShapeClip(key)) return p.deleteShapeClip(key);
    if (p.getSVGClip(key)) return p.deleteSVGClip(key);
    return p.deleteStickerClip(key);
  }),
  "captions.import": edit({ text:"string", clipId:"string?", timeBase:"clip|timeline?", maxWordsPerLine:"integer 2 11?" }, a =>
    store().importSRT(string(a,"text"), { sourceClipId:clip(a),
      timeBase:a.timeBase ? pick(a.timeBase,["clip","timeline"] as const) : a.clipId ? "clip" : "timeline",
      maxWordsPerLine:number(a,"maxWordsPerLine") ?? (a.clipId ? 5 : undefined) })),
  "captions.style": edit({ preset:"string" }, a => store().applySubtitleStylePreset(string(a,"preset"))),
  "clipboard.copy": operation("view",{ ids:"ids" },a => store().copyClips(a.ids as string[])),
  "clipboard.paste": edit({ ...track, time:seconds+"?" }, a =>
    store().pasteClips(row(a),number(a,"time") ?? useTimelineStore.getState().playheadPosition)),
};
