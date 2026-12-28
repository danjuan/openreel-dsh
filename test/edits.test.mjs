import test from "node:test";
import assert from "node:assert/strict";
import { planEdit } from "../src/edits/index.js";
import { ACTIONS, validateRequest } from "../src/edits/request.js";
import { validateDraft } from "../editor/packages/core/src/pi-draft-format.mjs";

function empty() {
  return {
    id: "project-1", name: "Film", createdAt: 10, modifiedAt: 10,
    settings: { width: 960, height: 540, frameRate: 30, sampleRate: 48000, channels: 2 },
    mediaLibrary: { items: [
      { id: "red", name: "red.mp4", type: "video", metadata: { duration: 10 } },
      { id: "green", name: "green.mp4", type: "video", metadata: { duration: 12 } },
      { id: "photo", name: "photo.png", type: "image", metadata: { duration: 0 } },
    ] },
    timeline: { tracks: [], subtitles: [], markers: [], duration: 0 },
  };
}

function ids() {
  let i = 0;
  return { id: () => `uid-${++i}`, now: () => 60 };
}

function withClips() {
  const options = ids();
  const first = planEdit(empty(), 0, { action: "insert", mediaId: "red", expectedRevision: 0 }, options);
  return planEdit(first.project, 1, { action: "insert", mediaId: "green", expectedRevision: 1 }, options).project;
}

function checkRecord(project, revision) {
  validateDraft({ formatVersion: 2, revision, project,
    mediaPaths: { red: "red.mp4", green: "green.mp4", photo: "photo.png" } });
}

test("read, trim the second clip to five seconds, cancel deletion, then confirm exactly once", () => {
  const original = withClips();
  const snapshot = structuredClone(original);
  const { result: initial } = planEdit(original, 2, { action: "read" });
  const [first, second] = initial.tracks[0].clips;
  assert.equal(initial.duration, 22);
  assert.equal(second.startTime, 10);
  const trim = planEdit(original, 2, {
    action: "trim", expectedRevision: initial.revision, clipId: second.id, duration: 5,
  });
  assert.equal(trim.review, undefined);
  assert.equal(trim.result.revision, 3);
  assert.equal(trim.result.duration, 15);
  assert.deepEqual(trim.result.tracks[0].clips[0], first);
  assert.equal(trim.result.tracks[0].clips[1].outPoint, 5);
  assert.deepEqual(original, snapshot);
  checkRecord(trim.project, 3);

  const request = { action: "delete", expectedRevision: 3, clipId: first.id };
  const proposal = planEdit(trim.project, 3, request);
  assert.deepEqual(proposal.review, {
    action: "delete", clipId: first.id, name: "red.mp4", trackId: initial.tracks[0].id,
    trackName: initial.tracks[0].name, startTime: 0, duration: 10, affectedClipIds: [], shifted: [],
  });
  // Dismissing the proposal cannot alter the active project.
  assert.equal(trim.project.timeline.tracks[0].clips.length, 2);
  assert.equal(trim.project.timeline.tracks[0].clips[1].duration, 5);
  // Only the confirmed candidate is passed to the editor's save operation.
  const accepted = planEdit(trim.project, 3, request);
  checkRecord(accepted.project, 4);
  assert.equal(accepted.project.timeline.tracks[0].clips.length, 1);
  assert.equal(accepted.project.timeline.tracks[0].clips[0].startTime, 10);
  assert.equal(accepted.project.mediaLibrary.items.length, 3);
  assert.throws(() => planEdit(accepted.project, 4, request), { code: "REVISION_CONFLICT" });
});

test("ripple preview enumerates the moved clips and leaves unrelated tracks and text alone", () => {
  const project = withClips();
  const [first, second] = project.timeline.tracks[0].clips;
  project.textClips = [{ id: "title", trackId: "titles", startTime: 12, duration: 1 }];
  project.timeline.tracks.push({ ...project.timeline.tracks[0], id: "titles", clips: [] });
  const proposal = planEdit(project, 2, { action: "ripple_delete", expectedRevision: 2, clipId: first.id });
  assert.deepEqual(proposal.review.shifted, [{ id: second.id, name: "green.mp4", from: 10, to: 0 }]);
  assert.deepEqual(proposal.review.affectedClipIds, [second.id]);
  assert.equal(proposal.project.timeline.tracks[0].clips[0].startTime, 0);
  assert.equal(proposal.project.timeline.duration, 13);
  assert.equal(proposal.project.textClips[0].startTime, 12);
  assert.equal(project.timeline.tracks[0].clips[1].startTime, 10);
  checkRecord(proposal.project, 3);
});

test("source trim bounds and timeline split coordinates are distinct, including after moving", () => {
  const options = ids();
  const inserted = planEdit(empty(), 0, {
    action: "insert", expectedRevision: 0, mediaId: "green", inPoint: 3, outPoint: 11, startTime: 20,
  }, options);
  const clip = inserted.project.timeline.tracks[0].clips[0];
  const split = planEdit(inserted.project, 1, {
    action: "split", expectedRevision: 1, clipId: clip.id, time: 22,
  }, options);
  const [left, right] = split.result.tracks[0].clips;
  assert.deepEqual([left.inPoint, left.outPoint, left.duration], [3, 5, 2]);
  assert.deepEqual([right.inPoint, right.outPoint, right.duration], [5, 11, 6]);
  assert.notEqual(left.id, right.id);
  const moved = planEdit(split.project, 2, {
    action: "move", expectedRevision: 2, clipId: right.id, startTime: 1,
  }, options);
  assert.equal(moved.result.tracks[0].clips[0].id, right.id);
  const trimmed = planEdit(moved.project, 3, {
    action: "trim", expectedRevision: 3, clipId: right.id, inPoint: 6, duration: 4,
  }, options);
  assert.deepEqual(trimmed.result.tracks[0].clips[0],
    { id: right.id, mediaId: "green", startTime: 1, duration: 4, inPoint: 6, outPoint: 10 });
  checkRecord(trimmed.project, 4);
});

test("default still duration, explicit destination track and overlap protection", () => {
  const p = withClips();
  const image = planEdit(p, 2, { action: "insert", expectedRevision: 2, mediaId: "photo" });
  const [imageTrack, videoTrack] = image.result.tracks;
  assert.equal(imageTrack.clips[0].duration, 5);
  const request = { action: "move", expectedRevision: 3, clipId: imageTrack.clips[0].id, trackId: videoTrack.id };
  assert.throws(() => planEdit(image.project, 3, { ...request, startTime: 20 }), { code: "OVERLAP" });
  const moved = planEdit(image.project, 3, { ...request, startTime: 22 });
  assert.equal(moved.result.tracks[0].clips.length, 0);
  assert.equal(moved.result.tracks[1].clips.at(-1).id, imageTrack.clips[0].id);
  assert.equal(moved.result.duration, 27);
  checkRecord(moved.project, 4);
});

test("AI input cannot authorize changes, access local files, or use an invalid action", () => {
  assert.equal(ACTIONS.includes("read"), true);
  const deletion = { action: "delete", expectedRevision: 1, clipId: "clip" };
  for (const request of [
    null, [], {}, { action: "__proto__" }, { ...deletion, confirmed: true },
    { ...deletion, expectedRevision: 1.25 }, { ...deletion, clipId: "" },
    { action: "insert", expectedRevision: 1, path: "../private.mp4" },
    { action: "move", expectedRevision: 2, clipId: "x", startTime: Infinity },
    { action: "trim", expectedRevision: 2, clipId: "x", duration: -1 },
    { action: "split", expectedRevision: 2, clipId: "x", time: NaN },
    { action: "read", sessionId: "other" },
  ]) assert.throws(() => validateRequest(request), { code: "INVALID_ARGUMENT" });
});

test("empty projects and summaries reveal no private media data", () => {
  const read = { action: "read" };
  assert.deepEqual(planEdit(null, 0, read).result.tracks, []);
  assert.throws(() => planEdit(null, 0, { action: "insert", mediaId: "red", expectedRevision: 0 }),
    { code: "NO_PROJECT" });
  const project = withClips();
  project.mediaLibrary.items[0].fileHandle = { path: "private-data" };
  project.mediaLibrary.items[0].metadata.privateTag = "private-data";
  project.timeline.tracks[0].clips[0].metadata = { notes: "private-data" };
  assert.doesNotMatch(JSON.stringify(planEdit(project, 2, read)), /private-data|fileHandle|blob/);
});

test("invalid bounds, locked tracks, linked effects, and mixed-track ripples fail without mutation", () => {
  const p = withClips();
  const track = p.timeline.tracks[0];
  const [first, second] = track.clips;
  const action = (op, params = {}) => planEdit(p, 2, {
    action: op, expectedRevision: 2, clipId: first.id, ...params,
  });
  assert.throws(() => action("trim", { duration: 40 }), { code: "INVALID_EDIT" });
  assert.throws(() => action("split", { time: 10 }), { code: "INVALID_EDIT" });
  assert.throws(() => action("move", { startTime: 4 }), { code: "OVERLAP" });
  assert.throws(() => action("move", { startTime: 2, trackId: "invalid" }), { code: "TRACK_NOT_FOUND" });
  track.locked = true;
  assert.throws(() => action("delete"), { code: "TRACK_LOCKED" });
  track.locked = false;
  first.speed = 2;
  assert.throws(() => action("split", { time: 1 }), { code: "UNSUPPORTED" });
  track.transitions.push({ id: "fade", clipAId: first.id, clipBId: second.id });
  assert.throws(() => action("delete"), { code: "UNSUPPORTED" });
  track.transitions = [];
  p.textClips = [{ id: "label", trackId: track.id, startTime: 24, duration: 2 }];
  assert.throws(() => action("ripple_delete"), { code: "UNSUPPORTED" });
  assert.deepEqual(track.clips.map(c => c.startTime), [0, 10]);
});

test("a response exceeding the transport limit cannot hand the caller a commit candidate", () => {
  const project = withClips();
  project.name = "片".repeat(180_000);
  const clip = project.timeline.tracks[0].clips[1];
  assert.throws(() => planEdit(project, 2, {
    action: "trim", expectedRevision: 2, clipId: clip.id, duration: 1,
  }), { code: "RESULT_TOO_LARGE" });
  assert.equal(clip.duration, 12);
});

test("default video append respects grouped main footage without editing caption or music tracks", () => {
  const p = withClips();
  const main = p.timeline.tracks[0];
  main.groupId = 'g';
  const captions = { ...main, id: 'cc', role: 'captions', clips: [] };
  p.timeline.tracks.unshift(captions);
  p.textClips = [{ id: 'words', trackId: 'cc', startTime: 1, duration: 3 }];
  const request = { action: "insert", mediaId: "red", duration: 3, expectedRevision: 2 };
  const plan = planEdit(p, 2, request);
  assert.equal(plan.result.duration, 25);
  assert.equal(plan.result.tracks.at(-1).clips.at(-1).startTime, 22);
  const cc = plan.result.tracks[0];
  assert.equal(cc.role, "captions");
  assert.equal(cc.groupId, 'g');
  assert.equal(cc.editable, false);
  assert.equal(cc.occupiedUntil, 4);
  assert.deepEqual(plan.project.timeline.tracks[1], main);
  assert.throws(() => planEdit(p, 2, { ...request, trackId: main.id }), {code:"UNSUPPORTED"});
  const separateTrack = { ...main, id: "overlay", groupId: undefined, clips: [] };
  p.timeline.tracks.push(separateTrack);
  assert.equal(planEdit(p, 2, request).result.duration, 25);
  assert.equal(planEdit(p, 2, { ...request, trackId: separateTrack.id }).result.tracks.at(-1).clips[0].startTime, 0);
});

test("a supplied time mapper cannot bypass animation, transition, link or revision checks", () => {
  const project = withClips();
  const track = project.timeline.tracks[0];
  const [clip, next] = track.clips;
  clip.reversed = true;
  const request = { action: "split", clipId: clip.id, time: 1, expectedRevision: 2 };
  let calls = 0;
  const options = { splitRetimed: () => { calls++; } };
  const split = () => planEdit(project, 2, request, options);
  assert.throws(() => planEdit(project, 3, request, options), { code: "REVISION_CONFLICT" });
  clip.fade = { fadeIn: 0.2 };
  assert.throws(split, { code: "UNSUPPORTED" });
  delete clip.fade;
  clip.keyframes = [{ time: 0 }];
  assert.throws(split, { code: "UNSUPPORTED" });
  delete clip.keyframes;
  track.transitions.push({ id: "fade", clipAId: clip.id, clipBId: next.id });
  assert.throws(split, { code: "UNSUPPORTED" });
  track.transitions.pop();
  next.metadata = { separatedFromClipId: clip.id };
  assert.throws(split, { code: "UNSUPPORTED" });
  delete next.metadata;
  assert.equal(calls, 0);
  assert.throws(split, { code: "UNSUPPORTED" });
  assert.equal(calls, 1);
  assert.deepEqual(track.clips, [clip, next]);
});
