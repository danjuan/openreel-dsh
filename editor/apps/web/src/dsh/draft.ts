import type { Clip, Project } from "@openreel/core";

// The inspector's original/cleaned switch belongs to this listening session.
// Preserve the actual effects, their export settings and unrelated metadata.
export function withoutAudioPreview(project: Project): Project {
  const transient = (clip: Clip) =>
    clip.audioEffects?.some(effect => effect.metadata?.previewBypass !== undefined);
  if (!project.timeline.tracks.some(row => row.clips.some(transient))) return project;
  const tracks = project.timeline.tracks.map(row => !row.clips.some(transient) ? row : {
    ...row, clips: row.clips.map(clip => !transient(clip) ? clip : {
      ...clip,
      audioEffects: (clip.audioEffects ?? []).map(effect => {
        if (effect.metadata?.previewBypass === undefined) return effect;
        const metadata = { ...effect.metadata };
        delete metadata.previewBypass;
        return { ...effect, metadata: Object.keys(metadata).length ? metadata : undefined };
      }),
    }),
  });
  return { ...project, timeline: { ...project.timeline, tracks } };
}

// Only compare editable data. Storage commits the original project with its media.
export function serializeDraft(project: Project): string {
  return JSON.stringify(withoutAudioPreview(project), (key: string, value: unknown) => {
    if (key === "blob" || key === "fileHandle" || key === "waveformData" || key === "thumbnailUrl") return null;
    if (key === "openReelMediaUrl" || key === "filmstripThumbnails") return undefined;
    if (typeof Blob !== "undefined" && value instanceof Blob) return undefined;
    return value;
  });
}
