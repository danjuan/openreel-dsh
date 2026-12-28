import type { MediaItem, Project } from "@openreel/core";
import { expect, it } from "vitest";
import { createEmptyProject } from "../stores/project/project-helpers";
import { serializeDraft } from "./draft";

it("compares editable media data without copying browser resources or derived previews", () => {
  const item: MediaItem = {
    id: "media", name: "clip.mp4", type: "video",
    blob: new File(["video"], "clip.mp4"),
    fileHandle: {} as FileSystemFileHandle,
    metadata: {
      duration: 5, width: 1920, height: 1080, frameRate: 30, codec: "h264",
      sampleRate: 48000, channels: 2, fileSize: 5,
    },
    sourceFile: { name: "clip.mp4", size: 5, lastModified: 123 },
    openReelMediaUrl: "openreel-media://asset/grant",
    thumbnailUrl: "blob:preview",
    waveformData: new Float32Array([0.25, 0.5]),
    filmstripThumbnails: [{ timestamp: 0, url: "blob:filmstrip" }],
  };
  const project = { ...createEmptyProject("Video"), mediaLibrary: { items: [item] } };
  const baseline = serializeDraft(project);
  const plain: Project = JSON.parse(baseline);
  expect(plain.mediaLibrary.items[0]).toMatchObject({
    blob: null, fileHandle: null, waveformData: null, thumbnailUrl: null,
    sourceFile: item.sourceFile,
  });
  expect(plain.mediaLibrary.items[0]).not.toHaveProperty("filmstripThumbnails");
  expect(plain.mediaLibrary.items[0]).not.toHaveProperty("openReelMediaUrl");
  expect(item.blob).toBeInstanceOf(File);
  expect(item.thumbnailUrl).toBe("blob:preview");
  expect(item.waveformData).toBeInstanceOf(Float32Array);
  expect(serializeDraft(plain)).toBe(baseline);
  expect(serializeDraft({ ...plain, name: "Changed" })).not.toBe(baseline);
});
