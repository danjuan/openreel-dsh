import type { Action, ValidationResult } from "../../types/actions";
import type { Project } from "../../types/project";
import { registerActionHandler } from "../registry";
import type { ActionHandler } from "../registry";
import { makeClipFieldHandler, findClip, patchClip } from "./clip-helpers";

import type { Clip } from "../../types/timeline";
import { speedForClip, SPEED_MIN, SPEED_MAX } from "../../video/speed-engine";

const isNumber = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

// Speed changes also recompute the clip's timeline duration from its source
// span (outPoint - inPoint) / speed. Duration is derived, so the inverse just
// restores the prior speed.
const clipSetSpeed: ActionHandler = {
  type: "clip/setSpeed",
  validate(action: Action, project: Project): ValidationResult {
    const params = action.params as { clipId?: string; speed?: unknown };
    const errors = [];
    if (typeof params.clipId !== "string" || !findClip(project, params.clipId)) {
      errors.push({
        code: "CLIP_NOT_FOUND",
        message: `Clip not found: ${String(params.clipId)}`,
      });
    }
    if (!isNumber(params.speed)) {
      errors.push({ code: "INVALID_PARAMS", message: "speed must be a number" });
    }
    return { valid: errors.length === 0, errors };
  },
  apply(action: Action, project: Project): void {
    const params = action.params as { clipId: string; speed: number };
    const clip = findClip(project, params.clipId);
    if (!clip) return;
    const speed = Math.max(SPEED_MIN, Math.min(SPEED_MAX, Number(params.speed)));
    // A constant-speed preset replaces a curve. Otherwise the curve would
    // silently take precedence over the new preset during rendering.
    const next = { ...clip, speed, speedKeyframes: undefined };
    patchClip(project, clip.id, {
      speed, speedKeyframes: undefined,
      duration: speedForClip(next).getEffectiveDuration(clip.id) || clip.duration,
    });
  },
  invert(action: Action, projectBefore: Project): Action | null {
    const params = action.params as { clipId: string };
    const prior = findClip(projectBefore, params.clipId);
    if (!prior) return null;
    return restoreTiming(action, prior);
  },
};

function restoreTiming(action: Action, prior: Clip): Action {
  return {
    type: "speed/setRampData", id: `inverse-${action.id}`, timestamp: Date.now(),
    params: {
      clipId: prior.id, speed: prior.speed, reversed: prior.reversed,
      keyframes: prior.speedKeyframes, freezeFrames: prior.freezeFrames,
      pitchCorrection: prior.pitchCorrection, duration: prior.duration,
    },
  };
}

// All timing fields form a single undoable snapshot, including the original
// duration for previously saved projects with a non-derived clip length.
const speedSetRampData: ActionHandler = {
  type: "speed/setRampData",
  validate(action: Action, project: Project): ValidationResult {
    const params = action.params as { clipId?: string };
    return typeof params.clipId === "string" && findClip(project, params.clipId)
      ? { valid: true, errors: [] }
      : {
          valid: false,
          errors: [
            {
              code: "CLIP_NOT_FOUND",
              message: `Clip not found: ${String(params.clipId)}`,
            },
          ],
        };
  },
  apply(action: Action, project: Project): void {
    const params = action.params as Pick<Clip, "speed" | "reversed" | "freezeFrames" | "pitchCorrection"> & {
      clipId: string;
      keyframes?: Clip["speedKeyframes"];
      duration?: number;
    };
    const clip = findClip(project, params.clipId);
    if (!clip) return;
    const timing = {
      speed: "speed" in params ? params.speed : clip.speed,
      reversed: "reversed" in params ? params.reversed : clip.reversed,
      speedKeyframes: params.keyframes,
      freezeFrames: params.freezeFrames,
      pitchCorrection: params.pitchCorrection,
    };
    const effective = speedForClip({ ...clip, ...timing }).getEffectiveDuration(clip.id);
    patchClip(project, clip.id, { ...timing, duration: params.duration ?? (effective || clip.duration) });
  },
  invert(action: Action, projectBefore: Project): Action | null {
    const params = action.params as { clipId: string };
    const prior = findClip(projectBefore, params.clipId);
    if (!prior) return null;
    return restoreTiming(action, prior);
  },
};

const handlers = [
  clipSetSpeed,
  speedSetRampData,
  makeClipFieldHandler({
    type: "clip/setReverse",
    paramKey: "reversed",
    field: "reversed",
    validateValue: (v) =>
      v == null || typeof v === "boolean" ? null : "reversed must be a boolean",
  }),
  makeClipFieldHandler({
    type: "clip/setPitchCorrection",
    paramKey: "pitchCorrection",
    field: "pitchCorrection",
    validateValue: (v) =>
      v == null || typeof v === "boolean"
        ? null
        : "pitchCorrection must be a boolean",
  }),
  makeClipFieldHandler({
    type: "clip/setStabilization",
    paramKey: "stabilization",
    field: "stabilization",
    validateValue: (v) =>
      v == null || typeof v === "object"
        ? null
        : "stabilization must be an object",
  }),
  makeClipFieldHandler({
    type: "clip/setChromaKey",
    paramKey: "chromaKey",
    field: "chromaKey",
    validateValue: (v) =>
      v == null || typeof v === "object" ? null : "chromaKey must be an object",
  }),
  makeClipFieldHandler({
    type: "speed/setKeyframes",
    paramKey: "keyframes",
    field: "speedKeyframes",
    validateValue: (v) =>
      v == null || Array.isArray(v) ? null : "keyframes must be an array",
  }),
  makeClipFieldHandler({
    type: "speed/setFreezeFrames",
    paramKey: "freezeFrames",
    field: "freezeFrames",
    validateValue: (v) =>
      v == null || Array.isArray(v) ? null : "freezeFrames must be an array",
  }),
];

for (const handler of handlers) {
  registerActionHandler(handler);
}
