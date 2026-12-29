import type { Clip, Project, Track, VideoEngine } from "@openreel/core";

export type PreviewFrameProvider = NonNullable<Parameters<VideoEngine["renderFrame"]>[4]>;

// A playhead inside a transition normally intersects just one clip, but
// the first composition needs both decoders ready before the clock starts.
export function initialPlaybackClips(
  active: { clip: Clip }[], transition: { clipA: Clip; clipB: Clip | null } | null,
) {
  const clips = new Map(active.map(({ clip }) => [clip.id, clip]));
  if (transition) {
    clips.set(transition.clipA.id, transition.clipA);
    if (transition.clipB) clips.set(transition.clipB.id, transition.clipB);
  }
  return [...clips.values()];
}

// HTMLVideoElement may round a seek just inside a trimmed out point up to
// the first discarded picture. Use the streaming compositor for these cuts
// so playback, scrubbing and export select frames by presentation timestamp.
export function needsPreciseTransitionPlayback(
  track: Track, start: number, videoDuration: (id: string) => number | undefined,
) {
  if (!track.transitions.length) return false;
  const clips = new Map(track.clips.map(clip => [clip.id, clip]));
  return track.transitions.some(t => {
    const left = clips.get(t.clipAId);
    if (!left) return false;
    const right = t.clipBId ? clips.get(t.clipBId) : undefined;
    const end = left.startTime + left.duration;
    if (start >= (right ? end + t.duration / 2 : t.edge === "in" ? left.startTime + t.duration : end)) return false;
    if (right && right.inPoint > 0 && videoDuration(right.mediaId) !== undefined) return true;
    const duration = videoDuration(left.mediaId);
    if (duration === undefined) return false;
    return !right && t.edge === "in" ? left.inPoint > 0 : left.outPoint < duration;
  });
}

// When playback starts on the second half of a dissolve the native window
// can exclude the already-ended outgoing clip. Compose the full project in
// that case, just as when an image layer participates in the transition.
export function nativeTransitionPair<T extends { clip: Clip }>(
  transition: { clipA: Clip; clipB: Clip | null },
  lookup: (id: string) => T | undefined,
) {
  const outgoing = lookup(transition.clipA.id);
  const incoming = transition.clipB && lookup(transition.clipB.id);
  if (!outgoing || (transition.clipB && !incoming)) return null;
  return { outgoing, incoming };
}

// A transition replaces only its own track. Use the export compositor during
// that window so the other tracks, captions and adjustment layers draw once.
export async function drawTransitionComposition(
  ctx: CanvasRenderingContext2D,
  engine: Pick<VideoEngine, "renderFrame"> | null,
  project: Project,
  time: number,
  isCurrent: () => boolean,
  provide?: PreviewFrameProvider,
  beforePresent?: () => Promise<void>,
): Promise<boolean> {
  if (!engine) return false;
  const { width, height } = ctx.canvas;
  try {
    const { image } = provide
      ? await engine.renderFrame(project, time, width, height, provide)
      : await engine.renderFrame(project, time, width, height);
    try {
      if (beforePresent) await beforePresent();
      if (!isCurrent() || ctx.canvas.width !== width || ctx.canvas.height !== height) return true;
      ctx.drawImage(image, 0, 0, width, height);
      return true;
    } finally {
      image.close();
    }
  } catch (error) {
    console.warn("[Preview] Transition composition failed:", error);
    return false;
  }
}
