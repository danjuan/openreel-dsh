import { describe, expect, it, vi } from "vitest";
import { BUILTIN_TEMPLATES, TemplateEngine, type Project } from "@openreel/core";
import { applyPiProjectTemplate } from "./template-project";

vi.mock("./environment", () => ({ isPiEmbedded: true }));

const clip = {
  id: "mp4",
  name: "original.mp4",
  type: "video" as const,
  fileHandle: null,
  blob: null,
  thumbnailUrl: null,
  waveformData: null,
  metadata: { duration: 2, width: 640, height: 360, frameRate: 30, sampleRate: 48000, channels: 2, fileSize: 5, codec: "avc" },
};
const current: Project = {
  id: "local-draft",
  name: "My video",
  createdAt: 123,
  modifiedAt: 456,
  settings: { width: 640, height: 360, frameRate: 30, sampleRate: 48000, channels: 2 },
  timeline: { duration: 0, tracks: [], subtitles: [], markers: [] },
  mediaLibrary: { items: [clip] },
};

describe("Pi project templates", () => {
  it("lays out a starter draft with native localized text and the original source bin", () => {
    const template = BUILTIN_TEMPLATES.find(({ id }) => id === "builtin-youtube-intro")!;
    const output = applyPiProjectTemplate(new TemplateEngine(), template, current);

    expect(output).toMatchObject({ id: current.id, name: current.name, createdAt: current.createdAt });
    expect(output.settings).toEqual(template.settings);
    expect(output.mediaLibrary.items).toEqual([clip]);
    expect(output.timeline.tracks).toContainEqual(expect.objectContaining({ type: "text", name: "频道名称", clips: [] }));
    expect(output.textClips).toEqual([
      expect.objectContaining({ text: "你的频道", trackId: "track-text-1", startTime: 1, duration: 8 }),
    ]);
    expect(output.timeline.duration).toBe(9);
  });

  it.each(BUILTIN_TEMPLATES)("$name has native text and no fake source clips", (template) => {
    const output = applyPiProjectTemplate(new TemplateEngine(), template, current);
    expect(output.textClips?.length).toBeGreaterThan(0);
    expect(output.timeline.tracks.flatMap((track) => track.clips)).toEqual([]);
    expect(output.mediaLibrary.items).toEqual([clip]);
  });

  it("retains a personal local template's clips when their sources are still in the draft", () => {
    const source = BUILTIN_TEMPLATES.find(({ id }) => id === "builtin-slideshow")!;
    const sourceTrack = source.timeline.tracks.find((track) => track.type === "image" && track.clips.length > 0)!;
    const matchedClip = { ...sourceTrack.clips[0], mediaId: clip.id, duration: 2, outPoint: 2, isPlaceholder: false };
    const template = {
      ...source,
      id: "personal-template",
      timeline: { ...source.timeline, tracks: [{ ...sourceTrack, type: "video" as const, name: "Video", clips: [matchedClip] }] },
    };
    const output = applyPiProjectTemplate(new TemplateEngine(), template, current);
    expect(output.timeline.tracks[0].name).toBe("Video");
    expect(output.timeline.tracks[0].clips).toEqual([expect.objectContaining({ mediaId: clip.id })]);
  });
});
