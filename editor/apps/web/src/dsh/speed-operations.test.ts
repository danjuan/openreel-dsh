import "../test/install-local-storage-mock";
import { beforeEach, expect, it } from "vitest";
import { createClip, createTrack, sourceTimeForClip, SPEED_CURVE_PRESETS, SpeedEngine, speedForClip } from "@openreel/core";
import { createEmptyProject } from "../stores/project/project-helpers";
import { useProjectStore } from "../stores/project-store";
import { useTimelineStore } from "../stores/timeline-store";
import { checkParams, type Args } from "./operation-schema";
import { runOperation } from "./session";
import { speedOperations } from "./speed-operations";
import { requireOperations } from "../test/agent-coverage";

const completed = requireOperations(speedOperations);

const store = useProjectStore.getState;
const target = { clipId: "timed" };
const clip = () => store().getClip(target.clipId)!;

function load(speed = 2, reversed = false) {
  const project = createEmptyProject("Speed");
  const track = createTrack("video");
  track.clips.push({
    ...createClip("media", track.id, 5, 8 / speed), id: target.clipId, inPoint: 2, outPoint: 10,
    speed, reversed, pitchCorrection: false,
  });
  project.timeline.tracks.push(track);
  project.mediaLibrary.items.push({
    id: "media", name: "Sample.mp4", type: "video", blob: new File(["track"], "Sample.mp4"),
    metadata: { duration: 12, width: 640, height: 360, channels: 2, sampleRate: 48000, frameRate: 30,
      codec: "h264", fileSize: 5, hasVideo: true, hasAudio: true },
    fileHandle: null, thumbnailUrl: null, waveformData: null,
  });
  store().loadProject(project);
  useTimelineStore.setState({ playheadPosition: 6.5 });
}

beforeEach(() => load());

type Name = keyof typeof speedOperations;
async function run(name: Name, params: Args = {}) {
  const data = { ...target, ...params };
  const op = speedOperations[name];
  checkParams(op.params, data);
  const result = await runOperation(() => op.run(data));
  if (result && typeof result === "object" && "success" in result) expect(result.success).toBe(true);
  completed(name);
  return result;
}

async function roundTrip(name: Name, params: Args = {}) {
  const before = structuredClone(clip());
  const oldClock = speedForClip(clip());
  const result = await run(name, params);
  const after = structuredClone(clip());
  expect(after).not.toEqual(before);
  expect(oldClock.getEffectiveDuration(before.id)).toBeCloseTo(before.duration, 8);
  expect(speedForClip(clip()).getEffectiveDuration(after.id)).toBeCloseTo(after.duration, 8);
  expect(store().project.timeline.duration).toBeCloseTo(after.startTime + after.duration, 8);
  expect((await store().undo()).success).toBe(true);
  expect(clip()).toEqual(before);
  expect(store().project.timeline.duration).toBeCloseTo(before.startTime + before.duration, 8);
  expect((await store().redo()).success).toBe(true);
  expect(clip()).toEqual(after);
  return result;
}

it.each(SPEED_CURVE_PRESETS)("applies the inspector's $id preset in trimmed source seconds", async preset => {
  const manual = new SpeedEngine();
  manual.loadClip(clip());
  for (const point of preset.keyframes) {
    manual.addSpeedKeyframe(clip().id, point.time * 8, point.speed, point.easing);
  }
  await roundTrip("speed.preset", { preset: preset.id });
  expect(clip().speedKeyframes?.map(({ time, speed, easing }) => ({ time, speed, easing })))
    .toEqual(manual.getSpeedKeyframes(clip().id).map(({ time, speed, easing }) => ({ time, speed, easing })));
  expect(clip().duration).toBeCloseTo(manual.getEffectiveDuration(clip().id), 8);
  expect(clip().pitchCorrection).toBe(false);
  for (const t of [0, clip().duration * 0.4, clip().duration]) {
    expect(sourceTimeForClip(clip(), t)).toBeCloseTo(2 + manual.getSourceTimeAtPlaybackTime(clip().id, t), 8);
  }
});

it("edits speed points by stable id, including points after the shortened playback end", async () => {
  const added = await roundTrip("speed.keyframeAdd", { sourceTime: 6, speed: 1.5 });
  const keyframeId = clip().speedKeyframes![0].id;
  expect(added).toMatchObject({ id: keyframeId });
  expect(clip().speedKeyframes).toMatchObject([{ time: 6, speed: 1.5, easing: "ease-in-out" }]);
  await roundTrip("speed.keyframeAdd", { sourceTime: 0, speed: 1 });
  await roundTrip("speed.keyframeUpdate", { keyframeId, sourceTime: 4, speed: 2.5, easing: "linear" });
  expect(clip().speedKeyframes).toMatchObject([{ time: 0 }, { id: keyframeId, time: 4, speed: 2.5, easing: "linear" }]);
  await roundTrip("speed.keyframeRemove", { keyframeId });
  expect(clip().speedKeyframes).toMatchObject([{ time: 0, speed: 1 }]);
  expect(clip().duration).toBe(8);
});

it.each([false, true])("samples the actual frame at the playhead for a hold (reversed=%s)", async reversed => {
  load(2, reversed);
  const held = sourceTimeForClip(clip(), 1.5);
  const result = await roundTrip("speed.freeze");
  const freeze = clip().freezeFrames![0];
  expect(result).toMatchObject({ id: freeze.id });
  expect(freeze).toMatchObject({ startTime: 1.5, duration: 2, sourceTime: held - clip().inPoint });
  expect(clip().duration).toBe(6);
  expect(sourceTimeForClip(clip(), 3)).toBeCloseTo(held, 8);
  await expect(run("speed.freeze", { timelineTime: 7 })).rejects.toThrow("overlaps");
  await roundTrip("speed.unfreeze", { freezeId: freeze.id });
  expect(clip().freezeFrames).toEqual([]);
  expect(clip().duration).toBe(4);
  await roundTrip("speed.freeze", { timelineTime: 8, duration: 0.5 });
  expect(clip().freezeFrames).toMatchObject([{ startTime: 3, duration: 0.5 }]);
});

it("restores base speed, direction, pitch, curve and holds in a single reset", async () => {
  load(2, true);
  await run("speed.preset", { preset: "flash" });
  await run("speed.freeze", { timelineTime: 5.25 });
  await roundTrip("speed.reset");
  expect(clip()).toMatchObject({ speed: 1, reversed: false, pitchCorrection: true, duration: 8,
    speedKeyframes: [], freezeFrames: [] });
});

it("edits interpolation only while slow motion is active", async () => {
  await expect(run("speed.smoothSlowMo", { enabled: true })).rejects.toThrow("below 1");
  load(0.5);
  await roundTrip("speed.smoothSlowMo", { enabled: true, quality: "high" });
  expect(clip()).toMatchObject({ smoothSlowMo: true, interpolationQuality: "high", duration: 16 });
  await roundTrip("speed.smoothSlowMo", { enabled: false });
  expect(clip().smoothSlowMo).toBe(false);
});

it("does not mutate a locked or captioned clip, even if the caption row is unlocked", async () => {
  const original = structuredClone(clip());
  await store().lockTrack(clip().trackId, true);
  await expect(run("speed.preset", { preset: "montage" })).rejects.toThrow("Unlock");
  await store().lockTrack(clip().trackId, false);
  const captions = store().prepareCloudCaptions(clip().id, [{ text: "Speech", startTime: 0.2, endTime: 1.2 }])!;
  captions.apply();
  const history = store().actionHistory.peekUndo();
  await expect(run("speed.freeze")).rejects.toThrow("captions");
  await expect(run("speed.reset")).rejects.toThrow("captions");
  expect(clip()).toEqual(original);
  expect(store().actionHistory.peekUndo()).toBe(history);
  expect(store().getAllTextClips()).toMatchObject([{ startTime: 5.2, duration: 1 }]);
});

it("rejects invalid or stale coordinates without a history entry", async () => {
  await expect(run("speed.freeze", { timelineTime: 9 })).rejects.toThrow("inside");
  await expect(run("speed.unfreeze", { freezeId: "gone" })).rejects.toThrow("current");
  await expect(run("speed.keyframeAdd", { sourceTime: 9, speed: 2 })).rejects.toThrow("source");
  await expect(run("speed.keyframeAdd", { sourceTime: 0, speed: -1 })).rejects.toThrow("speed");
  await expect(run("speed.keyframeUpdate", { keyframeId: "gone", speed: 1 })).rejects.toThrow("current");
  await expect(run("speed.keyframeRemove", { keyframeId: "gone" })).rejects.toThrow("current");
  await expect(run("speed.preset", { preset: "missing" })).rejects.toThrow("preset");
  expect(store().canUndo()).toBe(false);
});
