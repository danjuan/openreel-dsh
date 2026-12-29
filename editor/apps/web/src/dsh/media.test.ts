import "../test/install-local-storage-mock";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getMediaBridge, type MediaBridgeImportResult } from "../bridges/media-bridge";
import { placeLocalFileDrop } from "../components/editor/timeline/place-local-file-drop";
import { registerPiDraftActions } from "../pi/environment";
import { createEmptyProject } from "../stores/project/project-helpers";
import { useProjectStore } from "../stores/project-store";
import { serializeDraft } from "./draft";
import { importFiles, picker } from "./media";

function decoded(file: File): MediaBridgeImportResult {
  const audio = file.type === "audio/wav";
  const video = file.type === "video/mp4" && file.name !== "invalid.mp4";
  return {
    success: true, hasWaveform: false,
    media: {
      id: file.name, name: file.name, type: audio ? "audio" : video ? "video" : "image", blob: file,
      thumbnails: [], waveformData: null,
      metadata: {
        duration: audio || video ? 3 : 0, width: audio ? 0 : 256, height: audio ? 0 : 256,
        frameRate: video ? 30 : 0, codec: audio ? "pcm" : video ? "h264" : "png", sampleRate: audio ? 48000 : 0,
        channels: audio ? 2 : 0, fileSize: file.size, mimeType: file.type, rotation: 0,
        canDecode: true, hasVideo: video, hasAudio: audio,
      },
    },
  };
}

beforeEach(() => {
  useProjectStore.setState({ project: createEmptyProject("Local media") });
  vi.spyOn(getMediaBridge(), "isInitialized").mockReturnValue(true);
  vi.spyOn(getMediaBridge(), "importFile").mockImplementation(async file => decoded(file));
  return registerPiDraftActions({
    dropFiles: files => importFiles(files, () => true),
    replaceMedia: async () => {}, save: async () => {},
    separateAudio: async () => {},
    cloudCaptions: async () => {},
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  useProjectStore.setState({ project: createEmptyProject("Reset") });
});

it.each([
  ["import", true, ".mp4,.mov,.webm,.wav,.mp3,.jpg,.jpeg,.png"],
  ["video", false, ".mp4,.mov,.webm"],
  ["audio", false, ".wav,.mp3"],
  ["image", false, ".jpg,.jpeg,.png"],
] as const)("opens the %s picker with matching filters and ignores cancellation", (kind, multiple, accept) => {
  const inputs: HTMLInputElement[] = [];
  vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (this: HTMLInputElement) {
    inputs.push(this);
  });
  const receive = vi.fn();
  picker(kind, receive);
  const [input] = inputs;
  expect(input.multiple).toBe(multiple);
  expect(input.accept).toBe(accept);
  input.dispatchEvent(new Event("change"));
  expect(receive).not.toHaveBeenCalled();
});

it("retries a missing video thumbnail without making the draft dirty", async () => {
  vi.useFakeTimers();
  vi.spyOn(getMediaBridge(), "generateThumbnailsForMedia")
    .mockResolvedValueOnce([])
    .mockResolvedValue([{ timestamp: 0, dataUrl: "preview" }]);
  const file = new File(["video"], "take.mp4", { type: "video/mp4" });
  const [item] = await importFiles([file], () => true);
  expect(item.thumbnailUrl).toBeNull();
  const before = serializeDraft(useProjectStore.getState().project);
  await vi.advanceTimersByTimeAsync(101);
  expect(useProjectStore.getState().getMediaItem(item.id)?.thumbnailUrl).toBe("preview");
  expect(serializeDraft(useProjectStore.getState().project)).toBe(before);
});

it("keeps the original id when replacing video and ignores stale thumbnails", async () => {
  vi.useFakeTimers();
  const { replaceMediaAsset } = useProjectStore.getState();
  const next = new File(["new"], "next.mp4", { type: "video/mp4" });
  expect(await replaceMediaAsset("missing", next)).toMatchObject({
    success: false, error: { code: "MEDIA_NOT_FOUND" },
  });
  vi.spyOn(getMediaBridge(), "generateThumbnailsForMedia")
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ timestamp: 0, dataUrl: "new-preview" }])
    .mockResolvedValue([{ timestamp: 0, dataUrl: "stale-preview" }]);
  const [item] = await importFiles([new File(["old"], "take.mp4", { type: "video/mp4" })], () => true);
  expect(await replaceMediaAsset(item.id, next)).toMatchObject({ success: true, actionId: item.id });
  await vi.advanceTimersByTimeAsync(101);
  expect(useProjectStore.getState().project.mediaLibrary.items).toMatchObject([
    { id: item.id, name: next.name, blob: next, thumbnailUrl: "new-preview" },
  ]);
});

it("drops audio and still images onto the timeline without a desktop media service", async () => {
  await placeLocalFileDrop([
    new File(["sound"], "take.wav", { type: "audio/wav" }),
    new File(["image"], "poster.png", { type: "image/png" }),
  ], undefined, 2.5);
  const { mediaLibrary, timeline } = useProjectStore.getState().project;
  expect(mediaLibrary.items.map(item => item.type)).toEqual(["audio", "image"]);
  expect(timeline.tracks.flatMap(track => track.clips)).toMatchObject([
    { mediaId: mediaLibrary.items[0].id, startTime: 2.5, duration: 3 },
    { mediaId: mediaLibrary.items[1].id, startTime: 2.5, duration: 5 },
  ]);
});

it("rejects a video without a video stream and ignores in-flight imports after project change", async () => {
  const video = new File(["invalid"], "invalid.mp4", { type: "video/mp4" });
  const rejected = await useProjectStore.getState().importMedia(video);
  expect(rejected).toMatchObject({ success: false, error: { code: "UNSUPPORTED_FORMAT" } });
  const file = new File(["image"], "still.png", { type: "image/png" });
  const pending = placeLocalFileDrop([file], undefined, 0);
  useProjectStore.setState({ project: createEmptyProject("Next project") });
  await pending;
  const { project } = useProjectStore.getState();
  expect(project.name).toBe("Next project");
  expect(project.mediaLibrary.items).toHaveLength(0);
  expect(project.timeline.tracks).toHaveLength(0);
});

async function reusedSource() {
  vi.spyOn(getMediaBridge(), "generateThumbnailsForMedia").mockResolvedValue([
    { timestamp: 0, dataUrl: "preview" },
  ]);
  const file = new File(["original"], "source.mp4", { type: "video/mp4" });
  const [item] = await importFiles([file], () => true);
  const { createTrack, createClip } = await import("@openreel/core");
  const project = createEmptyProject("Two cuts");
  const main = createTrack("video");
  const second = createTrack("video");
  main.clips.push(createClip(item.id, main.id, 0, 2));
  second.clips.push({ ...createClip(item.id, second.id, 1, 5), inPoint: 5, outPoint: 10 });
  project.timeline.tracks.push(main, second);
  project.mediaLibrary.items.push({ ...item, metadata: { ...item.metadata, duration: 12 } });
  useProjectStore.getState().loadProject(project);
  return { file, item, ids: [main.clips[0].id, second.clips[0].id] };
}

it("protects in-use media until all affected clips are explicitly confirmed", async () => {
  const { item, ids, file } = await reusedSource();
  const store = useProjectStore.getState;
  const before = serializeDraft(store().project);
  expect(await store().deleteMedia(item.id)).toMatchObject({ success: false });
  expect(await store().deleteMedia(item.id, [ids[0]])).toMatchObject({ success: false });
  expect(serializeDraft(store().project)).toEqual(before);
  expect(store().canUndo()).toBe(false);
  expect(await store().deleteMedia(item.id, ids)).toMatchObject({ success: true });
  expect(store().getMediaItem(item.id)).toBeUndefined();
  expect(store().project.timeline.tracks.flatMap(track => track.clips)).toHaveLength(0);
  expect((await store().undo()).success).toBe(true);
  expect(store().getMediaItem(item.id)).toMatchObject({ sourceFile: item.sourceFile });
  expect(store().getMediaItem(item.id)?.blob).toBe(file);
  expect(store().project.timeline.tracks.flatMap(track => track.clips.map(c => c.id))).toEqual(ids);
  expect((await store().redo()).success).toBe(true);
  expect(store().project.timeline.tracks.flatMap(track => track.clips)).toHaveLength(0);
  expect(store().getMediaItem(item.id)).toBeUndefined();
});

it("requires replacements to cover the longest source out point, not timeline duration", async () => {
  const { item, file } = await reusedSource();
  const store = useProjectStore.getState;
  const next = new File(["new"], "next.mp4", { type: "video/mp4" });
  const before = serializeDraft(store().project);
  const rejected = await store().replaceMediaAsset(item.id, next);
  expect(rejected).toMatchObject({ success: false, error: { code: "OUT_OF_BOUNDS" } });
  expect(serializeDraft(store().project)).toEqual(before);
  expect(store().canUndo()).toBe(false);
  const long = decoded(next);
  long.media!.metadata.duration = 10;
  vi.mocked(getMediaBridge().importFile).mockResolvedValueOnce(long);
  expect((await store().replaceMediaAsset(item.id, next)).success).toBe(true);
  expect(store().getMediaItem(item.id)?.blob).toBe(next);
  expect((await store().undo()).success).toBe(true);
  expect(store().getMediaItem(item.id)?.blob).toBe(file);
  expect((await store().redo()).success).toBe(true);
  expect(store().getMediaItem(item.id)?.blob).toBe(next);
});

it("keeps later imports when a thumbnail retry updates the same project", async () => {
  vi.useFakeTimers();
  vi.spyOn(getMediaBridge(), "generateThumbnailsForMedia")
    .mockResolvedValueOnce([]).mockResolvedValue([{ timestamp: 0, dataUrl: "preview" }]);
  const a = new File(["one"], "a.mp4", { type: "video/mp4" });
  const b = new File(["two"], "b.mp4", { type: "video/mp4" });
  vi.mocked(getMediaBridge().importFile).mockImplementation(async file => {
    if (file === b) await new Promise(resolve => setTimeout(resolve, 170));
    return decoded(file);
  });
  const pending = importFiles([a, b], () => true);
  await vi.advanceTimersByTimeAsync(300);
  expect((await pending).map(item => item.name)).toEqual(["a.mp4", "b.mp4"]);
  expect(useProjectStore.getState().project.mediaLibrary.items.map(item => item.thumbnailUrl))
    .toEqual(["preview", "preview"]);
});

it("imports with bounded decoding, preserves input order and retains valid neighbors on failure", async () => {
  vi.useFakeTimers();
  let active = 0;
  let peak = 0;
  const files = Array.from({ length: 8 }, (_, i) =>
    new File(["take"], i === 3 ? "invalid.mp4" : i + ".mp4", { type: "video/mp4" }));
  vi.spyOn(getMediaBridge(), "generateThumbnailsForMedia").mockResolvedValue([{ timestamp: 0, dataUrl: "ready" }]);
  vi.mocked(getMediaBridge().importFile).mockImplementation(async file => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, file === files[0] ? 60 : 8));
    active--;
    return decoded(file);
  });
  const pending = importFiles(files, () => true);
  await vi.advanceTimersByTimeAsync(300);
  const valid = files.filter(f => f.name !== "invalid.mp4").map(f => f.name);
  expect((await pending).map(item => item.name)).toEqual(valid);
  expect(useProjectStore.getState().project.mediaLibrary.items.map(item => item.name)).toEqual(valid);
  expect(peak).toBe(3);
});

it("does not publish pending imports to a disposed session or schedule the remaining files", async () => {
  const files = Array.from({ length: 10 }, (_, i) => new File(["img"], i + ".png", { type: "image/png" }));
  let current = true;
  const pending = importFiles(files, () => current);
  current = false;
  expect(await pending).toEqual([]);
  expect(getMediaBridge().importFile).toHaveBeenCalledTimes(3);
  expect(useProjectStore.getState().project.mediaLibrary.items).toHaveLength(0);
});

it("undoes one import batch atomically only when every source is unused", async () => {
  const { createTrack, createClip } = await import("@openreel/core");
  const store = useProjectStore.getState;
  store().loadProject(createEmptyProject("Imported"));
  vi.spyOn(getMediaBridge(), "generateThumbnailsForMedia").mockResolvedValue([{ timestamp: 0, dataUrl: "preview" }]);
  const files = ["one", "two"].map(name => new File([name], name + ".mp4", { type: "video/mp4" }));
  const items = await importFiles(files, () => true);
  const track = createTrack("video");
  track.clips.push(createClip(items[0].id, track.id, 0, 1));
  // A reference from another editor was added outside this history.
  store().project.timeline.tracks.push(track);
  const imported = store().actionHistory.peekUndo();
  expect((await store().undo()).success).toBe(false);
  expect(store().actionHistory.peekUndo()).toBe(imported);
  expect(store().canRedo()).toBe(false);
  expect(store().project.mediaLibrary.items).toEqual(items);
  track.clips.length = 0;
  expect((await store().undo()).success).toBe(true);
  expect(store().project.mediaLibrary.items).toHaveLength(0);
  expect((await store().redo()).success).toBe(true);
  expect(store().project.mediaLibrary.items).toEqual(items);
  expect(store().getMediaItem(items[0].id)?.blob).toBe(files[0]);
});
