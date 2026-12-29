import { afterEach, expect, it, vi } from "vitest";
import type { Clip, Track, Transition } from "@openreel/core";
import { disposeTransitionBridge, initializeTransitionBridge } from "../../../bridges/transition-bridge";
import { createEmptyProject } from "../../../stores/project/project-helpers";
import { getTransitionAtTime } from "./canvas-renderers";
import { drawTransitionComposition, initialPlaybackClips, nativeTransitionPair, needsPreciseTransitionPlayback } from "./transition-composition";
import { DEFAULT_TRANSFORM } from "./types";

afterEach(disposeTransitionBridge);

function clip(id: string, trackId: string, startTime: number, duration: number): Clip {
  return { id, mediaId: id, trackId, startTime, duration, inPoint: 0, outPoint: duration,
    transform: DEFAULT_TRANSFORM, volume: 1, effects: [], audioEffects: [], keyframes: [] };
}

function track(id: string, clips: Clip[], transitions: Transition[] = []): Track {
  return { id, name: id, type: "video", hidden: false, muted: false, solo: false, locked: false,
    clips, transitions };
}

function layeredProject() {
  const project = createEmptyProject("Transition", { width: 480, height: 270, frameRate: 25 });
  const pip = clip("green", "overlay", 0, 4);
  const tracks = [
    track("overlay", [{ ...pip, transform: { ...pip.transform, scale: { x: 0.25, y: 0.25 } } }]),
    track("base", [clip("red", "base", 0, 2), clip("blue", "base", 2, 2)], [
      { id: "cross", type: "crossfade", clipAId: "red", clipBId: "blue", duration: 1, params: {} },
    ]),
  ];
  const subtitles = [{ id: "sub", startTime: 0, endTime: 4, text: "B02 CAPTION" }];
  return { ...project, timeline: { ...project.timeline, duration: 4, tracks, subtitles } };
}

it("restores transitions from a draft loaded before bridge initialization", () => {
  const { tracks } = layeredProject().timeline;
  initializeTransitionBridge(480, 270, tracks);
  expect(getTransitionAtTime(1.4, tracks)).toBeNull();
  expect(getTransitionAtTime(2, tracks)).toMatchObject({ transitionId: "cross", progress: 0.5 });
  expect(getTransitionAtTime(2, tracks.map(t => ({ ...t, hidden: true })))).toBeNull();
});

it("primes both transition sides once, including when starting on the held half", () => {
  const [overlay, row] = layeredProject().timeline.tracks;
  const [clipA, clipB] = row.clips;
  const layer = { clip: overlay.clips[0] };
  for (const clip of [clipA, clipB]) {
    const active = [layer, { clip }];
    expect(initialPlaybackClips(active, null)).toEqual([layer.clip, clip]);
    const prepared = initialPlaybackClips(active, { clipA, clipB });
    expect(prepared).toHaveLength(3);
    expect(prepared).toEqual(expect.arrayContaining([layer.clip, clipA, clipB]));
  }
});

it("streams trimmed transition boundaries through the last held frame without affecting plain cuts", () => {
  const row = layeredProject().timeline.tracks[1];
  const duration = (id: string) => id === "red" ? 4 : 2;
  expect(needsPreciseTransitionPlayback(row, 0, duration)).toBe(true);
  expect(needsPreciseTransitionPlayback(row, 2.1, duration)).toBe(true);
  expect(needsPreciseTransitionPlayback(row, 2.5, duration)).toBe(false);
  expect(needsPreciseTransitionPlayback(row, 0, () => 2)).toBe(false);
  expect(needsPreciseTransitionPlayback(row, 0, () => undefined)).toBe(false);
  row.clips[1] = { ...row.clips[1], inPoint: 1, outPoint: 3 };
  expect(needsPreciseTransitionPlayback(row, 0, () => 2)).toBe(true);
  expect(needsPreciseTransitionPlayback({ ...row, transitions: [] }, 0, duration)).toBe(false);
});

it("requires full composition when playback starts past the cut without the outgoing clip", () => {
  const { tracks } = layeredProject().timeline;
  initializeTransitionBridge(480, 270, tracks);
  const transition = getTransitionAtTime(2.1, tracks)!;
  const [outgoing, incoming] = tracks[1].clips.map(clip => ({ clip }));
  const lookup = (start: number) => (id: string) => [outgoing, incoming]
    .find(({ clip }) => clip.id === id && clip.startTime + clip.duration > start);
  expect(nativeTransitionPair(transition, lookup(2.1))).toBeNull();
  expect(nativeTransitionPair(transition, lookup(1.9))).toEqual({ outgoing, incoming });
  expect(nativeTransitionPair(transition, () => undefined)).toBeNull();
  expect(nativeTransitionPair({ ...transition, clipB: null }, lookup(1.9)))
    .toEqual({ outgoing, incoming: null });
});

it("warms the earliest eligible cut even when its entire window falls between probes", () => {
  const clips = [clip("a", "base", 0, 1), clip("b", "base", 1, 0.3), clip("c", "base", 1.3, 1)];
  const cuts: Transition[] = [
    { id: "later", type: "crossfade", clipAId: "b", clipBId: "c", duration: 0.1, params: {} },
    { id: "first", type: "crossfade", clipAId: "a", clipBId: "b", duration: 0.08, params: {} },
  ];
  const tracks = [track("base", clips, cuts)];
  initializeTransitionBridge(480, 270, tracks);
  expect(getTransitionAtTime(0.8, tracks)).toBeNull();
  expect(getTransitionAtTime(0.8, tracks, undefined, 0.1)).toBeNull();
  expect(getTransitionAtTime(0.8, tracks, undefined, 0.65)?.clipB?.id).toBe("b");
  expect(getTransitionAtTime(0.8, tracks, c => c.id !== "a", 0.65)?.clipB?.id).toBe("c");
  expect(getTransitionAtTime(0.8, [{ ...tracks[0], hidden: true }], undefined, 0.65)).toBeNull();
});

it.each([true, false])("renders a complete project at preview resolution and releases the bitmap (current=%s)", async current => {
  const project = layeredProject();
  const drawImage = vi.fn();
  const context = { canvas: { width: 240, height: 135 }, drawImage } as unknown as CanvasRenderingContext2D;
  const close = vi.fn();
  const image = { close } as unknown as ImageBitmap;
  const engine = { renderFrame: vi.fn(async () => ({ image, timestamp: 2, width: 240, height: 135 })) };
  await drawTransitionComposition(context, engine, project, 2, () => current);
  expect(engine.renderFrame).toHaveBeenCalledWith(project, 2, 240, 135);
  expect(drawImage).toHaveBeenCalledTimes(current ? 1 : 0);
  if (current) expect(drawImage).toHaveBeenCalledWith(image, 0, 0, 240, 135);
  expect(close).toHaveBeenCalledOnce();
});

it("only resolves media for active transition windows and skips ineligible layers", () => {
  const clips = Array.from({ length: 400 }, (_, i) => clip(String(i), "base", i * 2, 2));
  const cuts: Transition[] = clips.slice(1).map((next, i) => ({
    id: "t" + i, type: "crossfade", clipAId: clips[i].id, clipBId: next.id, duration: 1, params: {},
  }));
  const tracks = [track("base", clips, cuts)];
  initializeTransitionBridge(480, 270, tracks);
  const eligible = vi.fn(() => true);
  expect(getTransitionAtTime(797, tracks, eligible)).toBeNull();
  expect(eligible).not.toHaveBeenCalled();
  expect(getTransitionAtTime(798, tracks, eligible)?.transitionId).toBe("t398");
  expect(eligible).toHaveBeenCalledTimes(2);
  expect(getTransitionAtTime(798, tracks, clip => clip.id !== "399")).toBeNull();
});

it("discards a transition bitmap invalidated between rendering and presentation", async () => {
  let current = true;
  const drawImage = vi.fn();
  const context = { canvas: { width: 240, height: 135 }, drawImage } as unknown as CanvasRenderingContext2D;
  const close = vi.fn();
  const image = { close } as unknown as ImageBitmap;
  const engine = { renderFrame: vi.fn(async () => ({ image, timestamp: 2, width: 240, height: 135 })) };
  const ready = vi.fn(async () => { current = false; });
  await drawTransitionComposition(context, engine, layeredProject(), 2, () => current, undefined, ready);
  expect(ready).toHaveBeenCalledOnce();
  expect(drawImage).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});
