import { calculateProjectDuration } from "../../editor/packages/core/src/timeline/project-duration.ts";
import { TRANSITION_TYPES } from "../../editor/packages/core/src/types/effects.ts";
import { getTimelineItems, getTrackItems, hasAudioLink, trackEditRestriction, validSourceRange } from "../../editor/packages/core/src/timeline/timeline-items.ts";
import { fail, MAX_RESULT_BYTES, validateRequest } from "./request.js";
import { applyLinkedCaptions, assertCaptionTrack, captionLinks } from "./linked-captions.js";

const EPSILON = 1e-6;
const ordered = (a, b) => a.startTime - b.startTime || a.id.localeCompare(b.id);
const newId = () => crypto.randomUUID();

function restriction(track, sources) {
  const reason = trackEditRestriction(track);
  return reason === "grouped" && sources.has(track.id) ? undefined : reason;
}

// Only return editorial data. In particular, never let blobs, handles, local
// paths, project metadata or a full serialized project reach the model.
function describe(project, revision) {
  if (!project) return { revision, name: null, duration: 0, media: [], tracks: [] };
  const { counts, sources } = captionLinks(project);
  const ends = new Map();
  for (const item of getTimelineItems(project)) {
    ends.set(item.trackId, Math.max(ends.get(item.trackId) ?? 0, item.startTime + item.duration));
  }
  return {
    revision,
    name: project.name,
    duration: calculateProjectDuration(project),
    media: project.mediaLibrary.items.map(({ id, name, type, metadata }) => ({
      id, name, type, duration: metadata.duration,
    })),
    tracks: project.timeline.tracks.map(track => ({
      id: track.id, name: track.name, type: track.type, locked: track.locked,
      ...(track.role && { role: track.role }),
      ...(track.groupId && { groupId: track.groupId }),
      ...(restriction(track, sources) && {
        editable: false, reason: restriction(track, sources), occupiedUntil: ends.get(track.id) ?? 0,
      }),
      clips: track.clips.map(({ id, mediaId, startTime, duration, inPoint, outPoint, metadata }) => ({
        id, mediaId, startTime, duration, inPoint, outPoint,
        ...(counts.has(id) && { captionCount: counts.get(id) }),
        ...(hasAudioLink({ metadata }) && { linkedAudio: true }),
      })).sort(ordered),
    })),
  };
}

function resultFor(project, revision, action, details) {
  const result = describe(project, revision);
  if (action !== "read") result.action = action;
  if (details) Object.assign(result, details);
  // Preflight the exact response before exposing an edit candidate. A commit
  // must never be reported as a failure just because its summary is too large.
  if (new TextEncoder().encode(JSON.stringify(result)).byteLength > MAX_RESULT_BYTES) {
    fail("RESULT_TOO_LARGE", "This timeline is too large for chat editing. Use the editor instead.");
  }
  return result;
}

function editableTrack(track, sources) {
  if (!track) fail("TRACK_NOT_FOUND", "Read the draft and choose a current track.");
  if (track.locked) fail("TRACK_LOCKED", "Choose an unlocked track.");
  if (restriction(track, sources)) {
    fail("UNSUPPORTED", "Use the editor for grouped or caption tracks.");
  }
  return track;
}

function mediaFor(project, id) {
  const media = project.mediaLibrary.items.find(item => item.id === id);
  if (!media || media.isPlaceholder || !["video", "audio", "image"].includes(media.type)) {
    fail("MEDIA_NOT_FOUND", "Select imported video, audio or image media from the draft.");
  }
  return media;
}

function checkLinks(project, clips, rippleTrack) {
  const ids = new Set(clips.map(clip => clip.id));
  const linked = project.timeline.tracks.some(track =>
    (track !== rippleTrack && track.transitions?.some(t => ids.has(t.clipAId) || ids.has(t.clipBId))) ||
    track.clips.some(c => ids.has(c.metadata?.separatedFromClipId)));
  if (linked || clips.some(clip => hasAudioLink(clip) || clip.metadata?.templateManaged ||
      clip.metadata?.templateSource || clip.metadata?.appliedTemplates?.length) ||
      project.masks?.some(mask => ids.has(mask.clipId)) ||
      ids.has(project.timeline.beatAnalysis?.sourceClipId)) {
    fail("UNSUPPORTED", "Use the editor for clips with dependent transitions or linked items.");
  }
  return ids;
}

function hasTimeMap(clip) {
  return (clip.speed ?? 1) !== 1 || clip.reversed || clip.speedKeyframes?.length || clip.freezeFrames?.length;
}

function checkTiming(clip, mappedSplit = false) {
  if (clip.keyframes?.length || clip.automation?.volume?.length ||
      clip.automation?.pan?.length || clip.stabilization?.enabled ||
      clip.fade?.fadeIn || clip.fade?.fadeOut ||
      (!mappedSplit && (hasTimeMap(clip) || Math.abs(clip.duration - (clip.outPoint - clip.inPoint)) > EPSILON))) {
    fail("UNSUPPORTED", "Use the editor to retime a clip with custom timing, fades or animation.");
  }
}

function checkPlacement(project, clip) {
  const end = clip.startTime + clip.duration;
  if (!Number.isFinite(end) || clip.startTime < 0 || end > 86400) {
    fail("INVALID_EDIT", "Use a timeline range within one day.");
  }
  const overlap = getTrackItems(project, clip.trackId).some(item =>
    item.id !== clip.id && item.startTime < end - EPSILON &&
    item.startTime + item.duration > clip.startTime + EPSILON);
  if (overlap) fail("OVERLAP", "Choose a free range or a different track.");
}

function sourceRange(media, request, clip) {
  const still = media.type === "image";
  const maximum = still ? 300 : media.metadata.duration;
  const inPoint = request.inPoint ?? clip?.inPoint ?? 0;
  const end = request.duration === undefined
    ? request.outPoint ?? clip?.outPoint ?? (still ? 5 : maximum)
    : inPoint + request.duration * (clip?.speed ?? 1);
  const outPoint = Math.min(end, maximum);
  if (!validSourceRange(inPoint, end, maximum) || outPoint - inPoint <= EPSILON) {
    fail("INVALID_EDIT", "Choose a non-empty source range within the media duration.");
  }
  return { inPoint, outPoint, duration: (outPoint - inPoint) / (clip?.speed ?? 1) };
}

function insert(project, request, id, sources, placementId, trackName) {
  const media = mediaFor(project, request.mediaId);
  const { tracks } = project.timeline;
  let track;
  if (request.trackId !== undefined) {
    track = editableTrack(tracks.find(t => t.id === request.trackId), sources);
  } else {
    track = tracks.find(t => t.type === media.type && !t.hidden && !trackEditRestriction(t));
    if (!track) {
      const count = tracks.filter(t => t.type === media.type).length + 1;
      track = {
        id: id(), type: media.type, name: trackName?.(media.type, count) ?? `${media.type} ${count}`,
        locked: false, hidden: false, muted: false, solo: false, clips: [], transitions: [],
      };
      if (media.type === "image") tracks.unshift(track);
      else tracks.push(track);
    }
  }
  // An implicit video append follows the picture, even when the main track
  // is grouped with captions and the only editable row is new or empty.
  // Independent audio beds and explicit track placements retain track-local time.
  let startTime = request.startTime;
  if (startTime === undefined) {
    const appendPicture = !request.trackId && media.type === "video";
    const visible = new Set(tracks.filter(t => !t.hidden && t.role !== "captions").map(t => t.id));
    const videoIds = new Set(project.mediaLibrary.items.filter(m => m.type === "video").map(m => m.id));
    startTime = getTimelineItems(project).reduce((end, item) => {
      const picture = appendPicture && item.kind === "media" && visible.has(item.trackId) &&
        videoIds.has(item.item.mediaId) && !item.item.metadata?.audioOnly && !item.item.metadata?.separatedFromClipId;
      return picture || item.trackId === track.id ? Math.max(end, item.startTime + item.duration) : end;
    }, 0);
  }
  const clip = {
    id: id(), mediaId: media.id, trackId: track.id, startTime,
    ...(placementId && { metadata: { chatPlacementId: placementId } }),
    ...sourceRange(media, request),
    effects: [], audioEffects: [], keyframes: [], volume: 1,
    transform: {
      position: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0,
      anchor: { x: 0.5, y: 0.5 }, opacity: 1, fitMode: "contain",
    },
  };
  checkPlacement(project, clip);
  track.clips.push(clip);
  return { inserted: clip.id };
}

function remove(project, track, clip, action) {
  const shifted = [];
  if (action === "ripple_delete") {
    // Match OpenReel's track-local ripple behavior. Never silently shift or
    // detach other item kinds or their references.
    const items = getTrackItems(project, track.id);
    if (items.some(item => item.kind !== "media" && item.startTime + item.duration > clip.startTime)) {
      fail("UNSUPPORTED", "Use the editor for a ripple delete on a mixed track.");
    }
    // Moving every following clip by the same amount preserves the gaps.
    // Reject a pre-existing overlap with the deleted interval.
    if (items.some(item => item.startTime < clip.startTime + clip.duration - EPSILON &&
        item.startTime + item.duration > clip.startTime + EPSILON)) {
      fail("OVERLAP", "Resolve overlapping clips before a ripple delete.");
    }
    checkLinks(project, track.clips.filter(other => other.startTime > clip.startTime));
    track.clips = track.clips.map(other => {
      if (other.startTime <= clip.startTime) return other;
      const startTime = Math.max(0, other.startTime - clip.duration);
      shifted.push({
        id: other.id, name: mediaFor(project, other.mediaId).name,
        from: other.startTime, to: startTime,
      });
      return { ...other, startTime };
    });
    shifted.sort((a, b) => a.from - b.from);
  }
  return {
    action, clipId: clip.id, name: mediaFor(project, clip.mediaId).name,
    trackId: track.id, trackName: track.name, startTime: clip.startTime, duration: clip.duration,
    affectedClipIds: shifted.map(item => item.id), shifted,
  };
}

// A detached audio clip can still reference the original video after unlinking.
export function clipMediaType(clip, type) {
  return type && (clip.metadata?.audioOnly || clip.metadata?.separatedFromClipId) ? "audio" : type;
}

// TransitionEngine anchors a two-clip transition at the end of its left
// clip. Ripple trim keeps both IDs and every seam, so retain the original
// objects (including effect settings and audioFade) and only check room.
function rippleTransitionLimit(track, items, ids, source) {
  if (!track.transitions?.length) return 0;
  const indices = new Map(items.map(({ id }, i) => [id, i]));
  const windows = new Map();
  const seen = new Set();
  function invalid() {
    fail("UNSUPPORTED", "Check transition bindings, adjacent clips and overlapping transition windows.");
  }
  function reserve(clip, side, seconds) {
    const ends = windows.get(clip.id) ?? { in: 0, out: 0 };
    if (ends[side] || clip.trackId !== track.id) invalid();
    ends[side] = seconds;
    if (ends.in + ends.out > clip.duration + EPSILON) invalid();
    windows.set(clip.id, ends);
  }
  for (const t of track.transitions) {
    if (!ids.has(t.clipAId) && !ids.has(t.clipBId)) continue;
    const index = indices.get(t.clipAId);
    const left = items[index]?.item;
    if (!left || !t.id || seen.has(t.id) || !TRANSITION_TYPES.includes(t.type) ||
        !Number.isFinite(t.duration) || t.duration <= 0 || !t.params || typeof t.params !== "object") invalid();
    seen.add(t.id);
    if (t.clipBId) {
      const right = items[index + 1]?.item;
      if (t.edge || right?.id !== t.clipBId ||
          Math.abs(right.startTime - (left.startTime + left.duration)) > 0.001) invalid();
      reserve(left, "out", t.duration / 2);
      reserve(right, "in", t.duration / 2);
    } else {
      // Older single-clip transitions default to an outro.
      const edge = t.edge ?? "out";
      if (edge !== "in" && edge !== "out") invalid();
      reserve(left, edge, t.duration);
    }
  }
  const ends = windows.get(source.id);
  return ends ? ends.in + ends.out : 0;
}

function checkTransitionRoom(remaining, minRemaining) {
  if (remaining + EPSILON < minRemaining) {
    fail("TRANSITION_TOO_SHORT", `Keep at least ${minRemaining} seconds to preserve the original transitions.`);
  }
}

// Discovery and execution must check the same set of affected clips, including
// the ones that will move but whose source ranges will stay intact.
function rippleTarget(project, clipId) {
  const { tracks } = project.timeline;
  const track = tracks.find(t => t.clips.some(clip => clip.id === clipId));
  if (!track) fail("CLIP_NOT_FOUND", "Read the draft and choose a current clip.");
  editableTrack(track, captionLinks(project).sources);
  const source = track.clips.find(clip => clip.id === clipId);
  const media = mediaFor(project, source.mediaId);
  const all = getTimelineItems(project);
  const items = all.filter(item => item.trackId === track.id);
  const type = clipMediaType(source, media.type);
  if (!["audio", "video"].includes(type) || items.some(item => item.kind !== "media" ||
      !["audio", "video"].includes(item.mediaItem?.type) || clipMediaType(item.item, item.mediaItem.type) !== type) ||
      project.nestedInstances?.some(item => item.trackId === track.id)) {
    fail("UNSUPPORTED", "Ripple trim requires an audio or video track without mixed items.");
  }
  if (source.duration - 0.001 <= EPSILON) fail("INVALID_EDIT", "This clip is too short for ripple trim.");
  let end = 0;
  const affected = [];
  for (const { item: clip, mediaItem } of items) {
    if (clip.startTime < end - EPSILON) fail("OVERLAP", "Resolve overlapping clips before ripple trimming.");
    end = clip.startTime + clip.duration;
    if (clip.startTime < source.startTime) continue;
    if (mediaItem.isPlaceholder) fail("MEDIA_NOT_FOUND", "Restore missing media before editing.");
    if (clip.trackId !== track.id || !Number.isFinite(end) || clip.startTime < 0 || clip.duration <= EPSILON ||
        !validSourceRange(clip.inPoint, clip.outPoint, mediaItem.metadata.duration)) {
      fail("INVALID_EDIT", "Check source ranges and timing on this track.");
    }
    checkTiming(clip);
    if (clip.transform?.motionPath || (clip.emphasisAnimation && clip.emphasisAnimation.type !== "none")) {
      fail("UNSUPPORTED", "Ripple trim does not support animated clips.");
    }
    affected.push(clip);
  }
  const ids = checkLinks(project, affected, track);
  if (ids.size !== affected.length || all.filter(item => ids.has(item.id)).length !== ids.size) {
    fail("INVALID_EDIT", "The timeline has ambiguous clip IDs.");
  }
  const rows = new Map(tracks.map(t => [t.id, t]));
  const owners = new Map(track.clips.map(clip => [clip.id, clip]));
  for (const title of project.textClips ?? []) {
    const owner = owners.get(title.metadata?.captionSourceClipId);
    if (!owner) continue;
    const end = title.startTime + title.duration;
    // Old manual splits can leave a cue on the right half bound to the
    // left id. Cropping the left would erase it, moving the right would strand it.
    if (!ids.has(owner.id) && end <= source.startTime + EPSILON) continue;
    if (!Number.isFinite(end) || title.duration <= 0 || title.startTime < owner.startTime - EPSILON ||
        end > owner.startTime + owner.duration + EPSILON) {
      fail("CAPTION_OUT_OF_RANGE", "Check linked captions extending outside their source clips before ripple trimming.");
    }
    if (ids.has(owner.id)) assertCaptionTrack(rows.get(title.trackId));
  }
  const minRemaining = rippleTransitionLimit(track, items, ids, source);
  return { track, source, affected, minRemaining };
}

export function assertRippleTarget(project, clipId) {
  const { source, minRemaining } = rippleTarget(project, clipId);
  checkTransitionRoom(source.duration - 0.001, minRemaining);
  return minRemaining;
}

// Build a single candidate. Never publish a trimmed clip before its followers
// and explicitly linked captions have been checked and retimed.
export function planRippleTrim(project, clipId, edge, seconds) {
  if (!["start", "end"].includes(edge) || !Number.isFinite(seconds) || seconds < 0.001 || seconds > 86400) {
    fail("INVALID_ARGUMENT", "Specify start or end and positive timeline seconds to remove.");
  }
  const { track, source, affected, minRemaining } = rippleTarget(project, clipId);
  const duration = source.duration - seconds;
  if (duration <= EPSILON || source.outPoint - source.inPoint - seconds <= EPSILON) {
    fail("INVALID_EDIT", "Ripple trim must leave a non-empty clip.");
  }
  checkTransitionRoom(duration, minRemaining);
  const trimmed = { ...source, duration, ...(edge === "start"
    ? { inPoint: source.inPoint + seconds } : { outPoint: source.outPoint - seconds }) };
  const shifts = new Map();
  const changed = new Map([[source.id, trimmed]]);
  let previous = source, updated = trimmed;
  for (const clip of affected.slice(1)) {
    // At a shared cut, use one identical floating-point boundary for both
    // clips. Independent subtractions can otherwise leave a blank frame.
    const gap = clip.startTime - (previous.startTime + previous.duration);
    const startTime = Math.abs(gap) <= EPSILON ? updated.startTime + updated.duration : clip.startTime - seconds;
    shifts.set(clip.id, startTime - clip.startTime);
    updated = { ...clip, startTime };
    changed.set(clip.id, updated);
    previous = clip;
  }
  const clips = track.clips.map(clip => changed.get(clip.id) ?? clip);
  const tracks = project.timeline.tracks.map(t => t === track ? { ...track, clips } : t);
  const next = { ...project, timeline: { ...project.timeline, tracks }, modifiedAt: Date.now() };
  applyLinkedCaptions(next, { source, trimmed, shifts });
  next.timeline.duration = calculateProjectDuration(next);
  return next;
}

function edit(project, request, id, splitRetimed, placementId, trackName) {
  const { sources } = captionLinks(project);
  if (request.action === "insert") return insert(project, request, id, sources, placementId, trackName);
  const { tracks } = project.timeline;
  const track = tracks.find(t => t.clips.some(c => c.id === request.clipId));
  if (!track) fail("CLIP_NOT_FOUND", "Read the draft and choose a current clip.");
  editableTrack(track, sources);
  const clip = track.clips.find(c => c.id === request.clipId);
  const media = mediaFor(project, clip.mediaId);
  checkLinks(project, [clip]);
  track.clips.splice(track.clips.indexOf(clip), 1);
  switch (request.action) {
    case "delete":
    case "ripple_delete":
      return { source: clip, review: remove(project, track, clip, request.action) };
    case "move": {
      const target = editableTrack(tracks.find(t => t.id === (request.trackId ?? track.id)), sources);
      const moved = { ...clip, trackId: target.id, startTime: request.startTime };
      checkPlacement(project, moved);
      target.clips.push(moved);
      return { source: clip, moved };
    }
    case "trim": {
      const constantSpeed = Number.isFinite(clip.speed) && clip.speed > 0 && !clip.reversed &&
        !clip.speedKeyframes?.length && !clip.freezeFrames?.length &&
        Math.abs(clip.duration * clip.speed - (clip.outPoint - clip.inPoint)) <= EPSILON;
      checkTiming(clip, constantSpeed);
      const trimmed = { ...clip, ...sourceRange(media, request, clip) };
      checkPlacement(project, trimmed);
      track.clips.push(trimmed);
      return { source: clip, trimmed };
    }
    case "split": {
      const mapped = !!splitRetimed && !!hasTimeMap(clip);
      checkTiming(clip, mapped);
      const offset = request.time - clip.startTime;
      if (offset <= EPSILON || clip.duration - offset <= EPSILON) {
        fail("INVALID_EDIT", "Split time must be inside the clip on the timeline.");
      }
      if (mapped) {
        // Only the editor can supply the same curve and hold clock used by export.
        const parts = splitRetimed(clip, request.time, id());
        if (!parts) fail("UNSUPPORTED", "Check the clip timing in the editor before splitting.");
        track.clips.push(...parts);
        return { source: clip, right: parts[1] };
      }
      const boundary = clip.inPoint + offset;
      const right = { ...structuredClone(clip), id: id(), startTime: request.time,
        duration: clip.duration - offset, inPoint: boundary };
      track.clips.push({ ...clip, duration: offset, outPoint: boundary }, right);
      return { source: clip, right };
    }
    default:
      fail("INVALID_ARGUMENT", "Unsupported OpenReel action.");
  }
}

/**
 * Plan one versioned change. Requests cannot approve it. If review is present,
 * the caller must confirm this exact plan in the active editor and recheck
 * revision and cancellation before committing the candidate project.
 */
export function planEdit(project, revision, request, { id = newId, now = Date.now, splitRetimed, placementId, trackName } = {}) {
  validateRequest(request);
  if (request.action === "read") return { result: resultFor(project, revision, request.action) };
  if (request.expectedRevision !== revision) {
    fail("REVISION_CONFLICT", "The draft changed. Read the latest revision before editing.");
  }
  if (!project) fail("NO_PROJECT", "Create a project and import local media first.");
  if (request.action === "import_media") {
    // Only the connected editor can resolve an input token to local bytes.
    return { inputId: request.inputId, result: { revision: revision + 1, action: request.action } };
  }
  let placement;
  if (request.action === "insert" && request.inputId !== undefined) {
    placement = placementId?.(request.inputId, mediaFor(project, request.mediaId));
    if (!placement) fail("INVALID_ARGUMENT", "Import the current attachment before placing it.");
    for (const row of project.timeline.tracks) {
      const match = row.clips.find(c => c.mediaId === request.mediaId && c.metadata?.chatPlacementId === placement);
      if (match) return { result: resultFor(project, revision, request.action, { clipId: match.id, reused: true }) };
    }
  }
  // Only the editor can generate and approve subtitles. The model receives
  // a count after commit, never audio, service settings or the transcript.
  if (request.action === "auto_caption") {
    return {
      caption: { clipId: request.clipId, language: request.language ?? "auto" },
      result: { revision: revision + 1, action: request.action },
    };
  }

  // Copy the mutable timeline containers, retaining local media handles and
  // preserving every untouched clip. The original stays valid until commit.
  const tracks = project.timeline.tracks.map(track => ({ ...track, clips: [...track.clips] }));
  const next = { ...project, timeline: { ...project.timeline, tracks } };
  const change = edit(next, request, id, splitRetimed, placement, trackName);
  const captionEdit = change.source && applyLinkedCaptions(next, change, id);
  for (const [index, track] of tracks.entries()) {
    const original = project.timeline.tracks.find(row => row.id === track.id);
    if (original && original.clips.length === track.clips.length &&
        original.clips.every((clip, i) => clip === track.clips[i])) {
      tracks[index] = original;
    } else track.clips.sort(ordered);
  }
  next.timeline.duration = calculateProjectDuration(next);
  next.modifiedAt = now();
  const result = resultFor(next, revision + 1, request.action, change.inserted && { clipId: change.inserted });
  return { project: next, result, ...(change?.review && { review: change.review }), ...(captionEdit && { captionEdit }) };
}
