import type { ActionError, Clip, MediaItem, Project, Track } from "../types";

export interface MediaReference {
  mediaId: string;
  id: string;
  name: string;
  type: MediaItem["type"];
  startTime?: number;
  outPoint: number;
  audioTrackIndex?: number;
  protected: boolean;
}

// Only timeline clips can be removed with a library item. Nested content,
// motion assets and linked edits must first be resolved in their own editor.
export function mediaReferences(project: Project): MediaReference[] {
  const refs: MediaReference[] = [];
  const linked = new Set<string>();
  const mark = (id: unknown) => { if (typeof id === "string") linked.add(id); };
  mark(project.timeline.beatAnalysis?.sourceClipId);
  for (const mask of project.masks ?? []) mark(mask.clipId);
  for (const text of project.textClips ?? []) mark(text.metadata?.captionSourceClipId);
  for (const track of project.timeline.tracks) {
    for (const transition of track.transitions ?? []) {
      mark(transition.clipAId);
      mark(transition.clipBId);
    }
    for (const clip of track.clips) mark(clip.metadata?.separatedFromClipId);
  }

  const add = (clip: Clip, track?: Track, compound?: string) => {
    // Synthetic timeline shells have their own persisted backing objects.
    if (/^(compound:|(?:text|shape|svg|sticker|motion)-)/.test(clip.mediaId) &&
        !project.mediaLibrary.items.some(item => item.id === clip.mediaId)) return;
    const meta = clip.metadata;
    refs.push({
      id: clip.id, mediaId: clip.mediaId,
      type: track?.type === "audio" || track?.type === "image" ? track.type : "video",
      name: compound ?? track?.name ?? clip.trackId,
      startTime: clip.startTime,
      outPoint: (clip.freezeFrames ?? []).reduce(
        (end, frame) => Math.max(end, clip.inPoint + frame.sourceTime), clip.outPoint,
      ),
      audioTrackIndex: clip.audioTrackIndex ?? (meta?.separatedFromClipId ? 0 : undefined),
      protected: !!(compound != null || track?.locked || track?.groupId || linked.has(clip.id) ||
        meta?.audioDetached || meta?.separatedFromClipId || meta?.templateSource ||
        meta?.templateManaged || meta?.appliedTemplates?.length),
    });
  };
  for (const track of project.timeline.tracks) {
    for (const clip of track.clips) add(clip, track);
  }
  for (const compound of project.compoundClips ?? []) {
    // The nested editor stores the same clips in both a flat and per-track list.
    const seen = new Set<string>();
    for (const track of compound.content.tracks) {
      for (const clip of track.clips) {
        add(clip, track, compound.name);
        seen.add(clip.id);
      }
    }
    for (const clip of compound.content.clips) {
      if (!seen.has(clip.id)) add(clip, undefined, compound.name);
    }
  }
  for (const scene of project.motionCompositions ?? []) {
    for (const asset of scene.assets ?? []) {
      if (asset.mediaId) refs.push({
        mediaId: asset.mediaId, id: asset.id, name: scene.name, protected: true,
        type: asset.type === "audio" || asset.type === "video" ? asset.type : "image",
        outPoint: asset.duration ?? 0,
      });
    }
    for (const clip of scene.audioClips ?? []) {
      if (clip.mediaId) refs.push({
        mediaId: clip.mediaId, id: clip.id, name: scene.name, protected: true, type: "audio",
        startTime: clip.startTime, outPoint: (clip.trimStart ?? 0) + clip.duration, audioTrackIndex: 0,
      });
    }
  }
  return refs;
}

export function checkMediaDeletion(
  project: Project, mediaId: string, confirmedClipIds: readonly string[] = [],
): ActionError | undefined {
  if (!Array.isArray(confirmedClipIds)) {
    return { code: "INVALID_PARAMS", message: "Expected a list of confirmed clips." };
  }
  const refs = mediaReferences(project).filter(ref => ref.mediaId === mediaId);
  const confirmed = new Set(confirmedClipIds);
  if (refs.length !== confirmedClipIds.length || refs.length !== confirmed.size ||
      refs.some(ref => ref.protected || !confirmed.has(ref.id))) {
    return { code: "INVALID_PARAMS", message: "Review all affected clips before deleting this source." };
  }
}

export function checkMediaSource(item: MediaItem, refs: readonly MediaReference[]): ActionError | undefined {
  const end = refs.reduce((max, ref) => Math.max(max, ref.outPoint), 0);
  const { duration, hasAudio, channels, audioTrackCount } = item.metadata;
  if (item.type !== "image" && refs.length &&
      (!Number.isFinite(end) || !Number.isFinite(duration) || duration <= 0 || duration + 1e-6 < end)) {
    return {
      code: "OUT_OF_BOUNDS",
      message: `This source must cover at least ${end.toFixed(3)} s for ${refs.length} reference(s).`,
      details: { end, count: refs.length },
    };
  }
  const audioTracks = audioTrackCount ?? ((hasAudio ?? channels > 0) ? 1 : 0);
  if (refs.some(ref => ref.audioTrackIndex !== undefined && ref.audioTrackIndex >= audioTracks)) {
    return { code: "INCOMPATIBLE_TYPE", message: "A referenced audio track is missing from this source." };
  }
}
