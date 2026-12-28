import { expect, it, vi } from "vitest";
import type { Project } from "@openreel/core";
import { audioWindow, nativeVideoWindow, PreviewAudioWindow } from "./playback-window";

function timeline(count: number, sourceSeconds = 2): Project {
  const items = Array.from({ length: count }, (_, index) => ({
    id: String(index), blob: new Blob([String(index)]), type: "audio",
    metadata: { duration: sourceSeconds, channels: 2 },
  }));
  const clips = items.map(({ id }, index) => ({
    id, mediaId: id, startTime: index * 2, duration: 2,
  }));
  return { timeline: { tracks: [{ id: "A", clips }] }, mediaLibrary: { items } } as unknown as Project;
}

it("keeps only the next native clips, separating same-source jump cuts and pinning a transition peer", () => {
  const clips = Array.from({ length: 100 }, (_, index) => ({ clip: { id: String(index), mediaId: "one-source" } }));
  expect(nativeVideoWindow(clips, 7, clips[8]).size).toBe(3);
  expect([...nativeVideoWindow(clips, 7).keys()]).toEqual(["7", "8", "9"]);
  expect([...nativeVideoWindow(clips, 7, clips[3]).keys()]).toEqual(["3", "7", "8", "9"]);
  expect([...nativeVideoWindow(clips, 98).keys()]).toEqual(["98", "99"]);
});

it("bounds upcoming decoded PCM while preserving the active clip and its repeated cuts", () => {
  const project = timeline(100, 600);
  const ids = (time: number) => audioWindow(project, time, 48000).map(job => job.clip.id);
  expect(ids(0)).toEqual(["0"]);
  expect(ids(1.5)).toEqual(["0", "1"]);
  expect(ids(6)).toEqual(["3"]);
  const clips = project.timeline.tracks[0].clips;
  const repeated = {
    ...project,
    timeline: { ...project.timeline, tracks: [{
      ...project.timeline.tracks[0],
      clips: [clips[0], { ...clips[1], mediaId: "0" }, { ...clips[2], mediaId: "0", audioTrackIndex: 1 }],
    }] },
  };
  expect(audioWindow(repeated, 0, 48000).map(job => job.clip.id)).toEqual(["0", "1"]);
});

it("skips muted, hidden and non-solo tracks, even where the solo track is between clips", () => {
  const project = timeline(100);
  const [track] = project.timeline.tracks;
  const mixed = {
    ...project,
    timeline: { ...project.timeline, tracks: [
      track,
      { ...track, id: "muted", muted: true },
      { ...track, id: "hidden", hidden: true, solo: true },
      { ...track, id: "solo", solo: true, clips: [track.clips[8]] },
    ] },
  };
  expect(audioWindow(mixed, 0, 48000)).toHaveLength(0);
  expect(audioWindow(mixed, 16, 48000).map(job => job.clip.id)).toEqual(["8"]);
});

it("deduplicates pending warmups and drops obsolete work on seek", async () => {
  const project = timeline(100);
  const window = new PreviewAudioWindow();
  const context = { sampleRate: 48000 } as BaseAudioContext;
  const process = vi.fn(async () => {});
  const remove = vi.spyOn(window.cache, "delete");
  const decode = vi.spyOn(window.cache, "load").mockResolvedValue({} as AudioBuffer);
  const first = window.warm(project, 0, context, process);
  expect(window.warm(project, 0.05, context, process)).toBe(first);
  await Promise.resolve();
  expect(decode).toHaveBeenCalledTimes(1);
  await window.warm(project, 198, context, process);
  expect(decode).toHaveBeenCalledTimes(2);
  expect(remove).toHaveBeenCalledWith(project.mediaLibrary.items[0].blob, undefined);
  expect(process).toHaveBeenCalledTimes(1);
  expect(process).toHaveBeenCalledWith(project.timeline.tracks[0].clips[99], {});
});
