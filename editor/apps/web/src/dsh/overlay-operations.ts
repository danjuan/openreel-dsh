import {
  defaultMotionShaderParams, EASING_TYPES, generateDefaultControlPoints, MOTION_SHADER_LIBRARY, stickerLibrary,
  SVG_ANIMATION_PRESETS, textAnimationEngine, type ClipMotionPath, type GSAPMotionPathPoint, type Keyframe,
} from "@openreel/core";
import { isBuiltInMotionPreset, listAvailablePresets, motionPresetKeyframes } from "../services/motion-presets";
import { useProjectStore } from "../stores/project-store";
import { insertTimelineOverlay } from "../stores/project/insert-timeline-overlay";
import { checkParams, operation, pick, seconds, duration, target, track, string, number, type Args, type Spec } from "./operation-schema";

const store = useProjectStore.getState;
const edit = (params: Spec, run: (args: Args) => unknown) => operation("edit", params, run);
const clip = (a: Args) => string(a, "clipId");
const placement = { ...track, startTime: seconds, duration };
const emojiIds = stickerLibrary.getAllEmojis().map(e => e.id);
const svgAnimations = SVG_ANIMATION_PRESETS.map(p => p.id);
const shaders = MOTION_SHADER_LIBRARY.map(s => s.id);
const fills = MOTION_SHADER_LIBRARY.filter(s => s.category === "fill").map(s => s.id);
const textPresets = textAnimationEngine.getAvailablePresets();
const motionPresets = listAvailablePresets().filter(p => isBuiltInMotionPreset(p.id));
const emphasisTypes = ["none", "pulse", "heartbeat", "flash", "glow", "breathe", "shake", "bounce", "float",
  "vibrate", "wave", "spin", "swing", "wobble", "tilt", "tada", "jello", "rubber-band", "flicker",
  "zoom-pulse", "focus-zoom", "ken-burns", "pan-left", "pan-right", "pan-up", "pan-down"] as const;
const keyframe = { ...target, property: "position.x|position.y|scale.x|scale.y|rotation|opacity", time: seconds };

// Only static, self-contained geometry is imported. Never interpolate a tool
// argument into SVG markup or resolve an external image, script or stylesheet.
const paths = {
  arrow: "M8 40H60V16L96 50 60 84V60H8Z",
  check: "M6 50L20 36 40 56 80 16 94 30 40 84Z",
  play: "M20 8L92 50 20 92Z",
  heart: "M50 91L11 52C-14 19 25-9 50 20C75-9 114 19 89 52Z",
  speech: "M6 10H94V72H45L18 94V72H6Z",
};

function place<T>(a: Args, create: (id: string, start: number, length: number) => T | null) {
  const start = number(a, "startTime"), length = number(a, "duration");
  if (start + length > 86400) throw new Error("The overlay must fit within one day.");
  return insertTimelineOverlay(start, length, id => create(id, start, length), string(a, "trackId"));
}

function color(value: unknown): string {
  if (typeof value !== "string" || !/^#(?:[a-f0-9]{6}|[a-f0-9]{8})$/i.test(value)) {
    throw new Error("Choose a hex color, #RRGGBB or #RRGGBBAA.");
  }
  return value;
}

function style(a: Args) {
  const shape = store().getShapeClip(clip(a));
  if (!shape) throw new Error("Select a shape.");
  if (Object.keys(a).length < 2) throw new Error("Choose at least one style setting.");
  if (a.cornerRadius !== undefined && shape.shapeType !== "rectangle") throw new Error("Select a rectangle.");
  const { fill, stroke, shadow } = shape.style;
  const dash = a.strokeStyle === "dotted" ? [2, 2] : a.strokeStyle === "dashed" ? [5, 5] : undefined;
  return store().updateShapeStyle(shape.id, {
    fill: {
      ...fill,
      ...(a.fillColor !== undefined && { type: "solid", color: color(a.fillColor) }),
      opacity: number(a, "fillOpacity") ?? fill.opacity,
    },
    stroke: {
      ...stroke,
      ...(a.strokeStyle !== undefined && { dashArray: dash }),
      ...(a.strokeColor !== undefined && { color: color(a.strokeColor) }),
      width: number(a, "strokeWidth") ?? stroke.width,
      opacity: number(a, "strokeOpacity") ?? stroke.opacity,
    },
    ...(a.cornerRadius !== undefined && { cornerRadius: number(a, "cornerRadius") }),
    ...(Object.keys(a).some(key => key.startsWith("shadow")) && {
      shadow: {
        ...shadow,
        color: color(a.shadowColor ?? shadow?.color ?? "#000000"),
        blur: number(a, "shadowBlur") ?? shadow?.blur ?? 0,
        offsetX: number(a, "shadowX") ?? shadow?.offsetX ?? 0,
        offsetY: number(a, "shadowY") ?? shadow?.offsetY ?? 0,
      },
    }),
  });
}

// Use only packaged definitions, not the generated-shader registry. No GLSL,
// texture or source field is accepted, even inside a named material setting.
function shader(a: Args) {
  const def = MOTION_SHADER_LIBRARY.find(d => d.id === a.shaderId);
  if (!def) throw new Error("Select a built-in material.");
  const params = defaultMotionShaderParams(def);
  for (const [key, value] of Object.entries(a.settings ?? {})) {
    const spec = def.params.find(p => p.name === key);
    if (!spec) throw new Error("Unknown material setting.");
    if (spec.type === "color") params[key] = color(value);
    else if (typeof value === "number" && Number.isFinite(value) && value >= spec.min && value <= spec.max) params[key] = value;
    else throw new Error("Material setting out of range: " + key);
  }
  return { shaderId: def.id, params };
}

function textMotion(a: Args) {
  const preset = pick(a.preset, textPresets);
  const { clipId, inDuration, outDuration, fadeStart, fadeEnd, preset: _preset, ...params } = a;
  if (fadeStart !== undefined || fadeEnd !== undefined) params.fadeOpacity = { start: fadeStart ?? 0, end: fadeEnd ?? 1 };
  const defaults = textAnimationEngine.createAnimationPreset(preset).params;
  for (const key of Object.keys(params)) {
    if (!Object.hasOwn(defaults, key)) throw new Error("Parameter not available for this preset: " + key);
  }
  if (preset.startsWith("slide-") && number(a, "slideDistance") > 1) throw new Error("Slide distance must be at most 1.");
  return store().applyTextAnimationPreset(clipId as string, preset, inDuration as number, outDuration as number, params);
}

function setKeyframe(a: Args, remove: boolean) {
  const p = store(), id = clip(a);
  const item = p.getShapeClip(id) ?? p.getSVGClip(id) ?? p.getStickerClip(id) ?? p.getTextClip(id);
  const property = string(a, "property"), time = number(a, "time");
  if (!item || time > item.duration) throw new Error("Choose a time within an overlay.");
  const same = (k: Keyframe) => k.property === property && k.time === time;
  const existing = item.keyframes.find(same);
  const keyframes = item.keyframes.filter(k => !same(k));
  if (remove) {
    if (!existing) throw new Error("No keyframe at this time.");
  } else {
    const value = number(a, "value");
    if (property === "opacity" && (value < 0 || value > 1)) throw new Error("Opacity must be between 0 and 1.");
    keyframes.push({ id: existing?.id ?? crypto.randomUUID(), property, time, value, easing: pick(a.easing, EASING_TYPES) });
    keyframes.sort((x, y) => x.time - y.time);
  }
  return p.updateOverlayClipTiming(id, { keyframes });
}

function visual(id: string) {
  const p = store();
  const item = p.getClip(id) ?? p.getTextClip(id) ?? p.getShapeClip(id) ?? p.getSVGClip(id) ?? p.getStickerClip(id);
  if (!item || ("mediaId" in item && p.getMediaItem(item.mediaId)?.type === "audio")) throw new Error("Choose a visual clip.");
  return item;
}

function emphasis(a: Args) {
  const item = visual(clip(a)), type = pick(a.type, emphasisTypes);
  const startTime = number(a, "startTime") ?? 0, animationDuration = number(a, "animationDuration");
  if (startTime >= item.duration || startTime + (animationDuration ?? 0) > item.duration) {
    throw new Error("The emphasis interval must fit the selected clip.");
  }
  if (type !== "focus-zoom" && [a.focusX, a.focusY, a.zoomScale, a.holdDuration].some(n => n !== undefined)) {
    throw new Error("Only focus-zoom accepts focus or zoom settings.");
  }
  return store().updateClipEmphasisAnimation(item.id, {
    type, speed: number(a, "speed") ?? 1, intensity: number(a, "intensity") ?? 1,
    loop: typeof a.loop === "boolean" ? a.loop : type !== "focus-zoom" && type !== "ken-burns",
    startTime, animationDuration,
    ...(type === "focus-zoom" && {
      focusPoint: { x: number(a, "focusX") ?? 0.5, y: number(a, "focusY") ?? 0.5 },
      zoomScale: number(a, "zoomScale") ?? 1.5, holdDuration: number(a, "holdDuration") ?? 0.3,
    }),
  });
}

function presetMotion(a: Args, remove: boolean) {
  const item = visual(clip(a));
  const preset = remove ? undefined : motionPresets.find(p => p.id === a.preset);
  if (!remove && !preset) throw new Error("Select a built-in motion preset.");
  const category = preset?.category ?? pick(a.category, ["entrance", "exit", "emphasis"] as const);
  const keyframes = motionPresetKeyframes(item, category, preset, number(a, "duration"), store().project.settings);
  if (remove && keyframes.length === item.keyframes.length) throw new Error("No preset in this category.");
  if ("mediaId" in item) return store().updateClipKeyframes(item.id, keyframes);
  return store().updateOverlayClipTiming(item.id, { keyframes });
}

// Times are fractions of clip duration. The editor stores media offsets in
// project pixels and graphic offsets as fractions of the canvas.
function checkedPoints(raw: unknown[]) {
  if (raw.length < 2 || raw.length > 512) throw new Error("Use 2 to 512 motion path points.");
  const xy = { x: "number -100000 100000", y: "number -100000 100000" };
  let previous = -1;
  for (const [index, item] of raw.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Expected a point.");
    const point = item as Args;
    checkParams({ ...xy, time: "number 0 1", controlPoints: "object?" }, point);
    const time = number(point, "time");
    if (time <= previous || (index === 0 && time !== 0) || (index === raw.length - 1 && time !== 1)) {
      throw new Error("Point times must increase strictly from 0 to 1.");
    }
    previous = time;
    if (point.controlPoints) {
      const cp = point.controlPoints as Args;
      checkParams({ cp1: "object", cp2: "object" }, cp);
      checkParams(xy, cp.cp1 as Args);
      checkParams(xy, cp.cp2 as Args);
    }
  }
  return generateDefaultControlPoints(raw as GSAPMotionPathPoint[]);
}

function motion(a: Args, clear: boolean) {
  const item = visual(clip(a)), existing = item.transform.motionPath;
  const width = "mediaId" in item ? 1 : store().project.settings.width;
  if (!existing && (clear || a.enabled === false)) throw new Error("No motion path on this clip.");
  const motionPath: ClipMotionPath | undefined = clear ? undefined : {
    enabled: Boolean(a.enabled),
    pathType: a.pathType ? pick(a.pathType, ["linear", "bezier", "catmull-rom"] as const) : existing?.pathType ?? "bezier",
    showPath: typeof a.showPath === "boolean" ? a.showPath : existing?.showPath ?? true,
    autoOrient: typeof a.autoOrient === "boolean" ? a.autoOrient : existing?.autoOrient ?? false,
    alignOrigin: existing?.alignOrigin ?? [0.5, 0.5],
    points: a.points ? checkedPoints(a.points as unknown[]) : existing?.points ??
      generateDefaultControlPoints([{ x: 0, y: 0, time: 0 }, { x: 100 / width, y: 0, time: 1 }]),
  };
  if ("mediaId" in item) return store().updateClipTransform(item.id, { motionPath });
  if ("text" in item) return store().updateTextTransform(item.id, { motionPath });
  return store().updateShapeTransform(item.id, { motionPath });
}

export const overlayOperations = {
  "clip.emphasis": edit({
    ...target, type: emphasisTypes.join("|"), speed: "number 0.1 3?", intensity: "number 0.1 2?", loop: "boolean?",
    startTime: seconds + "?", animationDuration: duration + "?", focusX: "number 0 1?", focusY: "number 0 1?",
    zoomScale: "number 1.1 3?", holdDuration: "number 0 1?",
  }, emphasis),
  "motion.path": edit({ ...target, enabled: "boolean", pathType: "linear|bezier|catmull-rom?",
    points: "array?", showPath: "boolean?", autoOrient: "boolean?" }, a => motion(a, false)),
  "motion.clearPath": operation("review", target, a => motion(a, true)),
  "motion.preset": edit({ ...target, preset: motionPresets.map(p => p.id).join("|"), duration: "number 0.05 86400?" },
    a => presetMotion(a, false)),
  "motion.removePreset": operation("review", { ...target, category: "entrance|exit|emphasis" }, a => presetMotion(a, true)),
  "sticker.add": edit({ ...placement, stickerId: emojiIds.join("|") }, a => {
    const emoji = stickerLibrary.getEmoji(pick(a.stickerId, emojiIds));
    if (!emoji) throw new Error("Choose a built-in emoji.");
    return place(a, (id, start, length) => store().createStickerClip(stickerLibrary.createEmojiClip(emoji, id, start, length)));
  }),
  "svg.add": edit({ ...placement, icon: Object.keys(paths).join("|") }, a => {
    const path = paths[pick(a.icon, Object.keys(paths)) as keyof typeof paths];
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100"><path fill="#ffffff" d="' + path + '"/></svg>';
    return place(a, (id, start, length) => store().importSVG(svg, id, start, length));
  }),
  "svg.color": edit({ ...target, colorMode: "none|tint|replace", tintColor: "string?", tintOpacity: "number 0 1?" }, a => {
    const svg = store().getSVGClip(clip(a));
    if (!svg) throw new Error("Select an SVG clip.");
    return store().updateSVGClip(svg.id, { colorStyle: {
      colorMode: pick(a.colorMode, ["none", "tint", "replace"] as const),
      tintColor: color(a.tintColor ?? svg.colorStyle?.tintColor ?? "#ffffff"),
      tintOpacity: number(a, "tintOpacity") ?? svg.colorStyle?.tintOpacity ?? 1,
    } });
  }),
  "svg.animate": edit({ ...target, edge: "in|out", type: svgAnimations.join("|"), duration: "number 0.1 3" }, a => {
    const svg = store().getSVGClip(clip(a));
    if (!svg) throw new Error("Select an SVG clip.");
    const key = a.edge === "in" ? "entryAnimation" : "exitAnimation";
    return store().updateSVGClip(svg.id, { [key]: {
      type: pick(a.type, svgAnimations), duration: number(a, "duration"), easing: svg[key]?.easing ?? "ease-out",
    } });
  }),
  "shape.style": edit({
    ...target, fillColor: "string?", fillOpacity: "number 0 1?", strokeColor: "string?", strokeWidth: "number 0 50?",
    strokeStyle: "solid|dashed|dotted?", strokeOpacity: "number 0 1?", cornerRadius: "number 0 100?",
    shadowColor: "string?", shadowX: "number -50 50?", shadowY: "number -50 50?", shadowBlur: "number 0 50?",
  }, style),
  "shape.shader": edit({ ...target, shaderId: fills.join("|"), settings: "object?" }, a => {
    const shape = store().getShapeClip(clip(a));
    if (!shape) throw new Error("Select a shape.");
    return store().updateShapeStyle(shape.id, { fill: { ...shape.style.fill, type: "shader", shader: shader(a) } });
  }),
  // The editor only supports removing this obsolete setting. Enabling it
  // would make video export fail its legacy-effect preflight.
  "text.behind": edit(target, a => {
    if (!store().getTextClip(clip(a))?.behindSubject) throw new Error("Select legacy text behind a subject to remove this effect.");
    return store().updateTextBehindSubject(clip(a), false);
  }),
  "text.shader": edit({ ...target, shaderId: ["none", ...shaders].join("|"), progress: "number 0 1?", settings: "object?" }, a => {
    if (a.shaderId === "none") {
      if (a.settings || a.progress !== undefined) throw new Error("Remove the parameters when disabling a material.");
      return store().updateTextStyle(clip(a), { shader: undefined });
    }
    return store().updateTextStyle(clip(a), { shader: { ...shader(a), progress: number(a, "progress") ?? 0.5 } });
  }),
  "text.motion": edit({
    ...target, preset: textPresets.join("|"), inDuration: "number 0 5?", outDuration: "number 0 5?",
    easing: EASING_TYPES.join("|") + "?", fadeStart: "number 0 1?", fadeEnd: "number 0 1?",
    slideDistance: "number 0.05 500?", scaleFrom: "number 0 2?", scaleTo: "number 0 2?", blurAmount: "number 0 100?",
    bounceHeight: "number 0.01 0.5?", bounceCount: "integer 1 10?", rotateAngle: "number -720 720?",
    waveAmplitude: "number 0.005 0.1?", waveFrequency: "number 0.5 5?", shakeIntensity: "number 0.001 0.05?",
    shakeSpeed: "number 5 50?", popOvershoot: "number 1 2?", glitchIntensity: "number 0.005 0.1?",
    glitchSpeed: "number 1 30?", splitDirection: "horizontal|vertical?", flipAxis: "x|y?",
    rainbowSpeed: "number 0.1 10?", wordDelay: "number 0.01 5?",
  }, textMotion),
  "overlay.trim": edit({ ...target, edge: "in|out", time: seconds }, a =>
    store().trimOverlayToPlayhead(clip(a), number(a, "time"), a.edge === "in")),
  "overlay.keyframe": edit({ ...keyframe, value: "number -10000 10000", easing: EASING_TYPES.join("|") }, a =>
    setKeyframe(a, false)),
  "overlay.removeKeyframe": operation("review", keyframe, a => setKeyframe(a, true)),
};
