import { getAudioEngine, type Project } from "@openreel/core";
import { PreviewAudioRemapper } from "./preview-audio-remapper";
import { trackOverview } from "../components/editor/timeline/track-overview";
import type { AudioClipSchedule } from "@openreel/core/audio/realtime-audio-graph";

const windowSeconds = 5;

/** Keep only the current and upcoming mixed output windows in the editor. */
export class PiPreviewAudio {
  private readonly remapper = new PreviewAudioRemapper();
  private readonly trackId: string | undefined;
  private readonly audioEnd: number;
  private readonly ready = new Map<number, AudioClipSchedule | null>();
  private rendering: { start: number; promise: Promise<void>; controller: AbortController } | undefined;
  private generation = 0;

  constructor(private readonly project: Project) {
    const tracks = project.timeline.tracks.filter(track => !track.hidden && trackOverview(project, track.id).audio);
    const solo = tracks.some(track => track.solo);
    const audible = tracks.filter(track => !track.muted && (!solo || track.solo));
    this.trackId = audible[0]?.id;
    // A speed edit can change the last clip independently of the saved duration.
    this.audioEnd = audible.reduce((end, track) => track.clips.reduce(
      (last, clip) => Math.max(last, clip.startTime + clip.duration), end,
    ), 0);
  }

  private start(time: number): number {
    return Math.max(0, Math.floor(time / windowSeconds) * windowSeconds);
  }

  private load(start: number): Promise<void> {
    const trackId = this.trackId;
    const duration = Math.min(windowSeconds, this.audioEnd - start);
    if (!trackId || duration <= 0 || this.ready.has(start)) return Promise.resolve();
    if (this.rendering) return this.rendering.promise;
    const controller = new AbortController();
    const { signal } = controller;
    const promise = (async () => {
      const engine = getAudioEngine();
      if (!engine.isInitialized()) await engine.initialize();
      if (signal.aborted) return;
      const { buffer } = await engine.renderAudio(
        this.project, start, duration, signal, job => this.remapper.run(job, signal),
      );
      if (signal.aborted) return;
      this.ready.set(start, {
        clipId: `pi-mix:${this.project.id}:${start}`, trackId, audioBuffer: buffer,
        startTime: start, endTime: start + duration, mediaOffset: 0,
        volume: 1, volumeAutomation: [], pan: 0, effects: [], speed: 1,
      });
    })().catch((error: unknown) => {
      if (signal.aborted) return;
      this.ready.set(start, null);
      console.warn("[PiPreviewAudio] Could not mix a preview audio window:", error);
    }).finally(() => {
      if (this.rendering?.promise === promise) this.rendering = undefined;
    });
    this.rendering = { start, promise, controller };
    return promise;
  }

  async prime(time: number): Promise<void> {
    const start = this.start(time);
    this.prune(start);
    // A seek can arrive while the previous window is being decoded.
    const generation = ++this.generation;
    if (this.rendering && (this.rendering.start !== start || this.rendering.controller.signal.aborted)) {
      this.rendering.controller.abort();
      await this.rendering.promise;
      if (generation !== this.generation) return;
    }
    await this.load(start);
  }

  private prune(start: number): void {
    for (const window of this.ready.keys()) {
      if (window !== start && window !== start + windowSeconds) this.ready.delete(window);
    }
  }

  schedules(time: number): AudioClipSchedule[] {
    const start = this.start(time);
    this.prune(start);
    const next = start + windowSeconds;
    void this.load(this.ready.has(start) ? next : start);
    return [this.ready.get(start), this.ready.get(next)]
      .filter((item): item is AudioClipSchedule => Boolean(item));
  }

  dispose(): void {
    this.generation++;
    this.rendering?.controller.abort();
    this.remapper.dispose();
    this.ready.clear();
  }
}
