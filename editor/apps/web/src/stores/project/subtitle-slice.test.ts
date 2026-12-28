import "../../test/install-local-storage-mock";
import { createClip, createTrack } from "@openreel/core";
import { beforeEach, expect, it, vi } from "vitest";
import { createEmptyProject } from "./project-helpers";
import { useProjectStore } from "../project-store";
import { useEngineStore } from "../engine-store";

const store = useProjectStore.getState;
const time = (second: number) => new Date(second * 1000).toISOString().slice(11, 23).replace(".", ",");
const srt = (n: number) => Array.from({ length: n }, (_, i) =>
  `${i + 1}\n${time(i * 2)} --> ${time(i * 2 + 1)}\n字幕 ${i + 1}\n`,
).join("\n");

beforeEach(() => store().createNewProject());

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
