import {
  EASING_TYPES, SPEED_CURVE_PRESETS, SPEED_MAX, SPEED_MIN, SpeedEngine, hasAudioLink, type Clip,
} from "@openreel/core";
import { setSmoothSlowMotion } from "../stores/project/smooth-slow-motion";
import { useProjectStore } from "../stores/project-store";
import { useTimelineStore } from "../stores/timeline-store";
import { getLinkedCaptions } from "../utils/linked-caption-edit";
import { duration, flag, number, operation, pick, seconds, string, target, type Args } from "./operation-schema";

const store = useProjectStore.getState;
const speed = "number " + SPEED_MIN + " " + SPEED_MAX;
const easing = EASING_TYPES.join("|") + "?";
const presets = SPEED_CURVE_PRESETS.map(preset => preset.id);

function editable(clipId: string): Clip {
  const clip = store().getClip(clipId);
  if (!clip || !store().getTrack(clip.trackId)) throw new Error("Choose a timeline clip.");
  if (store().getTrack(clip.trackId)?.locked) throw new Error("Unlock the clip track first.");
  return clip;
}

export function assertSpeedEditable(clipId: string): Clip {
  const clip = editable(clipId);
  if (clip.outPoint <= clip.inPoint) throw new Error("Cannot retime a still-only clip.");
  // Ramps and holds have no unique subtitle clock. Do not leave text on its
  // old timing or silently change a separate audio source.
  if (getLinkedCaptions(store(), clip).length) {
    throw new Error("This clip has linked captions. Change speed before adding captions.");
  }
  if (hasAudioLink(clip)) throw new Error("Unlink the separated audio before changing speed.");
  return clip;
}

type CurveEdit = (engine: SpeedEngine, clip: Clip, span: number) => string | void;

async function ramp(data: Args, edit?: CurveEdit) {
  const clip = assertSpeedEditable(string(data, "clipId"));
  // Match SpeedRampSection. Editing the cached playback clock would mutate
  // the preview even if the action is later rejected or rolled back.
  const engine = new SpeedEngine();
  engine.loadClip(clip);
  const id = edit?.(engine, clip, clip.outPoint - clip.inPoint);
  const keyframes = engine.getSpeedKeyframes(clip.id);
  const freezeFrames = engine.getFreezeFrames(clip.id);
  const length = edit ? engine.getEffectiveDuration(clip.id) : clip.outPoint - clip.inPoint;
  if (!Number.isFinite(length) || length <= 0 || clip.startTime + length > 86400) {
    throw new Error("Choose a duration within one day.");
  }
  if (edit && freezeFrames.some(frame => frame.startTime + frame.duration > length + 1e-6)) {
    throw new Error("Remove the out-of-range freeze before changing the curve.");
  }
  const settings = edit ? { keyframes, freezeFrames, pitchCorrection: clip.pitchCorrection ?? true } :
    { keyframes: [], freezeFrames: [], pitchCorrection: true, speed: 1, reversed: false };
  const result = await store().executeAction({
    type: "speed/setRampData", id: crypto.randomUUID(), timestamp: Date.now(),
    params: { clipId: clip.id, ...settings },
  });
  return result.success && id ? { ...result, id } : result;
}

function frameId(clip: Clip, args: Args) {
  const id = string(args, "keyframeId");
  if (!clip.speedKeyframes?.some(frame => frame.id === id)) throw new Error("Choose a current speed keyframe.");
  return id;
}

function sourceTime(clip: Clip, time: number, except?: string) {
  if (time > clip.outPoint - clip.inPoint) throw new Error("Use seconds relative to the trimmed source.");
  if (clip.speedKeyframes?.some(k => k.id !== except && Math.abs(k.time - time) < 0.001)) {
    throw new Error("A speed keyframe already exists at this source time.");
  }
  return time;
}

export const speedOperations = {
  "speed.preset": operation("edit", { ...target, preset: presets.join("|") }, data =>
    ramp(data, (engine, clip, span) => {
      const preset = SPEED_CURVE_PRESETS.find(p => p.id === data.preset)!;
      for (const point of clip.speedKeyframes ?? []) engine.removeSpeedKeyframe(clip.id, point.id);
      for (const point of preset.keyframes) engine.addSpeedKeyframe(clip.id, point.time * span, point.speed, point.easing);
    })),
  "speed.keyframeAdd": operation("edit", { ...target, sourceTime: seconds, speed, easing }, data =>
    ramp(data, (engine, clip) => engine.addSpeedKeyframe(
      clip.id, sourceTime(clip, number(data, "sourceTime")), number(data, "speed"), pick(data.easing ?? "ease-in-out", EASING_TYPES),
    ))),
  "speed.keyframeUpdate": operation("edit", {
    ...target, keyframeId: "string", sourceTime: seconds + "?", speed: speed + "?", easing,
  }, data => ramp(data, (engine, clip) => {
    const id = frameId(clip, data);
    if (data.sourceTime === undefined && data.speed === undefined && data.easing === undefined) {
      throw new Error("Choose a source time, speed or easing.");
    }
    engine.updateSpeedKeyframe(clip.id, id, {
      time: data.sourceTime === undefined ? undefined : sourceTime(clip, number(data, "sourceTime"), id),
      speed: number(data, "speed"),
      easing: data.easing === undefined ? undefined : pick(data.easing, EASING_TYPES),
    });
    return id;
  })),
  "speed.keyframeRemove": operation("review", { ...target, keyframeId: "string" }, data =>
    ramp(data, (engine, clip) => engine.removeSpeedKeyframe(clip.id, frameId(clip, data)))),
  "speed.freeze": operation("edit", { ...target, timelineTime: seconds + "?", duration: duration + "?" }, data =>
    ramp(data, (engine, clip) => {
      const start = (number(data, "timelineTime") ?? useTimelineStore.getState().playheadPosition) - clip.startTime;
      const length = number(data, "duration") ?? 2;
      if (start < 0 || start >= clip.duration) throw new Error("Place the freeze inside the clip on the timeline.");
      if (clip.freezeFrames?.some(f => start < f.startTime + f.duration && start + length > f.startTime)) {
        throw new Error("The requested interval overlaps another freeze.");
      }
      return engine.createFreezeFrame(clip.id, engine.getSourceTimeAtPlaybackTime(clip.id, start), start, length).id;
    })),
  "speed.unfreeze": operation("review", { ...target, freezeId: "string" }, data =>
    ramp(data, (engine, clip) => {
      const id = string(data, "freezeId");
      if (!clip.freezeFrames?.some(f => f.id === id)) throw new Error("Choose a current freeze frame.");
      engine.removeFreezeFrame(clip.id, id);
    })),
  "speed.reset": operation("edit", target, data => ramp(data)),
  "speed.smoothSlowMo": operation("edit", { ...target, ...flag, quality: "low|medium|high?" }, data => {
    const clip = editable(string(data, "clipId"));
    if ((clip.speed ?? 1) >= 1) throw new Error("Smooth slow motion requires speed below 1.");
    if (!data.enabled && data.quality !== undefined) throw new Error("Enable smooth slow motion to choose quality.");
    const quality = data.quality === undefined ? undefined : pick(data.quality, ["low", "medium", "high"] as const);
    if (!setSmoothSlowMotion(clip.id, Boolean(data.enabled), quality)) throw new Error("Cannot edit slow motion.");
    return { id: clip.id };
  }),
};
