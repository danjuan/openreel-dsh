import { v4 as uuid } from "uuid";
import {
  getClipMediaCapabilities, getTrackItems, hasAudioLink, trackEditRestriction,
  type ActionErrorCode, type ActionResult,
  type Clip, type Track,
} from "@openreel/core";
import { piEditorLabel } from "../../pi/editor-copy-runtime";
import type { ProjectState } from "../project-store";

type Editor = Pick<ProjectState, "project" | "getClip" | "applyTrackEdit">;

function failure(code: ActionErrorCode, message: string): ActionResult {
  return { success: false, error: { code, message: piEditorLabel(message) } };
}

function trackRestriction(track: Track): ActionResult | undefined {
  const restriction = trackEditRestriction(track);
  if (restriction === "locked") return failure("TRACK_LOCKED", "Unlock the linked tracks first.");
  if (restriction) return failure("INVALID_PARAMS", "Ungroup the linked tracks first.");
}

function audioLink(clip: Clip): string | undefined {
  return hasAudioLink(clip) ? clip.metadata?.separatedFromClipId ?? clip.id : undefined;
}

export function separateClipAudio(store: Editor, clipId: string): ActionResult {
  const { project } = store;
  const tracks = project.timeline.tracks;
  const video = store.getClip(clipId);
  const source = tracks.find(track => track.id === video?.trackId);
  if (!video || !source) return failure("CLIP_NOT_FOUND", "Clip not found");
  const restriction = trackRestriction(source);
  if (restriction) return restriction;
  if (video.metadata?.audioDetached || video.metadata?.audioOnly || video.metadata?.separatedFromClipId ||
      tracks.some(track => track.clips.some(c => c.metadata?.separatedFromClipId === clipId))) {
    return failure("INVALID_PARAMS", "Audio has already been separated.");
  }
  const media = project.mediaLibrary.items.find(item => item.id === video.mediaId);
  if (media?.type !== "video" || !getClipMediaCapabilities(video, media).audio) {
    return failure("MEDIA_NOT_FOUND", "Media has no audio to separate");
  }
  const count = media.metadata.audioTrackCount ?? 1;
  const active = video.audioTrackIndex ?? 0;
  if (!Number.isSafeInteger(count) || !Number.isSafeInteger(active) || active < 0 || active >= count) {
    return failure("INVALID_PARAMS", "The selected audio stream is unavailable.");
  }

  const next = tracks.map(track => track !== source ? track : {
    ...source, clips: source.clips.map(clip => clip.id !== clipId ? clip : {
      ...clip, volume: 0, metadata: { ...clip.metadata, audioDetached: true },
    }),
  });
  // Use dedicated tracks. Reusing an arbitrary audio track can collide with dialogue
  // or music and inherit its mute, solo, grouping or lock settings.
  const previous = tracks.filter(track => track.type === "audio").length;
  for (let index = 0; index < count; index++) {
    const id = uuid();
    const trackId = uuid();
    const sound: Clip = {
      id, trackId, mediaId: video.mediaId, audioTrackIndex: index,
      startTime: video.startTime, inPoint: video.inPoint, outPoint: video.outPoint,
      duration: video.duration, speed: video.speed, reversed: video.reversed,
      pitchCorrection: video.pitchCorrection, speedKeyframes: video.speedKeyframes,
      freezeFrames: video.freezeFrames?.map(frame => ({ ...frame, clipId: id })),
      volume: video.volume, fade: video.fade, automation: video.automation,
      effects: [], audioEffects: video.audioEffects, keyframes: [],
      transform: {
        position: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, anchor: { x: 0.5, y: 0.5 },
        rotation: 0, opacity: 1,
      },
      metadata: { audioOnly: true, separatedFromClipId: video.id },
    };
    next.push({
      id: trackId, name: `${piEditorLabel("Audio")} ${previous + index + 1}`, type: "audio",
      clips: [structuredClone(sound)], transitions: [], locked: false, hidden: source.hidden,
      // Extra streams stay available without suddenly adding a second language to the mix.
      muted: source.muted || index !== active, solo: source.solo && index === active,
    });
  }
  store.applyTrackEdit(next, "Separate Audio");
  return { success: true };
}

export function unlinkClipAudio(store: Editor, clipId: string): ActionResult {
  const clip = store.getClip(clipId);
  if (!clip) return failure("CLIP_NOT_FOUND", "Clip not found");
  const link = audioLink(clip);
  if (!link) return failure("INVALID_PARAMS", "This clip has no linked audio.");
  const tracks = store.project.timeline.tracks;
  const linked = tracks.filter(track => track.clips.some(c => audioLink(c) === link));
  for (const track of linked) {
    const restriction = trackRestriction(track);
    if (restriction) return restriction;
  }
  const next = tracks.map(track => !linked.includes(track) ? track : {
    ...track, clips: track.clips.map(c => {
      if (audioLink(c) !== link) return c;
      const metadata = { ...c.metadata };
      if (metadata.separatedFromClipId) {
        delete metadata.separatedFromClipId;
        metadata.audioOnly = true;
      } else {
        metadata.audioLinkReleased = true;
      }
      return { ...c, metadata };
    }),
  });
  store.applyTrackEdit(next, "Unlink Audio and Video");
  return { success: true };
}

export function moveLinkedAudio(
  store: Editor, clip: Clip, startTime: number, targetTrackId?: string,
): ActionResult | undefined {
  if (!audioLink(clip)) return;
  return moveClipsTogether(store, [{ clipId: clip.id, startTime, trackId: targetTrackId }]);
}

/** Resolve every selection against the same snapshot before committing any movement. */
export function moveClipsTogether(
  store: Editor, moves: Parameters<ProjectState["moveClips"]>[0],
): ActionResult {
  const tracks = store.project.timeline.tracks;
  const selected = new Map<string, { trackId: string; startTime: number }>();
  const deltas = new Map<string, number>();
  for (const move of moves) {
    const clip = store.getClip(move.clipId);
    if (!clip) return failure("CLIP_NOT_FOUND", "Clip not found");
    if (!Number.isFinite(move.startTime) || move.startTime < 0) {
      return failure("INVALID_TIME_RANGE", "Linked audio would start before the timeline.");
    }
    const trackId = move.trackId ?? clip.trackId;
    const previous = selected.get(clip.id);
    const link = audioLink(clip);
    const delta = move.startTime - clip.startTime;
    const linkedDelta = link ? deltas.get(link) : undefined;
    if ((previous && (previous.trackId !== trackId || previous.startTime !== move.startTime)) ||
        (linkedDelta !== undefined && Math.abs(delta - linkedDelta) > 1e-6)) {
      return failure("INVALID_PARAMS", "Linked clips must move by the same amount.");
    }
    selected.set(clip.id, { trackId, startTime: move.startTime });
    if (link && linkedDelta === undefined) deltas.set(link, delta);
  }

  const placements = new Map<string, Clip[]>();
  const moved = new Set<string>();
  let changed = false;
  for (const track of tracks) {
    for (const member of track.clips) {
      const explicit = selected.get(member.id);
      const link = audioLink(member);
      const delta = link ? deltas.get(link) : undefined;
      if (!explicit && delta === undefined) continue;
      const restriction = trackRestriction(track);
      if (restriction) return restriction;
      const trackId = explicit?.trackId ?? track.id;
      const position = delta === undefined ? explicit!.startTime : member.startTime + delta;
      if (!Number.isFinite(position) || position < 0) {
        return failure("INVALID_TIME_RANGE", "Linked audio would start before the timeline.");
      }
      changed ||= position !== member.startTime || trackId !== track.id;
      const added = placements.get(trackId) ?? [];
      added.push({ ...member, trackId, startTime: position });
      placements.set(trackId, added);
      moved.add(member.id);
    }
  }
  for (const [trackId, clips] of placements) {
    const target = tracks.find(track => track.id === trackId);
    if (!target) return failure("TRACK_NOT_FOUND", "Track not found");
    const restriction = trackRestriction(target);
    if (restriction) return restriction;
    const existing = getTrackItems(store.project, trackId).filter(item => !moved.has(item.id));
    for (const item of clips) {
      const overlaps = (other: { startTime: number; duration: number }) =>
        item.startTime < other.startTime + other.duration - 1e-6 &&
        other.startTime < item.startTime + item.duration - 1e-6;
      if (existing.some(overlaps) || clips.some(other => other !== item && overlaps(other))) {
        return failure("OVERLAP_DETECTED", "The linked clips would overlap another item.");
      }
    }
  }
  if (!changed) return { success: true };
  const next = tracks.map(track => {
    const added = placements.get(track.id) ?? [];
    if (!added.length && !track.clips.some(c => moved.has(c.id))) return track;
    const clips = [...track.clips.filter(c => !moved.has(c.id)), ...added];
    clips.sort((a, b) => a.startTime - b.startTime);
    return { ...track, clips };
  });
  store.applyTrackEdit(next, deltas.size ? "Move linked audio and video" : "Move clips");
  return { success: true };
}
