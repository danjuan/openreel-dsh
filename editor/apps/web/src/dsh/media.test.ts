import "../test/install-local-storage-mock";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getMediaBridge, type MediaBridgeImportResult } from "../bridges/media-bridge";
import { placeLocalFileDrop } from "../components/editor/timeline/place-local-file-drop";
import { registerPiDraftActions } from "../pi/environment";
import { createEmptyProject } from "../stores/project/project-helpers";
import { useProjectStore } from "../stores/project-store";
import { serializeDraft } from "./draft";
import { importFiles } from "./media";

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
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  useProjectStore.setState({ project: createEmptyProject("Reset") });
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
