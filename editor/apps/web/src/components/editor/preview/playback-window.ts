import type { Clip, Project } from "@openreel/core";
import { SourceAudioCache } from "@openreel/core/audio/source-audio-cache";
import { getClipMediaCapabilities } from "@openreel/core/timeline/timeline-items";
import { trackOverview } from "../timeline/track-overview";

/** The native path has already sorted these clips and rejected overlaps. */
export function nativeVideoWindow<T extends { clip: Pick<Clip, "mediaId"> }>(
  clips: readonly T[],
  index: number,
  transition?: T,
): Map<string, T> {
  const keep = new Map<string, T>();
  if (index < 0) return keep;
  if (transition) keep.set(transition.clip.mediaId, transition);
  for (const item of clips.slice(index, index + 3)) {
    if (!keep.has(item.clip.mediaId)) keep.set(item.clip.mediaId, item);
  }
  return keep;
}

interface AudioJob {
  blob: Blob;
  clip: Clip;
  bytes: number;
}

const previewBytes = 128 * 1024 * 1024;

export function audioWindow(project: Project, time: number, sampleRate: number): AudioJob[] {
  const media = new Map(project.mediaLibrary.items.map(item => [item.id, item]));
  const candidates: AudioJob[] = [];
  for (const track of project.timeline.tracks) {
    if (track.hidden || track.muted || (!track.solo && trackOverview(project, track.id).hasSolo)) continue;
    for (const clip of track.clips) {
      if (clip.startTime + clip.duration <= time || clip.startTime > time + 5) continue;
      const item = media.get(clip.mediaId);
      if (!item?.blob || !getClipMediaCapabilities(clip, item).audio) continue;
      // decodeAudioData resamples the full source, including the unused handles.
      const seconds = item.metadata.duration || clip.outPoint;
      const bytes = Math.ceil(seconds * sampleRate) * (item.metadata.channels || 2) * Float32Array.BYTES_PER_ELEMENT;
      candidates.push({ blob: item.blob, clip, bytes });
    }
  }
  // Never budget away a source needed by the realtime scheduler. The limit
  // applies to speculative PCM, with each (Blob, stream) charged only once.
  let remaining = previewBytes;
  const seen = new Map<Blob, Set<number>>();
  return candidates.sort((a, b) => a.clip.startTime - b.clip.startTime).filter(({ blob, clip, bytes }) => {
    const stream = clip.audioTrackIndex ?? 0;
    const streams = seen.get(blob) ?? new Set<number>();
    if (streams.has(stream)) return true; // different effects can share the original
    if (clip.startTime > time + 1 && bytes > remaining) return false;
    remaining -= bytes;
    streams.add(stream);
    seen.set(blob, streams);
    return true;
  });
}

interface Warmup {
  project: Project;
  time: number;
  jobs: AudioJob[];
  ready: Promise<void>;
}

/** One decoder queue per mounted preview, including across seeks. */
export class PreviewAudioWindow {
  readonly cache = new SourceAudioCache();
  private current?: Warmup;
  private tail = Promise.resolve();

  warm(
    project: Project,
    time: number,
    context: BaseAudioContext,
    process: (clip: Clip, buffer: AudioBuffer) => Promise<void>,
  ): Promise<void> {
    const previous = this.current;
    if (previous?.project === project && previous.time <= time && time < previous.time + 0.5) {
      return previous.ready;
    }
    const jobs = audioWindow(project, time, context.sampleRate);
    for (const { blob, clip } of previous?.jobs ?? []) {
      if (!jobs.some(job => job.blob === blob && (job.clip.audioTrackIndex ?? 0) === (clip.audioTrackIndex ?? 0))) {
        this.cache.delete(blob, clip.audioTrackIndex);
      }
    }
    const next: Warmup = { project, time, jobs, ready: Promise.resolve() };
    this.current = next;
    const run = async (priority: boolean) => {
      for (const { blob, clip } of jobs) {
        if (this.current !== next) return;
        if ((clip.startTime <= time + 0.25) !== priority) continue;
        const buffer = await this.cache.load(context, blob, clip.audioTrackIndex);
        if (buffer && this.current === next) await process(clip, buffer);
      }
    };
    // Playback waits for audible clips only. A superseded queue stops after
    // its current decode, avoiding parallel full-source decodes on fast seeks.
    next.ready = this.tail.then(() => run(true));
    this.tail = next.ready.then(() => run(false)).catch((error: unknown) => {
      console.warn("[Preview] Could not prepare audio", error);
    });
    return next.ready;
  }

  clear(): void {
    this.current = undefined;
    this.cache.clear();
  }
}
