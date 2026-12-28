import type { MediaItem, Project } from "@openreel/core";

// A thumbnail refresh must update the library without restarting playback or
// invalidating the saved timeline. Real project edits always get a new identity.
const previewOrigins = new WeakMap<Project, Project>();

export function playbackProject(project: Project): Project {
  return previewOrigins.get(project) ?? project;
}

export function withMediaPreviews(project: Project, items: MediaItem[]): Project {
  const next = { ...project, mediaLibrary: { ...project.mediaLibrary, items } };
  previewOrigins.set(next, playbackProject(project));
  return next;
}

// Browsers allocate decoder and canvas resources for each active file. Keep
// at most three in flight and return successful work in input order.
export async function runMediaJobs<T, R>(
  tasks: readonly T[], run: (task: T) => Promise<R>, current: () => boolean,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  async function worker() {
    while (next < tasks.length && current()) {
      const index = next++;
      results[index] = await run(tasks[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(tasks.length, 3) }, worker));
  return results;
}
