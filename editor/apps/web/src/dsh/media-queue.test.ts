import { playbackProject } from "../stores/project/media-jobs";
import "../test/install-local-storage-mock";
import { afterEach, expect, it, vi } from "vitest";
import type { MediaItem } from "@openreel/core";
import { createEmptyProject } from "../stores/project/project-helpers";
import { useProjectStore } from "../stores/project-store";
import { generateThumbnailFromBlob } from "../utils/media-recovery";
import { serializeDraft } from "./draft";
import { hydrateMediaThumbnails, restoreDraftMedia } from "./media-queue";

vi.mock("../utils/media-recovery", () => ({ generateThumbnailFromBlob: vi.fn() }));

const store = useProjectStore.getState;
function media(index: number): MediaItem {
  return {
    id: String(index), type: "video", name: "v" + index, fileHandle: null,
    blob: new Blob(["video"]), thumbnailUrl: null, waveformData: null,
    metadata: {
      duration: 5, width: 256, height: 256, frameRate: 30, codec: "h264",
      sampleRate: 48000, channels: 2, fileSize: 5,
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  useProjectStore.setState({ project: createEmptyProject("Reset") });
});

it("restores the first rows only, reuses cached images, tolerates decode failure and leaves the draft clean", async () => {
  const source = Array.from({ length: 14 }, (_, i) => media(i));
  source[0] = { ...source[0], thumbnailUrl: "data:image/jpeg;base64,cA==" };
  source[1] = { ...source[1], thumbnailUrl: "blob:stale" };
  const decode = vi.mocked(generateThumbnailFromBlob).mockResolvedValue("blob:ready");
  const items = await restoreDraftMedia(source);
  expect(decode).toHaveBeenCalledTimes(5);
  expect(items[0].thumbnailUrl).toBe(source[0].thumbnailUrl);
  expect(items[1].thumbnailUrl).toBe("blob:ready");
  expect(items[6].thumbnailUrl).toBeNull();
  const project = { ...createEmptyProject("Restore"), mediaLibrary: { items } };
  useProjectStore.setState({ project });
  const original = serializeDraft(project);
  decode.mockRejectedValueOnce(new Error("decode failed"));
  await hydrateMediaThumbnails(() => true);
  expect(decode).toHaveBeenCalledTimes(13);
  expect(store().getMediaItem("6")?.thumbnailUrl).toBeNull();
  expect(store().getMediaItem("7")?.thumbnailUrl).toBe("blob:ready");
  expect(serializeDraft(store().project)).toBe(original);
});

it("publishes thumbnail batches to the library without resetting the playback clock", async () => {
  const items = Array.from({ length: 24 }, (_, i) => media(i));
  const project = { ...createEmptyProject("Playing"), mediaLibrary: { items } };
  useProjectStore.setState({ project });
  const restart = vi.fn();
  const unsubscribe = useProjectStore.subscribe(state => playbackProject(state.project), restart);
  try {
    vi.mocked(generateThumbnailFromBlob).mockResolvedValue("blob:ready");
    await hydrateMediaThumbnails(() => true);
    expect(store().getMediaItem("23")?.thumbnailUrl).toBe("blob:ready");
    expect(restart).not.toHaveBeenCalled();
    const edited = { ...store().project, name: "Cut" };
    useProjectStore.setState({ project: edited });
    expect(restart).toHaveBeenCalledWith(edited, project);
  } finally {
    unsubscribe();
  }
});

it.each(["replaced", "disposed", "switched"])("ignores late previews if the source was %s", async state => {
  const items = [media(0)];
  const project = { ...createEmptyProject(), mediaLibrary: { items } };
  useProjectStore.setState({ project });
  let current = true;
  const revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL { static revokeObjectURL = revoke; });
  vi.mocked(generateThumbnailFromBlob).mockResolvedValue("blob:late");
  const pending = hydrateMediaThumbnails(() => current);
  if (state === "disposed") current = false;
  if (state === "switched") useProjectStore.setState({ project: { ...project, id: "different" } });
  if (state === "replaced") useProjectStore.setState({
    project: { ...project, mediaLibrary: { items: [{ ...media(0), sourceRevision: "new" }] } },
  });
  await pending;
  expect(store().getMediaItem("0")?.thumbnailUrl).toBeNull();
  expect(revoke).toHaveBeenCalledWith("blob:late");
});
