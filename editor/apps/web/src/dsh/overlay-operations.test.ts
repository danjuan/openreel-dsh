import "../test/install-local-storage-mock";
import { applyMotionPath, ColorGradingEngine, createClip, createTrack, stickerLibrary } from "@openreel/core";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { disposeEffectsBridge, getEffectsBridgeAsync } from "../bridges/effects-bridge";
import { createEmptyProject } from "../stores/project/project-helpers";
import { useProjectStore } from "../stores/project-store";
import { assertPiVisualExportAvailable } from "../pi/pi-legacy-visuals";
import { runOperation } from "./session";
import { overlayOperations } from "./overlay-operations";
import { editOperations } from "./edit-operations";
import { checkParams, type Args } from "./operation-schema";
import { requireOperations } from "../test/agent-coverage";

const completed = requireOperations(overlayOperations);

const store = useProjectStore.getState;
const snapshot = () => store().getFullProject();
const row = { trackId: "art", startTime: 1, duration: 4 };
const stickers = () => snapshot().stickerClips!;
const vectors = () => snapshot().svgClips!;
const shapes = () => snapshot().shapeClips!;
const titles = () => snapshot().textClips!;
const rectangle = () => ({ clipId: store().createShapeClip("art", 1, "rectangle", 4)!.id });
const title = () => ({ clipId: store().createTextClip("art", 1, "Chapter One", 4)!.id });

beforeAll(async () => {
  vi.spyOn(ColorGradingEngine.prototype, "initialize").mockImplementation(() => {});
  await getEffectsBridgeAsync();
});
afterAll(() => {
  disposeEffectsBridge();
  vi.restoreAllMocks();
});
beforeEach(() => {
  const project = createEmptyProject("Overlay tools");
  project.timeline.tracks.push({ ...createTrack("video"), mode: "standard", id: "art" });
  store().loadProject(project);
});

const operations = { ...overlayOperations, ...editOperations };
type Edit = keyof typeof operations;
async function run(name: Edit, params: Args) {
  const op = operations[name];
  checkParams(op.params, params);
  const result = await runOperation(() => op.run(params));
  if (!result || (typeof result === "object" && "success" in result && !result.success)) throw new Error("Editor rejected " + name);
  completed(name);
  return result;
}

async function roundTrip<T>(name: Edit, params: Args, read: () => T) {
  const before = structuredClone(read());
  await run(name, params);
  const edited = structuredClone(read());
  expect(edited).not.toEqual(before);
  await store().undo();
  expect(read(), name + " undo").toEqual(before);
  await store().redo();
  expect(read(), name + " redo").toEqual(edited);
  return edited;
}

it("uses the picker library and timeline placement for a built-in emoji", async () => {
  // jsdom has no canvas. Substitute just the rasterization, not the library,
  // insertion, row stacking, editor engines or undo/redo.
  const pixels = "data:image/png;base64,AA==";
  const render = vi.spyOn(stickerLibrary, "emojiToDataUrl").mockReturnValue(pixels);
  const [created] = await roundTrip("sticker.add", { ...row, stickerId: "fire" }, stickers);
  expect(created).toMatchObject({ ...row, type: "emoji", imageUrl: pixels, name: "Fire" });
  expect(render).toHaveBeenCalledWith(stickerLibrary.getEmoji("fire")!.emoji);
  render.mockRestore();
  await expect(run("sticker.add", { ...row, stickerId: "custom_from_another_session" })).rejects.toThrow();
  await expect(run("sticker.add", { ...row, stickerId: "fire", imageUrl: "https://example.invalid/" })).rejects.toThrow();
  expect(stickers()).toEqual([created]);
});

it("places only a built-in vector and uses the same color and animation fields as the SVG inspector", async () => {
  const [svg] = await roundTrip("svg.add", { ...row, icon: "arrow" }, vectors);
  expect(svg).toMatchObject({ ...row, type: "svg", viewBox: { width: 100, height: 100 } });
  expect(svg.svgContent).toContain("<path");
  expect(svg.svgContent).not.toMatch(/script|href|url\(|<image|foreignObject/i);
  const target = { clipId: svg.id };
  const colorStyle = { colorMode: "tint", tintOpacity: 0, tintColor: "#aa33cc" };
  expect(await roundTrip("svg.color", { ...target, ...colorStyle }, vectors)).toMatchObject([{ colorStyle }]);
  const entryAnimation = { type: "draw", duration: 0.8, easing: "ease-out" };
  const exitAnimation = { type: "fade", duration: 0.4, easing: "ease-in" };
  await roundTrip("svg.animate", { ...target, edge: "in", type: "draw", duration: 0.8 }, vectors);
  expect(await roundTrip("svg.animate", { ...target, edge: "out", type: "fade", duration: 0.4 }, vectors))
    .toMatchObject([{ colorStyle, entryAnimation, exitAnimation }]);
});

it("rejects SVG code, links, unknown attributes and unsupported durations before mutation", async () => {
  for (const icon of ["<svg onload='x()'/>", "https://example.invalid/logo.svg", "constructor"]) {
    await expect(run("svg.add", { ...row, icon })).rejects.toThrow();
  }
  await expect(run("svg.add", { ...row, icon: "heart", svgContent: "<script/>" })).rejects.toThrow();
  await expect(run("svg.add", { ...row, icon: "heart", startTime: 86400 })).rejects.toThrow();
  await expect(run("svg.add", { ...row, icon: "heart", trackId: "missing" })).rejects.toThrow();
  expect(vectors()).toEqual([]);
  await run("svg.add", { ...row, icon: "heart" });
  const clipId = vectors()[0].id;
  await expect(run("svg.color", { clipId, colorMode: "tint", tintColor: "url(https://example.invalid)" })).rejects.toThrow();
  await expect(run("svg.animate", { clipId, type: "fade", edge: "out", duration: 4 })).rejects.toThrow();
  expect(vectors()[0].exitAnimation).toEqual({ type: "none", duration: 0.5, easing: "ease-in" });
});

it("stacks a new overlay on a free track and removes that row with the overlay on undo", async () => {
  rectangle();
  const layout = () => ({ rows: snapshot().timeline.tracks.map(t => t.id), vectors: vectors() });
  const stacked = await roundTrip("svg.add", { ...row, icon: "check" }, layout);
  expect(stacked.rows).toEqual([stacked.vectors[0].trackId, "art"]);
  expect(stacked.vectors[0].trackId).not.toBe("art");
});

it("matches manual fill, border, corner and shadow edits in a single stage", async () => {
  const target = rectangle();
  const expected = {
    fill: { type: "solid" as const, color: "#405060", opacity: 0 },
    stroke: { color: "#778899", opacity: 0.6, width: 4, dashArray: [5, 5] },
    cornerRadius: 20, shadow: { color: "#00000080", blur: 7, offsetX: -3, offsetY: 5 },
  };
  const manual = store().updateShapeStyle(target.clipId, expected)!.style;
  await store().undo();
  const [updated] = await roundTrip("shape.style", { ...target, fillColor: "#405060", fillOpacity: 0, strokeWidth: 4,
    strokeColor: "#778899", strokeStyle: "dashed", strokeOpacity: 0.6, cornerRadius: 20,
    shadowColor: "#00000080", shadowX: -3, shadowY: 5, shadowBlur: 7 }, shapes);
  expect(updated.style).toEqual(manual);
  await expect(run("shape.style", target)).rejects.toThrow();
  await expect(run("shape.style", { ...target, fillColor: "red; background: url(https://example.invalid)" })).rejects.toThrow();
  await expect(run("shape.style", { ...target, strokeWidth: 51 })).rejects.toThrow();
  expect(shapes()[0].style).toEqual(manual);
});

it("allows packaged shape and text materials with validated fields, never shader source", async () => {
  const shape = rectangle(), text = title();
  const material = { shaderId: "liquid-metal", settings: { scale: 8, speed: 0.6 } };
  const shader = { shaderId: material.shaderId, params: { ...material.settings, contrast: 1.4 } };
  expect(await roundTrip("shape.shader", { ...shape, ...material }, shapes))
    .toMatchObject([{ style: { fill: { type: "shader", shader } } }]);
  expect(await roundTrip("text.shader", { ...text, ...material, progress: 0.3 }, titles))
    .toMatchObject([{ style: { shader: { ...shader, progress: 0.3 } } }]);
  expect((await roundTrip("text.shader", { ...text, shaderId: "none" }, titles))[0].style.shader).toBeUndefined();
  for (const settings of [{ scale: 21 }, { speed: "1" }, { glsl: "void main() {}" }, { scale: NaN }]) {
    await expect(run("shape.shader", { ...shape, ...material, settings })).rejects.toThrow();
  }
  await expect(run("text.shader", { ...text, shaderId: "not-in-the-library" })).rejects.toThrow();
  expect(shapes()[0].style.fill.shader).toMatchObject(shader);
});

it("only removes the legacy behind-subject setting, unblocking export", async () => {
  const target = title();
  await expect(run("text.behind", { ...target, enabled: true })).rejects.toThrow();
  await expect(run("text.behind", target)).rejects.toThrow();
  store().updateTextBehindSubject(target.clipId, true);
  expect(() => assertPiVisualExportAvailable(snapshot())).toThrow(/subject/);
  expect(await roundTrip("text.behind", target, titles)).toMatchObject([{ behindSubject: false }]);
  expect(() => assertPiVisualExportAvailable(snapshot())).not.toThrow();
});

it("uses preset-specific text animation controls and rejects inapplicable settings", async () => {
  const target = title();
  const timing = { inDuration: 0.4, outDuration: 0.5 };
  const params = { waveAmplitude: 0.06, waveFrequency: 3, easing: "linear" };
  expect(await roundTrip("text.motion", { ...target, ...timing, ...params, preset: "wave" }, titles))
    .toMatchObject([{ animation: { preset: "wave", params, ...timing } }]);
  expect(await roundTrip("text.motion", { ...target, preset: "fade", fadeStart: 0.4, fadeEnd: 0.9 }, titles))
    .toMatchObject([{ animation: { preset: "fade", params: { fadeOpacity: { start: 0.4, end: 0.9 } } } }]);
  await expect(run("text.motion", { ...target, preset: "fade", waveAmplitude: 0.05 })).rejects.toThrow();
  await expect(run("text.motion", { ...target, preset: "wave", waveAmplitude: 1 })).rejects.toThrow();
  await expect(run("text.motion", { ...target, preset: "slide-left", slideDistance: 2 })).rejects.toThrow();
});

it("trims either edge and upserts and removes an overlay keyframe without replacing unrelated keys", async () => {
  const target = rectangle();
  expect(await roundTrip("overlay.trim", { ...target, edge: "in", time: 2 }, shapes))
    .toMatchObject([{ startTime: 2, duration: 3 }]);
  expect(await roundTrip("overlay.trim", { ...target, edge: "out", time: 4 }, shapes))
    .toMatchObject([{ startTime: 2, duration: 2 }]);
  const frame = { ...target, time: 1, property: "opacity" };
  const [first] = await roundTrip("overlay.keyframe", { ...frame, value: 0.3, easing: "linear" }, shapes);
  const id = first.keyframes[0].id;
  expect(id).toBeTruthy();
  await run("overlay.keyframe", { ...frame, value: 90, property: "rotation", easing: "linear" });
  const [updated] = await roundTrip("overlay.keyframe", { ...frame, value: 0.8, easing: "ease-out" }, shapes);
  expect(updated.keyframes).toContainEqual({ id, property: "opacity", time: 1, value: 0.8, easing: "ease-out" });
  expect(updated.keyframes).toHaveLength(2);
  expect(overlayOperations["overlay.removeKeyframe"].mode).toBe("review");
  expect(await roundTrip("overlay.removeKeyframe", frame, shapes)).toMatchObject([{ keyframes: [{ property: "rotation" }] }]);
  await expect(run("overlay.removeKeyframe", frame)).rejects.toThrow();
  await expect(run("overlay.keyframe", { ...frame, value: 1.1, easing: "linear" })).rejects.toThrow();
  await expect(run("overlay.keyframe", { ...frame, value: 0.1, easing: "linear", time: 3 })).rejects.toThrow();
});

it.each(["shape", "text", "svg", "sticker"])("keeps %s appearance in both editor engines and undo history", async kind => {
  if (kind === "text") title();
  if (kind === "shape") rectangle();
  if (kind === "svg") await run("svg.add", { ...row, icon: "play" });
  if (kind === "sticker") {
    const raster = vi.spyOn(stickerLibrary, "emojiToDataUrl").mockReturnValue("data:image/png;base64,AA==");
    await run("sticker.add", { ...row, stickerId: "heart" });
    raster.mockRestore();
  }
  const read = () => {
    const current = snapshot(), saved = store().project;
    const item = (p: typeof current) => p.shapeClips?.[0] ?? p.textClips?.[0] ?? p.svgClips?.[0] ?? p.stickerClips?.[0];
    expect(item(saved)).toEqual(item(current));
    return item(current)!;
  };
  const target = { clipId: read().id };
  expect(await roundTrip("clip.blend", { ...target, mode: "screen" }, read)).toMatchObject({ blendMode: "screen" });
  expect(await roundTrip("clip.blendOpacity", { ...target, percent: 65 }, read)).toMatchObject({ blendOpacity: 65 });
  const animated = await roundTrip("clip.emphasis", {
    ...target, type: "focus-zoom", speed: 1.5, focusX: 0, focusY: 0.6, holdDuration: 0.2, zoomScale: 1.8,
  }, read);
  expect(animated).toMatchObject({ blendMode: "screen", blendOpacity: 65, emphasisAnimation: {
    type: "focus-zoom", speed: 1.5, focusPoint: { x: 0, y: 0.6 }, loop: false, holdDuration: 0.2, zoomScale: 1.8,
  } });
  await expect(run("clip.emphasis", { ...target, type: "bounce", zoomScale: 2 })).rejects.toThrow();
  await expect(run("clip.emphasis", { ...target, type: "bounce", startTime: 3, animationDuration: 2 })).rejects.toThrow();
  expect(read()).toEqual(animated);
});

it("uses normalized path offsets on text and graphics and converts the default 100px offset", async () => {
  const target = rectangle();
  const path = () => shapes()[0].transform.motionPath;
  const result = await roundTrip("motion.path", { ...target, enabled: true }, path);
  expect(result?.points[1].x).toBeCloseTo(100 / snapshot().settings.width);
  const points = [{ x: 0, y: 0, time: 0 }, { x: 0.5, y: 0.25, time: 1 }];
  const changed = await roundTrip("motion.path", { ...target, enabled: true, pathType: "linear", points }, path);
  const shape = shapes()[0];
  expect(applyMotionPath(shape.transform, changed, 2, 4).position).toEqual({ x: 0.75, y: 0.625 });
  const hidden = await roundTrip("motion.path", { ...target, enabled: false }, path);
  expect(hidden?.points).toEqual(changed?.points);
  expect(overlayOperations["motion.clearPath"].mode).toBe("review");
  expect(await roundTrip("motion.clearPath", target, path)).toBeUndefined();
  const text = title();
  const bezier = { ...points[1], controlPoints: { cp1: { x: 0.2, y: 0.3 }, cp2: { x: 0.7, y: 0.8 } } };
  const saved = await roundTrip("motion.path", { ...text, enabled: true, points: [points[0], bezier], autoOrient: true },
    () => titles()[0].transform.motionPath);
  expect(saved?.points[1]).toEqual(bezier);
  expect(saved?.autoOrient).toBe(true);
  for (const invalid of [[points[0]], [points[0], points[0]], [points[0], { ...bezier, time: 2 }],
    [points[0], { ...bezier, extra: "unexpected" }], [points[0], { ...bezier, controlPoints: { cp1: {} } }]]) {
    await expect(run("motion.path", { ...text, enabled: true, points: invalid })).rejects.toThrow();
  }
  expect(titles()[0].transform.motionPath).toEqual(saved);
});

it("applies the inspector's preset duration without disturbing hand keys or other animation categories", async () => {
  const target = rectangle(), frames = () => shapes()[0].keyframes;
  await run("overlay.keyframe", { ...target, time: 0.2, property: "rotation", value: 10, easing: "linear" });
  const manual = structuredClone(frames());
  const added = await roundTrip("motion.preset", { ...target, preset: "fade-in", duration: 1.2 }, frames);
  expect(added.map(k => [k.time, k.value])).toEqual([[0.2, 10], [0, 0], [1.2, 1]]);
  await run("motion.preset", { ...target, preset: "fade-out", duration: 0.5 });
  const remaining = await roundTrip("motion.removePreset", { ...target, category: "entrance" }, frames);
  expect(remaining.slice(0, 1)).toEqual(manual);
  expect(remaining.slice(1).every(k => k.id.startsWith("motion-out-"))).toBe(true);
  expect(remaining.map(k => k.time)).toEqual([0.2, 3.5, 4]);
  await expect(run("motion.removePreset", { ...target, category: "entrance" })).rejects.toThrow();
  await expect(run("motion.preset", { ...target, preset: "unregistered" })).rejects.toThrow();
});

it("preserves media pixel offsets and records preset changes on the main timeline", async () => {
  const scene = createEmptyProject("Timeline");
  const track = createTrack("video");
  const clip = createClip("asset", track.id, 0, 5);
  track.clips.push(clip);
  scene.timeline.tracks.push(track);
  store().loadProject(scene);
  const target = { clipId: clip.id }, media = () => store().getClip(clip.id)!;
  const path = await roundTrip("motion.path", { ...target, enabled: true }, () => media().transform.motionPath);
  expect(path?.points[1].x).toBe(100);
  expect(await roundTrip("motion.clearPath", target, () => media().transform.motionPath)).toBeUndefined();
  const keys = await roundTrip("motion.preset", { ...target, preset: "fade-in" }, () => media().keyframes);
  expect(keys.map(k => k.value)).toEqual([0, 1]);
});
