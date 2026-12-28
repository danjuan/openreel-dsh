import type {
  Clip,
  EasingType,
  SpeedKeyframe,
  FreezeFrame,
} from "../types/timeline";
import { AnimationEngine } from "./animation-engine";

export type { SpeedKeyframe, FreezeFrame };

export interface ClipSpeedData {
  clipId: string;
  baseSpeed: number;
  reverse: boolean;
  keyframes: SpeedKeyframe[];
  pitchCorrection: boolean;
  freezeFrames: FreezeFrame[];
  originalDuration: number;
}

export const SPEED_MIN = 0.1;
export const SPEED_MAX = 20;

function samplingGrid(data: ClipSpeedData) {
  const grid = data.keyframes[0]?.cut;
  if (grid && grid.phase >= 0 && grid.phase < grid.step &&
      Number.isFinite(grid.step) && data.originalDuration / grid.step <= 100001) {
    return grid;
  }
  const steps = Math.min(100000, Math.max(1000, Math.ceil(data.originalDuration * 200)));
  return { step: data.originalDuration / steps, phase: 0 };
}

type PlaybackTable = { table: Float64Array; step: number; phase: number; cell: number };

export class SpeedEngine {
  private clipSpeedData: Map<string, ClipSpeedData> = new Map();
  private animationEngine: AnimationEngine;
  private readonly curves = new WeakMap<ClipSpeedData, PlaybackTable>();

  constructor(animationEngine?: AnimationEngine) {
    this.animationEngine = animationEngine || new AnimationEngine();
  }
  // Speed Control (Requirement 19.1)
  setClipSpeed(clipId: string, speed: number, originalDuration: number): void {
    const clampedSpeed = this.clampSpeed(speed);
    const data = this.getOrCreateSpeedData(clipId, originalDuration);
    data.baseSpeed = clampedSpeed;
    this.clipSpeedData.set(clipId, data);
  }

  getClipSpeed(clipId: string): number {
    const data = this.clipSpeedData.get(clipId);
    return data?.baseSpeed ?? 1;
  }

  getEffectiveDuration(clipId: string): number {
    const data = this.clipSpeedData.get(clipId);
    if (!data) return 0;
    const moving = data.keyframes.length
      ? this.playbackTable(data).table.at(-1)!
      : data.originalDuration / data.baseSpeed;
    return data.freezeFrames.reduce((end, frame) => end + frame.duration, moving);
  }

  // Integrate inverse speed over SOURCE time once per edited curve. The
  // monotonically increasing table can also be queried by the audio sampler.
  private playbackTable(data: ClipSpeedData): PlaybackTable {
    const existing = this.curves.get(data);
    if (existing) return existing;
    // Splitting a curve must not move the sample midpoints. Integrate only
    // the retained portion of the first and last source-time cells.
    const { step, phase } = samplingGrid(data);
    const steps = step > 0 ? Math.ceil((data.originalDuration + phase) / step) : 0;
    const table = new Float64Array(steps + 1);
    for (let i = 0; i < steps; i++) {
      const speed = this.getSpeedAtSourceTime(data, (i + 0.5) * step - phase);
      const left = Math.max(0, i * step - phase);
      const right = Math.min(data.originalDuration, (i + 1) * step - phase);
      table[i + 1] = table[i] + (right - left) / this.clampSpeed(speed);
    }
    const result = { table, step, phase, cell: 0 };
    this.curves.set(data, result);
    return result;
  }

  loadClip(clip: ClipTiming): void {
    this.clipSpeedData.set(clip.id, {
      clipId: clip.id,
      baseSpeed: this.clampSpeed(clip.speed ?? 1),
      reverse: clip.reversed ?? false,
      originalDuration: Math.max(0, clip.outPoint - clip.inPoint),
      pitchCorrection: clip.pitchCorrection ?? true,
      keyframes: [...(clip.speedKeyframes ?? [])].sort((a, b) => a.time - b.time),
      freezeFrames: [...(clip.freezeFrames ?? [])].sort((a, b) => a.startTime - b.startTime),
    });
  }

  private clampSpeed(speed: number): number {
    return Math.max(SPEED_MIN, Math.min(SPEED_MAX, speed));
  }
  // Reverse Playback (Requirement 19.2)
  setReverse(
    clipId: string,
    reverse: boolean,
    originalDuration?: number,
  ): void {
    let data = this.clipSpeedData.get(clipId);
    if (!data && originalDuration !== undefined) {
      data = this.getOrCreateSpeedData(clipId, originalDuration);
      this.clipSpeedData.set(clipId, data);
    }
    if (data) {
      data.reverse = reverse;
    } else {
    }
  }

  isReverse(clipId: string): boolean {
    const data = this.clipSpeedData.get(clipId);
    return data?.reverse ?? false;
  }

  getFrameIndexAtTime(
    clipId: string,
    playbackTime: number,
    frameRate: number,
  ): number {
    const sourceTime = this.getSourceTimeAtPlaybackTime(clipId, playbackTime);
    const frameIndex = Math.floor(sourceTime * frameRate);

    return Math.max(0, frameIndex);
  }

  getFrameIndicesInRange(
    clipId: string,
    startTime: number,
    endTime: number,
    frameRate: number,
  ): number[] {
    const frameDuration = 1 / frameRate;
    const frames: number[] = [];

    for (let t = startTime; t < endTime; t += frameDuration) {
      frames.push(this.getFrameIndexAtTime(clipId, t, frameRate));
    }

    return frames;
  }
  // Speed Ramping (Requirement 19.3)
  addSpeedKeyframe(
    clipId: string,
    time: number,
    speed: number,
    easing: EasingType = "linear",
  ): string {
    const data = this.clipSpeedData.get(clipId);
    if (!data) {
      throw new Error(`No speed data for clip ${clipId}`);
    }

    const id = `speed-kf-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 11)}`;
    this.curves.delete(data);
    const keyframe: SpeedKeyframe = {
      id,
      time,
      speed: this.clampSpeed(speed),
      easing,
    };
    const existingIndex = data.keyframes.findIndex(
      (kf) => Math.abs(kf.time - time) < 0.001,
    );

    if (existingIndex >= 0) {
      data.keyframes[existingIndex] = keyframe;
    } else {
      data.keyframes.push(keyframe);
      data.keyframes.sort((a, b) => a.time - b.time);
    }

    return id;
  }

  removeSpeedKeyframe(clipId: string, keyframeId: string): void {
    const data = this.clipSpeedData.get(clipId);
    if (data) {
      this.curves.delete(data);
      data.keyframes = data.keyframes.filter((kf) => kf.id !== keyframeId);
    }
  }

  /**
   * Move an existing speed keyframe to a new time and/or speed in-place,
   * preserving its id and easing. Used by the curve editor when the
   * user drags a keyframe.
   */
  updateSpeedKeyframe(
    clipId: string,
    keyframeId: string,
    updates: { time?: number; speed?: number; easing?: EasingType },
  ): void {
    const data = this.clipSpeedData.get(clipId);
    if (!data) return;
    const idx = data.keyframes.findIndex((kf) => kf.id === keyframeId);
    if (idx === -1) return;
    const current = data.keyframes[idx];
    const next: SpeedKeyframe = {
      ...current,
      cut: undefined,
      time:
        updates.time !== undefined
          ? Math.max(0, Math.min(data.originalDuration, updates.time))
          : current.time,
      speed:
        updates.speed !== undefined
          ? this.clampSpeed(updates.speed)
          : current.speed,
      easing: updates.easing ?? current.easing,
    };
    this.curves.delete(data);
    data.keyframes[idx] = next;
    data.keyframes.sort((a, b) => a.time - b.time);
  }

  getSpeedKeyframes(clipId: string): SpeedKeyframe[] {
    const data = this.clipSpeedData.get(clipId);
    return data?.keyframes ?? [];
  }

  getSpeedAtTime(clipId: string, sourceTime: number): number {
    const data = this.clipSpeedData.get(clipId);
    if (!data) return 1;

    return this.getSpeedAtSourceTime(data, sourceTime);
  }

  private getSpeedAtSourceTime(
    data: ClipSpeedData,
    sourceTime: number,
  ): number {
    const keyframes = data.keyframes;

    if (keyframes.length === 0) {
      return data.baseSpeed;
    }

    const head = keyframes[0];
    const tail = keyframes[keyframes.length - 1];
    // A partial cell's midpoint can be past an omitted keyframe. Retain
    // its original sample even on a second cut through the same cell.
    if (sourceTime < 0 && head.cut?.edgeSpeed != null) return head.cut.edgeSpeed;
    if (sourceTime > data.originalDuration && tail.cut?.edgeSpeed != null) return tail.cut.edgeSpeed;
    const first = head.cut ?? head;
    const last = tail.cut ?? tail;
    if (sourceTime <= first.time) return first.speed;
    if (sourceTime >= last.time) return last.speed;
    for (let i = 0; i < keyframes.length - 1; i++) {
      const kf1 = keyframes[i].cut ?? keyframes[i];
      const kf2 = keyframes[i + 1].cut ?? keyframes[i + 1];
      if (sourceTime >= kf1.time && sourceTime <= kf2.time) {
        const duration = kf2.time - kf1.time;
        const elapsed = sourceTime - kf1.time;
        const linearProgress = duration > 0 ? elapsed / duration : 0;
        const easedProgress = this.animationEngine.applyEasing(
          linearProgress,
          keyframes[i].easing,
        );
        return kf1.speed + (kf2.speed - kf1.speed) * easedProgress;
      }
    }

    return data.baseSpeed;
  }
  // Freeze Frames (Requirement 19.4)
  createFreezeFrame(
    clipId: string,
    sourceTime: number,
    startTime: number,
    duration: number,
  ): FreezeFrame {
    const data = this.clipSpeedData.get(clipId);
    if (!data) {
      throw new Error(`No speed data for clip ${clipId}`);
    }

    const id = `freeze-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 11)}`;
    const freezeFrame: FreezeFrame = {
      id,
      clipId,
      sourceTime,
      startTime,
      duration,
    };

    data.freezeFrames.push(freezeFrame);
    data.freezeFrames.sort((a, b) => a.startTime - b.startTime);

    return freezeFrame;
  }

  removeFreezeFrame(clipId: string, freezeFrameId: string): void {
    const data = this.clipSpeedData.get(clipId);
    if (data) {
      data.freezeFrames = data.freezeFrames.filter(
        (ff) => ff.id !== freezeFrameId,
      );
    }
  }

  getFreezeFrames(clipId: string): FreezeFrame[] {
    const data = this.clipSpeedData.get(clipId);
    return data?.freezeFrames ?? [];
  }

  getFreezeFrameAtTime(
    clipId: string,
    playbackTime: number,
  ): FreezeFrame | null {
    const data = this.clipSpeedData.get(clipId);
    if (!data) return null;

    for (const ff of data.freezeFrames) {
      if (
        playbackTime >= ff.startTime &&
        playbackTime < ff.startTime + ff.duration
      ) {
        return ff;
      }
    }

    return null;
  }

  getSourceTimeAtPlaybackTime(clipId: string, playbackTime: number): number {
    const data = this.clipSpeedData.get(clipId);
    if (!data) return playbackTime;
    return this.getFreezeFrameAtTime(clipId, playbackTime)?.sourceTime ??
      this.movingSourceTime(clipId, playbackTime);
  }

  /** A cut or audio boundary inside a freeze uses the resume point, which
   * may be different from the frame the user chose to display. */
  movingSourceTime(clipId: string, playbackTime: number): number {
    const data = this.clipSpeedData.get(clipId);
    if (!data) return playbackTime;
    let adjustedTime = playbackTime;
    for (const ff of data.freezeFrames) {
      if (ff.startTime >= playbackTime) break;
      adjustedTime -= Math.min(ff.duration, playbackTime - ff.startTime);
    }
    if (data.keyframes.length > 0) {
      return this.calculateSourceTimeWithVariableSpeed(data, adjustedTime);
    }

    let sourceTime = adjustedTime * data.baseSpeed;
    if (data.reverse) {
      sourceTime = data.originalDuration - sourceTime;
    }

    return Math.max(0, Math.min(data.originalDuration, sourceTime));
  }

  private calculateSourceTimeWithVariableSpeed(
    data: ClipSpeedData,
    playbackTime: number,
  ): number {
    const curve = this.playbackTable(data);
    const { table, step, phase } = curve;
    let low = curve.cell;
    let high = table.length - 1;
    if (playbackTime <= 0) return data.reverse ? data.originalDuration : 0;
    if (playbackTime >= table[high]) return data.reverse ? 0 : data.originalDuration;
    // Consecutive PCM samples usually share the same interpolation cell.
    // Revalidate both boundaries so seeks and interleaved readers keep using
    // exactly the same interval as a full binary search.
    if (playbackTime < table[low] || playbackTime >= table[low + 1]) {
      low = 0;
      while (high - low > 1) {
        const mid = (low + high) >>> 1;
        if (table[mid] <= playbackTime) low = mid;
        else high = mid;
      }
      curve.cell = low;
    } else {
      high = low + 1;
    }
    const fraction = (playbackTime - table[low]) / (table[high] - table[low]);
    const from = Math.max(0, low * step - phase);
    const to = Math.min(data.originalDuration, high * step - phase);
    const source = from + (to - from) * fraction;
    return data.reverse ? data.originalDuration - source : source;
  }
  // Pitch Correction
  setPitchCorrection(clipId: string, enabled: boolean): void {
    const data = this.clipSpeedData.get(clipId);
    if (data) {
      data.pitchCorrection = enabled;
    }
  }

  isPitchCorrectionEnabled(clipId: string): boolean {
    const data = this.clipSpeedData.get(clipId);
    return data?.pitchCorrection ?? true;
  }

  getInterpolationInfo(
    clipId: string,
    playbackTime: number,
    sourceFrameRate: number,
    sourceOrigin = 0,
  ): {
    needsInterpolation: boolean;
    frameBefore: number;
    frameAfter: number;
    t: number;
  } {
    const sourceTime = sourceOrigin + this.getSourceTimeAtPlaybackTime(clipId, playbackTime);
    const frameDuration = 1 / sourceFrameRate;
    const exactFrame = sourceTime / frameDuration;
    const frameBeforeIndex = Math.floor(exactFrame);
    const frameAfterIndex = frameBeforeIndex + 1;
    const t = exactFrame - frameBeforeIndex;

    const needsInterpolation = t > 0.01 && t < 0.99;

    return {
      needsInterpolation,
      frameBefore: frameBeforeIndex * frameDuration,
      frameAfter: frameAfterIndex * frameDuration,
      t,
    };
  }
  private getOrCreateSpeedData(
    clipId: string,
    originalDuration: number,
  ): ClipSpeedData {
    let data = this.clipSpeedData.get(clipId);
    if (!data) {
      data = {
        clipId,
        baseSpeed: 1,
        reverse: false,
        keyframes: [],
        pitchCorrection: true,
        freezeFrames: [],
        originalDuration,
      };
      this.clipSpeedData.set(clipId, data);
    }
    return data;
  }

  initializeClip(clipId: string, originalDuration: number): void {
    this.getOrCreateSpeedData(clipId, originalDuration);
  }

  removeClip(clipId: string): void {
    this.clipSpeedData.delete(clipId);
  }

  getClipIds(): string[] {
    return Array.from(this.clipSpeedData.keys());
  }

  getClipSpeedData(clipId: string): ClipSpeedData | undefined {
    return this.clipSpeedData.get(clipId);
  }

  clear(): void {
    this.clipSpeedData.clear();
  }
}
let speedEngineInstance: SpeedEngine | null = null;

export function getSpeedEngine(): SpeedEngine {
  if (!speedEngineInstance) {
    speedEngineInstance = new SpeedEngine();
  }
  return speedEngineInstance;
}

// Clip instances are immutable snapshots. A project switch, undo, trim or
// reload may reuse an ID but must never pick up the previous snapshot's clock.
type ClipTiming = Pick<Clip, "id" | "inPoint" | "outPoint" | "speed" | "reversed" |
  "speedKeyframes" | "freezeFrames" | "pitchCorrection">;
const clipClocks = new WeakMap<ClipTiming, SpeedEngine>();

export function speedForClip(clip: ClipTiming): SpeedEngine {
  let clock = clipClocks.get(clip);
  if (!clock) {
    clock = new SpeedEngine();
    clock.loadClip(clip);
    clipClocks.set(clip, clock);
  }
  return clock;
}

// A freeze can point outside a split fragment's moving source interval.
// Only the moving clock is clamped to the in/out points.
export function sourceTimeForClip(clip: ClipTiming, localTime: number): number {
  const clock = speedForClip(clip);
  return Math.max(0, clip.inPoint + clock.getSourceTimeAtPlaybackTime(clip.id, localTime));
}

// Both forward and reverse curves are traversed from left to right. Only
// their source in/out points run in opposite directions.
function sliceCurve(clock: SpeedEngine, clipId: string, from: number, to: number, id: string) {
  const data = clock.getClipSpeedData(clipId)!;
  const keys = data.keyframes;
  if (!keys.length || to <= from) return [];
  const grid = samplingGrid(data);
  const phase = (grid.phase + from) % grid.step;
  // Subtracting absolute in/out points on a later cut can move an endpoint
  // a few ulps. Never reinsert that endpoint as an interior control point.
  const epsilon = 1e-9;
  const boundary = (time: number, start: boolean): SpeedKeyframe => {
    const key = start
      ? [...keys].reverse().find(k => k.time <= time + epsilon)
      : keys.find(k => k.time >= time - epsilon);
    const control = key?.cut ?? key;
    const speed = clock.getSpeedAtTime(clipId, time);
    const midpoint = (Math.floor((grid.phase + time) / grid.step) + 0.5) * grid.step - grid.phase;
    const edgeSpeed = (start ? midpoint < time : midpoint > time)
      ? clock.getSpeedAtTime(clipId, midpoint)
      : undefined;
    return {
      id: key && Math.abs(key.time - time) <= epsilon ? key.id : id + (start ? "-speed-in" : "-speed-out"),
      time: time - from, speed, easing: key?.easing ?? "linear",
      cut: { time: (control?.time ?? time) - from, speed: control?.speed ?? speed,
        step: grid.step, phase, edgeSpeed },
    };
  };
  return [
    boundary(from, true),
    ...keys.filter(k => k.time > from + epsilon && k.time < to - epsilon).map(k => ({ ...k, time: k.time - from })),
    boundary(to, false),
  ];
}

export function splitClipAt(clip: Clip, time: number, rightId: string): [Clip, Clip] {
  const clock = speedForClip(clip);
  const offset = time - clip.startTime;
  const cut = clip.inPoint + clock.movingSourceTime(clip.id, offset);
  const part = (id: string, start: number, end: number, inPoint: number, outPoint: number): Clip => {
    const from = clip.reversed ? clip.outPoint - outPoint : inPoint - clip.inPoint;
    const to = clip.reversed ? clip.outPoint - inPoint : outPoint - clip.inPoint;
    return {
      ...clip, id, startTime: clip.startTime + start, duration: end - start, inPoint, outPoint,
      speedKeyframes: clip.speedKeyframes && sliceCurve(clock, clip.id, from, to, id),
      freezeFrames: clip.freezeFrames?.flatMap(frame => {
        const left = Math.max(start, frame.startTime);
        const right = Math.min(end, frame.startTime + frame.duration);
        return left >= right ? [] : [{
          ...frame, clipId: id, sourceTime: clip.inPoint + frame.sourceTime - inPoint,
          startTime: left - start, duration: right - left,
        }];
      }),
    };
  };
  return clip.reversed
    ? [part(clip.id, 0, offset, cut, clip.outPoint), part(rightId, offset, clip.duration, clip.inPoint, cut)]
    : [part(clip.id, 0, offset, clip.inPoint, cut), part(rightId, offset, clip.duration, cut, clip.outPoint)];
}
