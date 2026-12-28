import type { Project } from "@openreel/core";
import { getTimelineItems, getTimelineItemCapabilities } from "@openreel/core/timeline/timeline-items";

interface Summary {
  audio: boolean;
  visual: boolean;
  gaps: boolean;
  end: number;
}

const empty: Readonly<Summary> = { audio: false, visual: false, gaps: false, end: 0 };
const snapshots = new WeakMap<Project, {
  tracks: Map<string, Summary>;
  hasSolo: boolean;
}>();

/** Shared only by view selectors. Never cache the mutable input of an editing action. */
export function trackOverview(project: Project, trackId: string) {
  let index = snapshots.get(project);
  if (!index) {
    const tracks = new Map<string, Summary>();
    // getTimelineItems already sorts every item type by start time.
    for (const item of getTimelineItems(project)) {
      let summary = tracks.get(item.trackId);
      if (!summary) {
        summary = { ...empty };
        tracks.set(item.trackId, summary);
      }
      const caps = getTimelineItemCapabilities(item);
      summary.audio ||= caps.audio;
      summary.visual ||= caps.visual;
      summary.gaps ||= item.startTime > summary.end + 0.0001;
      summary.end = Math.max(summary.end, item.startTime + item.duration);
    }
    const hasSolo = project.timeline.tracks.some(
      track => track.solo && !track.hidden && tracks.get(track.id)?.audio,
    );
    index = { tracks, hasSolo };
    snapshots.set(project, index);
  }
  return { ...(index.tracks.get(trackId) ?? empty), hasSolo: index.hasSolo };
}
