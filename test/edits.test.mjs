import test from "node:test";
import assert from "node:assert/strict";
import { assertRippleTarget, planEdit, planRippleTrim } from "../src/edits/index.js";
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

function rippleSample() {
  const options = ids();
  let p = empty();
  for (const inPoint of [0, 3, 5]) {
    p = planEdit(p, 1, { action: "insert", expectedRevision: 1, mediaId: "red", inPoint, duration: 5 }, options).project;
  }
  const [track] = p.timeline.tracks;
  const [a, b, c] = track.clips;
  b.volume = 0.25;
  b.transform.scale = { x: 1.2, y: 1.2 };
  b.effects.push({ id: "fx", type: "contrast", params: { value: 0.7 }, enabled: true });
  track.groupId = "subtitled";
  p.timeline.tracks.push({ ...track, id: "cc", role: "captions", clips: [] });
  const cue = (id, owner, startTime, duration) => ({
    id, trackId: "cc", startTime, duration, text: id, style: { fontSize: 24 },
    metadata: { captionSourceClipId: owner.id },
  });
  p.textClips = [
    cue("first", a, 1, 2), cue("head", b, 5, 1), cue("cross", b, 6, 1.05),
    cue("tail", b, 7.5, 2), cue("next", c, 10.5, 1),
    { id: "independent", text: "Title", trackId: "cc", startTime: 6, duration: 4 },
  ];
  return p;
}

test("ripple trims a nonzero source in-point and moves only the affected media and explicit captions", () => {
  const p = rippleSample();
  const snapshot = structuredClone(p);
  const [a, b, c] = p.timeline.tracks[0].clips;
  assertRippleTarget(p, b.id);
  const next = planRippleTrim(p, b.id, "start", 2);
  assert.deepEqual(p, snapshot);
  assert.equal(next.mediaLibrary, p.mediaLibrary);
  assert.equal(next.timeline.duration, 13);
  assert.deepEqual(next.timeline.tracks[0].clips, [
    a, { ...b, inPoint: 5, duration: 3 }, { ...c, startTime: 8 },
  ]);
  assert.equal(next.timeline.tracks[0].clips[0], a);
  const [first, cross, tail, following, independent] = next.textClips;
  assert.equal(next.textClips.length, 5);
  assert.equal(first, p.textClips[0]);
  assert.equal(independent, p.textClips[5]);
  assert.ok(Math.abs(cross.duration - 0.05) < 1e-9);
  assert.deepEqual({ ...cross, duration: 0.05 }, { ...p.textClips[2], startTime: 5, duration: 0.05 });
  assert.deepEqual(tail, { ...p.textClips[3], startTime: 5.5 });
  assert.deepEqual(following, { ...p.textClips[4], startTime: 8.5 });
  checkRecord(next, 2);
});

test("an ordinary head trim of the second same-named video leaves the next clip and caption in place", () => {
  const p = rippleSample();
  const [a, b, c] = p.timeline.tracks[0].clips;
  p.mediaLibrary.items[1].name = p.mediaLibrary.items[0].name;
  b.mediaId = "green";
  const { result } = planEdit(p, 3, { action: "read" });
  const target = result.tracks[0].clips[1];
  assert.equal(target.id, b.id);
  const { project } = planEdit(p, 3, {
    action: "trim", expectedRevision: result.revision, clipId: target.id, inPoint: target.inPoint + 2,
  });
  assert.deepEqual(project.timeline.tracks[0].clips, [a, { ...b, inPoint: 5, duration: 3 }, c]);
  assert.equal(project.timeline.duration, 15);
  assert.deepEqual(project.textClips.find(t => t.id === "next"), p.textClips[4]);
  assert.equal(project.textClips.find(t => t.id === "tail").startTime, 5.5);
  assert.equal(project.textClips.some(t => t.id === "head"), false);
});

test("end ripple preserves existing gaps, unaffected cues and a longer independent audio bed", () => {
  const p = rippleSample();
  const [track] = p.timeline.tracks;
  const [a, b, c] = track.clips;
  c.startTime += 1.5;
  p.textClips[4].startTime += 1.5;
  p.mediaLibrary.items.push({ id: "sound", type: "audio", metadata: { duration: 20 } });
  const bed = { ...track, groupId: undefined, id: "music", type: "audio", locked: true, clips: [
    { ...a, id: "bed", mediaId: "sound", trackId: "music", duration: 20, outPoint: 20 },
  ] };
  p.timeline.tracks.push(bed);
  const next = planRippleTrim(p, b.id, "end", 2);
  assert.equal(next.timeline.duration, 20);
  assert.equal(next.timeline.tracks[2], bed);
  assert.deepEqual(next.timeline.tracks[0].clips, [
    a, { ...b, outPoint: 6, duration: 3 }, { ...c, startTime: 9.5 },
  ]);
  assert.equal(next.textClips[1], p.textClips[1]);
  assert.equal(next.textClips[2], p.textClips[2]);
  assert.deepEqual(next.textClips[3], { ...p.textClips[3], duration: 0.5 });
  assert.deepEqual(next.textClips[4], { ...p.textClips[4], startTime: 10 });
  bed.locked = false;
  assert.equal(planRippleTrim(p, "bed", "end", 0.25).timeline.duration, 19.75);
});

test("fractional ripple joins adjacent clips exactly even when their storage order differs", () => {
  const p = rippleSample();
  const [track] = p.timeline.tracks;
  const [a, b, c] = track.clips;
  Object.assign(a, { duration: 0.1, outPoint: 0.1 });
  Object.assign(b, { startTime: 0.1, duration: 0.3, outPoint: 3.3 });
  c.startTime = 0.4;
  track.clips.reverse();
  p.textClips = [{ ...p.textClips[4], startTime: c.startTime }];
  const next = planRippleTrim(p, b.id, "end", 0.2);
  const [moved, trimmed] = next.timeline.tracks[0].clips;
  assert.equal(moved.startTime, trimmed.startTime + trimmed.duration);
  assert.equal(next.textClips[0].startTime, moved.startTime);
});

test("ripple treats unlinked audio from a video and a standalone audio source alike", () => {
  const p = rippleSample();
  const track = p.timeline.tracks[0];
  track.type = "audio";
  p.mediaLibrary.items.push({ id: "wav", type: "audio", metadata: { duration: 12 } });
  const [a, b, c] = track.clips;
  a.mediaId = c.mediaId = "wav";
  b.metadata = { audioOnly: true };
  assertRippleTarget(p, b.id);
  const next = planRippleTrim(p, b.id, "start", 2);
  assert.deepEqual(next.timeline.tracks[0].clips, [
    a, { ...b, inPoint: 5, duration: 3 }, { ...c, startTime: 8 },
  ]);
});

test("ripple refuses either side of an old split with captions still bound to the left", () => {
  const p = rippleSample();
  const [a, b] = p.timeline.tracks[0].clips;
  p.textClips[2].metadata.captionSourceClipId = a.id;
  const original = structuredClone(p);
  for (const id of [a.id, b.id]) {
    assert.throws(() => assertRippleTarget(p, id), { code: "CAPTION_OUT_OF_RANGE" });
    assert.throws(() => planRippleTrim(p, id, "end", 1), { code: "CAPTION_OUT_OF_RANGE" });
    assert.deepEqual(p, original);
  }
});

function withTransitions() {
  const p = rippleSample();
  const track = p.timeline.tracks[0];
  const [a, b, c] = track.clips;
  track.transitions = [
    { id: "ab", type: "crossfade", clipAId: a.id, clipBId: b.id, duration: 0.5, params: { curve: "linear", audioFade: true } },
    { id: "bc", type: "blur", clipAId: b.id, clipBId: c.id, duration: 0.4, params: { intensity: 1.25, audioFade: true } },
    { id: "end", type: "wipe", clipAId: c.id, edge: "out", duration: 1, params: { direction: "right" } },
  ];
  return p;
}

test("head and tail ripple keep adjacent transitions, follower effects and captions bound by ID", () => {
  const p = withTransitions();
  const [track] = p.timeline.tracks;
  const [a, b, c] = track.clips;
  const original = structuredClone(p);
  assert.equal(assertRippleTarget(p, b.id), 0.45);
  for (const edge of ["start", "end"]) {
    const next = planRippleTrim(p, b.id, edge, 2);
    const row = next.timeline.tracks[0];
    assert.equal(row.transitions, track.transitions);
    assert.deepEqual(row.transitions, original.timeline.tracks[0].transitions);
    assert.deepEqual(row.clips, [
      a, { ...b, duration: 3, ...(edge === "start" ? { inPoint: 5 } : { outPoint: 6 }) }, { ...c, startTime: 8 },
    ]);
    assert.equal(next.textClips.find(t => t.id === "next").startTime, 8.5);
    assert.equal(next.timeline.duration, 13);
    checkRecord(next, 2);
  }
  assert.equal(assertRippleTarget(p, a.id), 0.25);
  assert.equal(assertRippleTarget(p, c.id), 1.2);
  assert.deepEqual(planRippleTrim(p, a.id, "end", 1).timeline.tracks[0].clips.map(c => c.startTime), [0, 4, 9]);
  assert.deepEqual(p, original);
});

test("reserve both transition halves or the entire intro/outro and never silently shorten an effect", () => {
  const p = withTransitions();
  const [track] = p.timeline.tracks;
  const [, b, c] = track.clips;
  const original = structuredClone(p);
  const limit = planRippleTrim(p, b.id, "end", 4.55);
  assert.deepEqual(limit.timeline.tracks[0].transitions, track.transitions);
  assert.throws(() => assertRippleTarget(limit, b.id), { code: "TRANSITION_TOO_SHORT" });
  assert.throws(() => planRippleTrim(p, b.id, "start", 4.551), { code: "TRANSITION_TOO_SHORT" });
  assert.throws(() => planRippleTrim(p, c.id, "end", 3.801), { code: "TRANSITION_TOO_SHORT" });
  assert.deepEqual(p, original);
  track.transitions = [
    { id: "in", type: "dipToBlack", clipAId: b.id, edge: "in", duration: 0.8, params: {} },
    { id: "out", type: "zoom", clipAId: b.id, duration: 0.7, params: { scale: 1.8 } },
  ];
  assert.equal(assertRippleTarget(p, b.id), 1.5);
  assert.throws(() => planRippleTrim(p, b.id, "start", 3.51), { code: "TRANSITION_TOO_SHORT" });
  assert.equal(planRippleTrim(p, b.id, "start", 3.5).timeline.tracks[0].transitions, track.transitions);
});

test("invalid or ambiguous transitions abort the entire ripple and other edit guards stay in force", () => {
  for (const damage of [
    (row, t) => { t.clipBId = "missing"; },
    (row, t) => { t.clipBId = row.clips[0].id; },
    (row, t) => { t.clipAId = row.clips[0].id; },
    (row, t) => { t.edge = "out"; },
    (row, t) => { t.duration = 0; },
    (row, t) => { t.duration = NaN; },
    (row, t) => { t.duration = 11; },
    (row, t) => { row.transitions.push({ ...t, id: "other" }); },
    (row, t) => { t.id = row.transitions[0].id; },
    (row, t, p) => { p.timeline.tracks[1].transitions.push({ ...t, id: "other" }); },
    row => { row.clips[2].startTime += 0.1; },
  ]) {
    const p = withTransitions();
    const row = p.timeline.tracks[0];
    damage(row, row.transitions[1], p);
    const before = structuredClone(p);
    const id = row.clips[1].id;
    assert.throws(() => assertRippleTarget(p, id), { code: "UNSUPPORTED" });
    assert.throws(() => planRippleTrim(p, id, "start", 2), { code: "UNSUPPORTED" });
    assert.deepEqual(p, before);
  }
  const p = withTransitions();
  const clipId = p.timeline.tracks[0].clips[1].id;
  for (const op of [{ action: "trim", duration: 3 }, { action: "move", startTime: 30 }, { action: "delete" }]) {
    assert.throws(() => planEdit(p, 3, { ...op, expectedRevision: 3, clipId }), { code: "UNSUPPORTED" });
  }
});

test("ripple discovery and application both reject unsafe followers before exposing any edit", () => {
  for (const [code, change] of [
    ["TRACK_LOCKED", (p, track) => { track.locked = true; }],
    ["TRACK_LOCKED", p => {
      p.timeline.tracks[1].locked = true;
      p.textClips = [p.textClips[4]]; // Only the following clip has captions.
    }],
    ["TRACK_NOT_FOUND", p => { p.textClips[4].trackId = "gone"; }],
    ["INVALID_EDIT", (p, track, c) => { c.id = track.clips[1].id; }],
    ["OVERLAP", (p, track, c) => { c.startTime -= 0.1; }],
    ["UNSUPPORTED", (p, track, c) => { c.speed = 2; }],
    ["UNSUPPORTED", (p, track, c) => { c.reversed = true; }],
    ["UNSUPPORTED", (p, track, c) => { c.metadata = { audioDetached: true }; }],
    ["UNSUPPORTED", (p, track, c) => { c.metadata = { audioOnly: true }; }],
    ["UNSUPPORTED", (p, track, c) => { track.transitions.push({ clipAId: c.id }); }],
    ["UNSUPPORTED", (p, track, c) => { c.automation = { pan: [{ time: 1, value: 0 }] }; }],
    ["UNSUPPORTED", (p, track, c) => { c.keyframes = [{ time: 1 }]; }],
    ["UNSUPPORTED", (p, track, c) => { c.transform.motionPath = { points: [] }; }],
    ["UNSUPPORTED", (p, track, c) => { c.emphasisAnimation = { type: "pulse" }; }],
    ["UNSUPPORTED", (p, track) => { p.textClips[5].trackId = track.id; }],
    ["UNSUPPORTED", (p, track) => { p.nestedInstances = [{ trackId: track.id }]; }],
  ]) {
    const p = rippleSample();
    const [track] = p.timeline.tracks;
    const [, b, c] = track.clips;
    change(p, track, c);
    const original = structuredClone(p);
    assert.throws(() => assertRippleTarget(p, b.id), { code });
    assert.throws(() => planRippleTrim(p, b.id, "start", 2), { code });
    assert.deepEqual(p, original);
  }
});

test("ripple cannot delete a whole clip, introduce an empty range or guess an invalid edge", () => {
  const p = rippleSample();
  const b = p.timeline.tracks[0].clips[1];
  const original = structuredClone(p);
  const trim = (edge, seconds) => planRippleTrim(p, b.id, edge, seconds);
  for (const value of [0, 0.0001, -1, Infinity, NaN, "1"]) {
    assert.throws(() => trim("start", value), { code: "INVALID_ARGUMENT" });
  }
  for (const value of [5, 4.9999999, 5.1]) {
    assert.throws(() => trim("end", value), { code: "INVALID_EDIT" });
  }
  assert.throws(() => trim("left", 1), { code: "INVALID_ARGUMENT" });
  assert.throws(() => planRippleTrim(p, "unknown", "start", 1), { code: "CLIP_NOT_FOUND" });
  assert.deepEqual(p, original);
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
