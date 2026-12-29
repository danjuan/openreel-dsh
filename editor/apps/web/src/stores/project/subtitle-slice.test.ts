import "../../test/install-local-storage-mock";
import { createClip, createTrack } from "@openreel/core";
import { beforeEach, expect, it, vi } from "vitest";
import { createEmptyProject } from "./project-helpers";
import { cloudCaptionImpact } from "./subtitle-slice";
import { useProjectStore } from "../project-store";
import { useEngineStore } from "../engine-store";

const store = useProjectStore.getState;
const time = (second: number) => new Date(second * 1000).toISOString().slice(11, 23).replace(".", ",");
const srt = (n: number) => Array.from({ length: n }, (_, i) =>
  `${i + 1}\n${time(i * 2)} --> ${time(i * 2 + 1)}\n字幕 ${i + 1}\n`,
).join("\n");

beforeEach(() => store().createNewProject());

function dialogue() {
  const project = createEmptyProject("Dialogue");
  const track = createTrack("audio");
  const source = { ...createClip("speech", track.id, 6, 3), inPoint: 15, outPoint: 21, speed: 2 };
  const other = createClip("other", track.id, 9, 5);
  track.clips.push(source, other);
  project.timeline.tracks.push(track);
  store().loadProject(project);
  return { source, other };
}

const speech = [{ text: "Hello there", startTime: 0.5, endTime: 2.5 }];

it("maps clip-relative SRT through trim and speed, clamps the tail and skips cues beyond the clip", async () => {
  const { source } = dialogue();
  const file = "1\n00:00:01,000 --> 00:00:04,000\nFirst\n\n2\n00:00:05,000 --> 00:00:08,000\nLast\n\n" +
    "3\n00:00:08,000 --> 00:00:09,000\nSkipped\n";
  const result = await store().importSRT(file, { sourceClipId: source.id, timeBase: "clip" });
  expect(result.success).toBe(true);
  expect(result.errors).toHaveLength(1);
  expect(store().getAllTextClips()).toMatchObject([
    { startTime: 6.5, duration: 1.5, text: "First" }, { startTime: 8.5, duration: 0.5, text: "Last" },
  ]);
  await store().undo();
  expect(store().getAllTextClips()).toHaveLength(0);
  await store().importSRT(file, { sourceClipId: source.id });
  expect(store().getAllTextClips().map(item => item.startTime)).toEqual([1, 5, 8]);
});

it("resolves a reversed clip using the original source timecodes", async () => {
  const project = createEmptyProject("Reverse");
  const track = createTrack("video");
  const clip = { ...createClip("source", track.id, 4, 5), reversed: true };
  track.clips.push(clip);
  project.timeline.tracks.push(track);
  store().loadProject(project);
  const result = await store().importSRT(srt(2), { sourceClipId: clip.id, timeBase: "clip" });
  expect(result.success).toBe(true);
  expect(store().getAllTextClips()).toMatchObject([
    { startTime: 6, duration: 1, text: "字幕 2" }, { startTime: 8, duration: 1, text: "字幕 1" },
  ]);
});

it("does not apply a stale or fully out-of-range clip import", async () => {
  const { source } = dialogue();
  const options = { sourceClipId: source.id, timeBase: "clip" } as const;
  const file = "1\n00:00:07,000 --> 00:00:08,000\nMiss\n";
  expect((await store().importSRT(file, options)).success).toBe(false);
  expect((await store().importSRT(srt(1), options, () => false)).success).toBe(false);
  expect(store().getAllTextClips()).toHaveLength(0);
  expect(store().canUndo()).toBe(false);
});

it("places previewed cloud captions relative to the selected clip and undoes the entire group", async () => {
  const { source } = dialogue();
  const rows = store().project.timeline.tracks;
  const plan = store().prepareCloudCaptions(source.id, [
    ...speech, { text: "Fin", startTime: 2.95, endTime: 3 },
  ])!;
  expect(plan.project.textClips).toHaveLength(2);
  expect(store().getAllTextClips()).toEqual([]);
  expect(store().project.timeline.tracks).toEqual(rows);
  expect(store().canUndo()).toBe(false);
  plan.apply();
  expect(store().getFullProject()).toEqual(plan.project);
  const [captions, audio] = store().project.timeline.tracks;
  expect(captions.role).toBe("captions");
  expect(captions.groupId).toBeTruthy();
  expect(captions.groupId).toBe(audio.groupId);
  const created = store().getAllTextClips();
  expect(created).toMatchObject([
    {
      trackId: captions.id, text: "Hello there", startTime: 6.5, duration: 2,
      metadata: { captionSource: "openreel-transcription", captionSourceClipId: source.id },
      transform: { position: { x: 0.5, y: 0.86 } },
    },
    { text: "Fin", startTime: 8.95 },
  ]);
  expect(created[1].duration).toBeCloseTo(0.05);
  expect(await store().exportSRT()).toContain("00:00:08,950 --> 00:00:09,000");
  await store().undo();
  expect(store().getAllTextClips()).toEqual([]);
  expect(store().project.timeline.tracks).toEqual(rows);
  expect(store().canUndo()).toBe(false);
  await store().redo();
  expect(store().getAllTextClips()).toEqual(created);
});

it("saves a merged long-clip transcript as one edit using the source duration for its batch limit", async () => {
  const project = createEmptyProject("Long dialogue");
  const track = createTrack("audio");
  const source = { ...createClip("speech", track.id, 10, 275), inPoint: 15, outPoint: 565, speed: 2 };
  track.clips.push(source);
  project.timeline.tracks.push(track);
  store().loadProject(project);
  const cues = Array.from({ length: 550 }, (_, i) => ({
    text: `字幕 ${i + 1}`, startTime: i / 2, endTime: (i + 1) / 2,
  }));
  expect(store().prepareCloudCaptions(source.id, [...cues, ...cues])).toBeUndefined();
  expect(store().prepareCloudCaptions(source.id, [...cues, { ...cues[0], endTime: 276 }])).toBeUndefined();
  const plan = store().prepareCloudCaptions(source.id, cues)!;
  expect(store().getAllTextClips()).toHaveLength(0);
  expect(plan.project.textClips).toHaveLength(550);
  plan.apply();
  expect(store().getAllTextClips().at(-1)).toMatchObject({ startTime: 284.5, duration: 0.5, text: "字幕 550" });
  expect((await store().undo()).success).toBe(true);
  expect(store().getAllTextClips()).toHaveLength(0);
  expect(store().canUndo()).toBe(false);
  expect((await store().redo()).success).toBe(true);
  expect(store().getAllTextClips()).toHaveLength(550);
});

it("replaces only the same clip's generated captions and restores exact interleaved text on undo", async () => {
  const { source, other } = dialogue();
  await store().importSRT("1\n00:00:06,100 --> 00:00:07,000\nImported", { sourceClipId: source.id });
  store().prepareCloudCaptions(source.id, speech)!.apply();
  store().prepareCloudCaptions(other.id, speech)!.apply();
  const [imported, original, unrelated] = store().getAllTextClips();
  const manual = useEngineStore.getState().getTitleEngine()!.createTextClip({
    trackId: original.trackId, text: "Manual", startTime: 7, duration: 1,
  });
  const before = store().getAllTextClips();
  expect(cloudCaptionImpact(store().getFullProject(), source)).toMatchObject({
    replaceIds: [original.id], keptOverlapCount: 2, locked: false,
  });
  const updates = vi.fn();
  const off = useProjectStore.subscribe(state => state.project, updates);
  const plan = store().prepareCloudCaptions(source.id, [{ text: "New", startTime: 0, endTime: 1 }])!;
  expect(store().getAllTextClips()).toEqual(before);
  expect(updates).not.toHaveBeenCalled();
  plan.apply();
  off();
  expect(updates).toHaveBeenCalledTimes(1);
  const after = store().getAllTextClips();
  expect(after).toEqual([imported, unrelated, manual, expect.objectContaining({ text: "New", startTime: 6 })]);
  await store().undo();
  expect(store().getAllTextClips()).toEqual(before);
  await store().redo();
  expect(store().getAllTextClips()).toEqual(after);
});

it("keeps unrelated source groups and whole-project rows independent", async () => {
  const project = createEmptyProject("Two voices");
  const [first, second] = ["a", "b"].map(name => {
    const row = createTrack("audio");
    const clip = createClip(name, row.id);
    row.clips.push(clip);
    project.timeline.tracks.push(row);
    return clip;
  });
  store().loadProject(project);
  await store().importSRT(srt(1));
  store().prepareCloudCaptions(first.id, speech)!.apply();
  store().prepareCloudCaptions(second.id, speech)!.apply();
  const [global, a, b] = store().getAllTextClips();
  const group = (id: string) => store().project.timeline.tracks.find(row => row.id === id)?.groupId;
  expect(group(global.trackId)).toBeUndefined();
  expect(group(a.trackId)).toBe(group(first.trackId));
  expect(group(b.trackId)).toBe(group(second.trackId));
  expect(group(a.trackId)).not.toBe(group(b.trackId));
});

it("does not partially replace captions on invalid input, changed source or locked tracks", async () => {
  const { source } = dialogue();
  store().prepareCloudCaptions(source.id, speech)!.apply();
  const before = store().getAllTextClips();
  const previousEdit = store().actionHistory.peekUndo();
  expect(store().prepareCloudCaptions("missing", speech)).toBeUndefined();
  for (const invalid of [
    [], Array(501).fill(speech[0]),
    ...[{ text: " " }, { startTime: -1 }, { endTime: 3.1 }, { endTime: 0.5 }, { endTime: NaN }]
      .map(patch => [...speech, { ...speech[0], ...patch }]),
  ]) expect(store().prepareCloudCaptions(source.id, invalid)).toBeUndefined();
  expect(store().actionHistory.peekUndo()).toEqual(previousEdit);
  for (const trackId of [before[0].trackId, source.trackId]) {
    expect((await store().lockTrack(trackId, true)).success).toBe(true);
    expect(cloudCaptionImpact(store().getFullProject(), source).locked).toBe(true);
    expect(store().prepareCloudCaptions(source.id, speech)).toBeUndefined();
    expect(store().getAllTextClips()).toEqual(before);
    await store().lockTrack(trackId, false);
  }
});

it("publishes a 400-cue import once and undoes/redoes track creation, grouping and text together", async () => {
  const project = createEmptyProject("Episode");
  const main = createTrack("video", "Main");
  const source = createClip("source", main.id);
  main.clips.push(source);
  project.timeline.tracks.push(main);
  store().loadProject(project);
  const updates = vi.fn();
  const stop = useProjectStore.subscribe(state => state.project, updates);
  const changes = vi.fn();
  const off = store().actionHistory.subscribe(changes);
  const result = await store().importSRT(srt(400), { sourceClipId: source.id });
  stop();
  off();
  expect(result).toEqual({ success: true, errors: [] });
  expect(updates).toHaveBeenCalledTimes(1);
  expect(changes).toHaveBeenCalledTimes(1);
  const imported = store().getAllTextClips();
  expect(imported).toHaveLength(400);
  const [captions, video] = store().project.timeline.tracks;
  expect(captions.groupId).toBeTruthy();
  expect(video.groupId).toBe(captions.groupId);
  expect(store().project.timeline.duration).toBe(799);
  expect(imported.map(cue => [cue.startTime, cue.duration, cue.text])).toEqual(
    Array.from({ length: 400 }, (_, i) => [i * 2, 1, `字幕 ${i + 1}`]),
  );
  expect(imported[399]).toMatchObject({
    trackId: captions.id, text: "字幕 400", startTime: 798, duration: 1,
    metadata: { captionSourceClipId: source.id, captionSource: "srt" },
  });
  expect(store().getFullProject().textClips).toEqual(imported);
  expect((await store().undo()).success).toBe(true);
  expect(store().canUndo()).toBe(false);
  expect(store().getAllTextClips()).toHaveLength(0);
  expect(store().project.timeline.tracks).toEqual([main]);
  expect(store().project.timeline.duration).toBe(5);
  expect((await store().redo()).success).toBe(true);
  expect(store().getAllTextClips()).toEqual(imported);
  expect(store().project.timeline.tracks).toEqual([captions, video]);
  expect(await store().exportSRT()).toContain("字幕 400");
});

it("restores pre-existing groups, unrelated text and a manually positioned caption row", async () => {
  const project = createEmptyProject("Grouped");
  const main = { ...createTrack("video"), groupId: "left" };
  const source = createClip("source", main.id);
  main.clips.push(source);
  const captions = { ...createTrack("video", "Captions"), role: "captions" as const, groupId: "right" };
  const other = { ...createTrack("video"), groupId: "right" };
  const rows = [main, captions, other];
  project.timeline.tracks.push(...rows);
  store().loadProject(project);
  const previous = store().createTextClip(other.id, 0, "Title", 3);
  const result = await store().importSRT("WEBVTT\n\n00:00:02.000 --> 00:00:04.000\nOne two three\n", {
    sourceClipId: source.id, maxWordsPerLine: 2,
  });
  expect(result.success).toBe(true);
  expect(store().project.timeline.tracks.map(t => t.groupId)).toEqual(["left", "left", "left"]);
  const clips = store().getAllTextClips();
  expect(clips).toHaveLength(3);
  expect(clips[1]).toMatchObject({
    trackId: captions.id, text: "One two",
    metadata: { captionSource: "vtt", captionMaxWordsPerLine: 2, captionSourceClipId: source.id },
  });
  await store().undo();
  expect(store().project.timeline.tracks).toEqual(rows);
  expect(store().getAllTextClips()).toEqual([previous]);
  await store().redo();
  expect(store().getAllTextClips()).toEqual(clips);
});

it("imports into the same row twice and removes only the new captions on undo", async () => {
  await store().importSRT(srt(1));
  const originals = store().getAllTextClips();
  await store().importSRT(srt(3));
  expect(store().getAllTextClips()).toHaveLength(4);
  await store().undo();
  expect(store().getAllTextClips()).toEqual(originals);
  await store().redo();
  expect(store().getAllTextClips()).toHaveLength(4);
});

it("exposes complete text snapshots to subscribers on import, undo and redo", async () => {
  const snapshots: number[] = [];
  const off = useProjectStore.subscribe(state => state.project, () => {
    snapshots.push(store().getFullProject().textClips?.length ?? 0);
  });
  try {
    await store().importSRT(srt(2));
    await store().undo();
    await store().redo();
  } finally {
    off();
  }
  expect(snapshots).toEqual([2, 0, 2]);
});

it("preserves single-caption style and existing engine-only text even when a cue ID repeats", async () => {
  const project = createEmptyProject("Styled");
  const track = createTrack("video");
  project.timeline.tracks.push(track);
  store().loadProject(project);
  const previous = useEngineStore.getState().getTitleEngine()!.createTextClip({
    id: "1", trackId: track.id, text: "Live edit", startTime: 0,
  });
  const style = { fontFamily: "Inter", fontSize: 42, color: "#ffeebb", backgroundColor: "#111111" };
  await store().addSubtitle({
    id: "1", startTime: 3, endTime: 5, text: "Line one", style: { ...style, position: "bottom" },
  }, { captionSource: "srt" });
  const [title, cue] = store().getAllTextClips();
  expect(title).toEqual(previous);
  expect(cue.id).not.toBe(previous.id);
  expect(cue).toMatchObject({ text: "Line one", duration: 2, style, metadata: { captionSource: "srt" } });
  await store().undo();
  expect(store().getAllTextClips()).toEqual([previous]);
});

it("does not change a locked row or insert stale captions into another project", async () => {
  const project = createEmptyProject("Locked");
  project.timeline.tracks.push({ ...createTrack("video"), role: "captions", locked: true });
  store().loadProject(project);
  expect((await store().importSRT(srt(2))).success).toBe(false);
  expect(store().canUndo()).toBe(false);
  const pending = store().importSRT(srt(2));
  store().createNewProject();
  expect((await pending).success).toBe(false);
  expect(store().getAllTextClips()).toEqual([]);
  expect(store().canUndo()).toBe(false);
});

it.each([true, false])("keeps project captions independent of a clip binding (bound first: %s)", async boundFirst => {
  const project = createEmptyProject("Mixed");
  const main = createTrack("video");
  const source = createClip("source", main.id);
  main.clips.push(source);
  project.timeline.tracks.push(main);
  store().loadProject(project);
  for (const bound of [boundFirst, !boundFirst]) {
    await store().importSRT(srt(1), bound ? { sourceClipId: source.id } : undefined);
  }
  const rows = store().project.timeline.tracks;
  const captions = store().getAllTextClips();
  const bound = captions.find(cue => cue.metadata?.captionSourceClipId === source.id)!;
  const global = captions.find(cue => !cue.metadata?.captionSourceClipId)!;
  expect(global.trackId).not.toBe(bound.trackId);
  expect(rows.find(row => row.id === global.trackId)?.groupId).toBeUndefined();
  const mainGroup = rows.find(row => row.id === main.id)?.groupId;
  expect(mainGroup).toBeTruthy();
  expect(rows.find(row => row.id === bound.trackId)?.groupId).toBe(mainGroup);
});

it("styles unlocked captions together in one change without affecting titles or timing", async () => {
  const project = createEmptyProject("Styles");
  const main = createTrack("video");
  project.timeline.tracks.push(main);
  store().loadProject(project);
  const title = store().createTextClip(main.id, 0, "Title", 3);
  await store().importSRT(srt(32));
  const previous = store().getAllTextClips();
  const updates = vi.fn();
  const off = useProjectStore.subscribe(state => state.project, updates);
  expect(await store().applySubtitleStylePreset("bold")).toBe(true);
  off();
  expect(updates).toHaveBeenCalledTimes(1);
  const styled = store().getAllTextClips();
  expect(styled[0]).toEqual(title);
  expect(styled.slice(1).every(cue => cue.style.fontFamily === "Impact")).toBe(true);
  expect(styled.map(({style: _style, ...cue}) => cue)).toEqual(previous.map(({style: _style, ...cue}) => cue));
  await store().undo();
  expect(store().getAllTextClips()).toEqual(previous);
  await store().redo();
  expect(store().getAllTextClips()).toEqual(styled);
});

it("leaves locked caption rows and redundant style changes out of history", async () => {
  const project = createEmptyProject("Styles");
  const locked = { ...createTrack("video"), role: "captions" as const, locked: true };
  const unlocked = { ...createTrack("video"), role: "captions" as const };
  project.timeline.tracks.push(locked, unlocked);
  store().loadProject(project);
  const engine = useEngineStore.getState().getTitleEngine()!;
  const fixed = engine.createTextClip({ trackId: locked.id, startTime: 0, text: "Fixed" });
  const editable = engine.createTextClip({ trackId: unlocked.id, startTime: 2, text: "Editable" });
  expect(await store().applySubtitleStylePreset("modern")).toBe(true);
  expect(await store().applySubtitleStylePreset("modern")).toBe(true);
  expect(store().getTextClip(fixed.id)).toEqual(fixed);
  expect(store().getTextClip(editable.id)?.style.fontFamily).toBe("Helvetica Neue");
  await store().undo();
  expect(store().getAllTextClips()).toEqual([fixed, editable]);
  expect(store().canUndo()).toBe(false);
});

it.each([[640, 360], [360, 640]])("fits cloud dialogue within the %d by %d frame", (width, height) => {
  const { source } = dialogue();
  const project = store().getFullProject();
  store().loadProject({ ...project, settings: { ...project.settings, width, height } });
  const text = "大家好，今天我们测试自动字幕功能。请确认所有文字都在画面内。";
  const plan = store().prepareCloudCaptions(source.id, [{ ...speech[0], text }])!;
  const [title] = plan.project.textClips!;
  expect(title.text.replaceAll("\n", "")).toEqual(text);
  const lines = title.text.split("\n");
  expect(Math.max(...lines.map(line => line.length)) * title.style.fontSize).toBeLessThanOrEqual(width * 0.88);
  expect(lines.length * title.style.lineHeight * title.style.fontSize).toBeLessThanOrEqual(height * 0.2);
});
