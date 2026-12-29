import { croppedCaption, shiftedCaptionStart } from "../../editor/apps/web/src/utils/linked-caption-edit.ts";
import { fail } from "./request.js";

// Keep arbitrary track groups protected. A group made by the caption editor
// pairs a single source row with one or more caption rows. Empty rows are
// allowed so trimming the last cue does not disable further media edits.
export function captionLinks(project) {
  const counts = new Map();
  const occupied = new Set();
  for (const title of project.textClips ?? []) {
    occupied.add(title.trackId);
    const sourceId = title.metadata?.captionSourceClipId;
    if (sourceId) counts.set(sourceId, (counts.get(sourceId) ?? 0) + 1);
  }
  const groups = new Map();
  for (const track of project.timeline.tracks) {
    if (!track.groupId) continue;
    if (!groups.has(track.groupId)) groups.set(track.groupId, []);
    groups.get(track.groupId).push(track);
  }
  const sources = new Set();
  for (const rows of groups.values()) {
    const captions = rows.filter(row => row.role === "captions" || row.name === "Captions");
    if (!captions.length || captions.length !== rows.length - 1 || captions.some(row => row.clips.length)) continue;
    const source = rows.find(row => !captions.includes(row));
    if (source.clips.some(clip => counts.has(clip.id)) || !captions.some(row => occupied.has(row.id))) {
      sources.add(source.id);
    }
  }
  return { counts, sources };
}

function splitCaption(title, right, id) {
  const time = right.startTime;
  const end = title.startTime + title.duration;
  if (end <= time) return [title];
  const metadata = { ...title.metadata, captionSourceClipId: right.id };
  if (title.startTime >= time) return [{ ...title, metadata }];
  return [
    { ...title, duration: time - title.startTime },
    { ...title, id: id(), startTime: time, duration: end - time, metadata },
  ];
}

function trimCaption(title, source, trimmed) {
  // An edit of inPoint keeps the clip's timeline start fixed. Crop in the
  // old timeline clock then move the surviving text to the new source origin.
  const delta = (trimmed.inPoint - source.inPoint) / (source.speed ?? 1);
  const start = source.startTime + delta;
  const kept = croppedCaption(title, start, start + trimmed.duration);
  if (kept.duration <= 1e-6) return [];
  return [{ ...title, startTime: shiftedCaptionStart(kept, -delta), duration: kept.duration }];
}

export function assertCaptionTrack(track) {
  if (!track) fail("TRACK_NOT_FOUND", "Check the linked caption track in the editor.");
  if (track.locked) fail("TRACK_LOCKED", "Unlock the linked caption track first.");
}

// The UI also permits manually grouped overlays; only an explicit source id
// authorizes a chat operation to move, rebind or remove a title.
export function applyLinkedCaptions(project, edit, id) {
  if (!edit || !project.textClips?.length) return;
  const { source, review, moved, trimmed, right } = edit;
  const shifts = edit.shifts ?? new Map(review?.shifted.map(item => [item.id, item.to - item.from]));
  if (moved) shifts.set(source.id, moved.startTime - source.startTime);
  const tracks = new Map(project.timeline.tracks.map(track => [track.id, track]));
  const removed = new Set();
  const added = [];
  const titles = project.textClips.flatMap(title => {
    const clipId = title.metadata?.captionSourceClipId;
    if (clipId !== source.id && !shifts.has(clipId)) return [title];
    assertCaptionTrack(tracks.get(title.trackId));
    let replacements;
    if (shifts.has(clipId)) {
      replacements = [{ ...title, startTime: shiftedCaptionStart(title, shifts.get(clipId)) }];
    } else if (trimmed) {
      if (edit.shifts && source.inPoint === trimmed.inPoint && title.startTime >= source.startTime &&
          title.startTime + title.duration <= source.startTime + trimmed.duration) return [title];
      replacements = trimCaption(title, source, trimmed);
    } else if (right) replacements = splitCaption(title, right, id);
    else replacements = [];
    if (replacements[0] === title) return [title];
    removed.add(title.id);
    added.push(...replacements);
    return replacements;
  });
  if (!removed.size) return;
  if (review) {
    review.removedCaptions = removed.size - added.length;
    review.shiftedCaptions = added.length;
  }
  project.textClips = titles;
  return { removed, added };
}
