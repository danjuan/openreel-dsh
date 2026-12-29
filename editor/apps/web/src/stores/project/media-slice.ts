import { v4 as uuidv4 } from "uuid";
import type { StoreApi } from "zustand";
import { checkMediaSource, mediaReferences, type Action, type ActionError, type ActionResult, type MediaItem } from "@openreel/core";
import { usesChinesePiEditorCopy as zh } from "../../pi/editor-copy-runtime";
import type { ProjectState } from "../project-store";
import { getMediaBridge, initializeMediaBridge } from "../../bridges/media-bridge";
import { runMediaJobs, withMediaPreviews } from "./media-jobs";

type Get = StoreApi<ProjectState>["getState"];
type Set = StoreApi<ProjectState>["setState"];

export type MediaSlice = Pick<
  ProjectState,
  | "importMedia"
  | "deleteMedia"
  | "replaceMediaAsset"
  | "renameMedia"
  | "getMediaItem"
>;

let initializing: ReturnType<typeof initializeMediaBridge> | undefined;

// Decoding does not write to the store. Callers can validate the active
// session once all the files in a batch have finished, then publish once.
export async function prepareMedia(
  file: File, original?: MediaItem, sourceFolder?: string,
): Promise<{ success: true; item: MediaItem } | { success: false; error: ActionError }> {
  try {
    const mediaBridge = getMediaBridge();
    if (!mediaBridge.isInitialized()) {
      initializing ??= initializeMediaBridge().finally(() => { initializing = undefined; });
      await initializing;
    }

    const isLargeFile = file.size > 50 * 1024 * 1024;
    const importResult = await mediaBridge.importFile(file, true, isLargeFile);

    if (!importResult.success || !importResult.media) {
      return {
        success: false,
        error: {
          code: "DECODE_ERROR" as const,
          message: importResult.error || "Failed to import media",
        },
      };
    }

    const processedMedia = importResult.media;
    if (file.type.startsWith("video/") && !processedMedia.metadata.hasVideo) {
      return {
        success: false,
        error: { code: "UNSUPPORTED_FORMAT", message: "Choose an MP4 that contains video" },
      };
    }

    let thumbnailUrl: string | null = null;
    const filmstripThumbnails: { timestamp: number; url: string }[] = [];

    if (processedMedia.thumbnails && processedMedia.thumbnails.length > 0) {
      for (const thumb of processedMedia.thumbnails) {
        let thumbUrl: string | null = null;

        if (thumb.dataUrl) {
          thumbUrl = thumb.dataUrl;
        } else if (thumb.canvas) {
          try {
            if (thumb.canvas instanceof OffscreenCanvas) {
              const blob = await thumb.canvas.convertToBlob({
                type: "image/jpeg",
                quality: 0.7,
              });
              thumbUrl = URL.createObjectURL(blob);
            } else if (thumb.canvas instanceof HTMLCanvasElement) {
              thumbUrl = thumb.canvas.toDataURL("image/jpeg", 0.7);
            }
          } catch (e) {
            console.warn("Failed to convert thumbnail canvas to URL:", e);
          }
        }

        if (thumbUrl) {
          filmstripThumbnails.push({ timestamp: thumb.timestamp, url: thumbUrl });
        }
      }

      if (filmstripThumbnails.length > 0) {
        thumbnailUrl = filmstripThumbnails[0].url;
      }
    }

    let mediaType: "video" | "audio" | "image";
    if (file.type.startsWith("image/")) {
      mediaType = "image";
    } else if (processedMedia.metadata.hasVideo) {
      mediaType = "video";
    } else if (processedMedia.metadata.hasAudio) {
      mediaType = "audio";
    } else {
      mediaType = "image";
    }

    if (mediaType === "video" && !thumbnailUrl) {
      try {
        const thumbs = await mediaBridge.generateThumbnailsForMedia(
          processedMedia.blob ?? file,
          mediaType,
        );
        if (thumbs.length > 0) {
          thumbnailUrl = thumbs[0].dataUrl;
          filmstripThumbnails.push(
            ...thumbs.map((thumb) => ({
              timestamp: thumb.timestamp,
              url: thumb.dataUrl,
            })),
          );
        }
      } catch {
        // Background retry below is best-effort.
      }
    }

    const newMediaItem: MediaItem = {
      id: original?.id ?? uuidv4(),
      ...(original && { sourceRevision: uuidv4(), isPlaceholder: false }),
      name: file.name,
      type: mediaType,
      fileHandle: null,
      blob: file,
      metadata: {
        duration: processedMedia.metadata.duration || 0,
        width: processedMedia.metadata.width || 0,
        height: processedMedia.metadata.height || 0,
        frameRate: processedMedia.metadata.frameRate || 0,
        codec: processedMedia.metadata.codec || "",
        sampleRate: processedMedia.metadata.sampleRate || 0,
        channels: processedMedia.metadata.channels || 0,
        audioTrackCount: processedMedia.metadata.audioTrackCount,
        fileSize: file.size,
        hasVideo: processedMedia.metadata.hasVideo,
        hasAudio: processedMedia.metadata.hasAudio,
      },
      thumbnailUrl,
      waveformData: processedMedia.waveformData?.peaks || null,
      filmstripThumbnails:
        filmstripThumbnails.length > 0 ? filmstripThumbnails : undefined,
      sourceFile: {
        name: file.name,
        size: file.size,
        lastModified: file.lastModified,
        folder: sourceFolder,
      },
    };

    return { success: true, item: newMediaItem };
  } catch (error) {
    return { success: false, error: {
      code: "DECODE_ERROR", message: error instanceof Error ? error.message : "Unknown import error",
    } };
  }
}

function retryVideoThumbnails(set: Set, get: Get, items: MediaItem[], current = () => true) {
  const missing = items.filter(item => item.type === "video" && !item.thumbnailUrl && item.blob);
  if (!missing.length) return;
  const { actionExecutor } = get();
  const active = () => current() && get().actionExecutor === actionExecutor;
  setTimeout(() => {
    void runMediaJobs(missing, async ({ id, blob }) => {
      try {
        const thumbs = await getMediaBridge().generateThumbnailsForMedia(blob!, "video");
        if (!thumbs.length || !active()) return;
        const { project } = get();
        const items = [...project.mediaLibrary.items];
        const index = items.findIndex(media => media.id === id && media.blob === blob);
        if (index === -1 || items[index].thumbnailUrl) return;
        items[index] = {
          ...items[index],
          thumbnailUrl: thumbs[0].dataUrl,
          filmstripThumbnails: thumbs.map(({ timestamp, dataUrl }) => ({ timestamp, url: dataUrl })),
        };
        set({ project: withMediaPreviews(project, items) });
      } catch {
        // A missing preview does not prevent editing the media.
      }
    }, active);
  }, 100);
}

export function recordMediaImport(actionHistory: ProjectState["actionHistory"], items: MediaItem[], start: number, modifiedAt: number) {
  // Replay the decoded library items with stable ids. Subsequent placement
  // history refers to these exact ids, and undo may remove only unused media.
  if (items.length > 1) actionHistory.beginGroup("Import media");
  try {
    items.forEach((mediaItem, offset) => {
      actionHistory.push(
        { type: "media/restore", id: uuidv4(), timestamp: modifiedAt,
          params: { mediaItem, index: start + offset } },
        { type: "media/delete", id: uuidv4(), timestamp: modifiedAt, params: { mediaId: mediaItem.id } },
      );
    });
  } finally {
    if (items.length > 1) actionHistory.endGroup();
  }
}

export function appendMedia(set: Set, get: Get, items: MediaItem[], current?: () => boolean, modifiedAt = Date.now()) {
  if (!items.length) return;
  const { project, actionHistory } = get();
  recordMediaImport(actionHistory, items, project.mediaLibrary.items.length, modifiedAt);
  set({ project: {
    ...project,
    mediaLibrary: { ...project.mediaLibrary, items: [...project.mediaLibrary.items, ...items] },
    modifiedAt,
  }, clipRedoStack: [], templateRedoStack: [], redoJournal: [] });
  retryVideoThumbnails(set, get, items, current);
}

export function createMediaSlice(set: Set, get: Get): MediaSlice {
  async function loadMedia(file: File, mediaId?: string, sourceFolder?: string, currentDraft?: () => boolean): Promise<ActionResult> {
    const { project: initial, actionExecutor } = get();
    const original = mediaId === undefined ? undefined : get().getMediaItem(mediaId);
    if (mediaId !== undefined && !original) {
      return {
        success: false,
        error: { code: "MEDIA_NOT_FOUND", message: "The original media is no longer available" },
      };
    }
    const decoded = await prepareMedia(file, original, sourceFolder);
    if (!decoded.success) return decoded;
    const newMediaItem = decoded.item;
    try {
      // A thumbnail update also replaces the project object. Merge with the latest
      // state, but never complete an old import after switching or reloading a draft.
      const { project, actionExecutor: currentExecutor } = get();
      if (project.id !== initial.id || currentExecutor !== actionExecutor || (currentDraft && !currentDraft())) {
        throw new Error("Project changed during import. Try again.");
      }
      if (original) {
        const current = get().getMediaItem(original.id);
        if (!current || current.sourceRevision !== original.sourceRevision || current.blob !== original.blob) {
          throw new Error("The original media changed. Try again.");
        }
        if (original.type !== newMediaItem.type) {
          return { success: false, error: {
            code: "INCOMPATIBLE_TYPE",
            message: zh() ? "请选择与原素材类型相同的文件。" : "Choose the same type of media.",
          } };
        }
        const refs = mediaReferences(project).filter(ref => ref.mediaId === original.id);
        const error = checkMediaSource(newMediaItem, refs);
        if (error) {
          const message = error.code === "OUT_OF_BOUNDS"
            ? `已有 ${refs.length} 处引用，替换素材至少需要 ${Number(error.details?.end).toFixed(3)} 秒。`
            : "替换素材缺少片段使用的音轨。";
          return { success: false, error: zh() ? { ...error, message } : error };
        }
        const next = { ...project, mediaLibrary: { ...project.mediaLibrary }, timeline: { ...project.timeline } };
        const result = await actionExecutor.execute({
          type: "media/replace", id: uuidv4(), timestamp: Date.now(),
          params: { mediaId: original.id, mediaItem: newMediaItem },
        }, next);
        if (!result.success) return result;
        set({ project: next });
      } else {
        appendMedia(set, get, [newMediaItem]);
      }
      if (original) retryVideoThumbnails(set, get, [newMediaItem]);
      return { success: true, actionId: newMediaItem.id };
    } catch (error) {
      return {
        success: false,
        error: {
          code: "DECODE_ERROR" as const,
          message:
            error instanceof Error ? error.message : "Unknown import error",
        },
      };
    }
  }

  return {
    importMedia: file => loadMedia(file),
    replaceMediaAsset: (id, file, folder, current) => loadMedia(file, id, folder, current),

    deleteMedia: async (mediaId: string, confirmedClipIds?: readonly string[]) => {
      const { project, actionExecutor } = get();
      const next = { ...project, mediaLibrary: { ...project.mediaLibrary }, timeline: { ...project.timeline } };
      const result = await actionExecutor.execute({
        type: "media/delete", id: uuidv4(), timestamp: Date.now(),
        params: { mediaId, confirmedClipIds },
      }, next);
      if (result.success) set({ project: next });
      return result;
    },

    renameMedia: async (mediaId: string, name: string) => {
      const { project, actionExecutor } = get();
      const action: Action = {
        type: "media/rename",
        id: uuidv4(),
        timestamp: Date.now(),
        params: { mediaId, name },
      };
      const result = await actionExecutor.execute(action, project);
      if (result.success) {
        set({ project: { ...project } });
      }
      return result;
    },

    getMediaItem: (mediaId: string) =>
      get().project.mediaLibrary.items.find((item) => item.id === mediaId),
  };
}
