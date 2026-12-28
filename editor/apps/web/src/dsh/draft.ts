import type { Project } from "@openreel/core";

// Only compare editable data. Storage commits the original project with its media.
export function serializeDraft(project: Project): string {
  return JSON.stringify(project, (key: string, value: unknown) => {
    if (key === "blob" || key === "fileHandle" || key === "waveformData" || key === "thumbnailUrl") return null;
    if (key === "openReelMediaUrl" || key === "filmstripThumbnails") return undefined;
    if (typeof Blob !== "undefined" && value instanceof Blob) return undefined;
    return value;
  });
}
