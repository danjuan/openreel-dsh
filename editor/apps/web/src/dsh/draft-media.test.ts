import { describe, expect, it } from "vitest";
import { createClip, createTrack, mediaReferences, motionEngine, NestedSequenceEngine } from "@openreel/core";
import { setPiEditorLocale } from "../pi/editor-copy-runtime";
import { createEmptyProject } from "../stores/project/project-helpers";
import { assertDraftMedia, recoverDraftMedia } from "./draft-media";

function draft() {
  const project = createEmptyProject("Relink");
  const track = createTrack("video");
  track.clips.push(createClip("source", track.id, 0, 2), { ...createClip("source", track.id, 3, 2), inPoint: 8, outPoint: 10 });
  project.timeline.tracks.push(track);
  return project;
}

describe("draft media integrity", () => {
  it("offers one relink per missing source, leaves the old file intact and blocks writes until repaired", () => {
    const project = draft();
    expect(() => assertDraftMedia(project)).toThrow();
    const items = recoverDraftMedia(project);
    expect(project.mediaLibrary.items).toHaveLength(0);
    expect(items).toMatchObject([{ id: "source", isPlaceholder: true, metadata: { duration: 10 } }]);
    project.mediaLibrary.items.push(...items);
    expect(() => assertDraftMedia(project)).toThrow();
    project.mediaLibrary.items[0] = { ...items[0], isPlaceholder: false, blob: new Blob(["source"]) };
    expect(() => assertDraftMedia(project)).not.toThrow();
    project.mediaLibrary.items.push(project.mediaLibrary.items[0]);
    expect(() => assertDraftMedia(project)).toThrow("素材编号无效或重复。");
    setPiEditorLocale("en");
    try {
      expect(() => assertDraftMedia(project)).toThrow(/duplicate/);
    } finally {
      setPiEditorLocale("zh-CN");
    }
  });

  it("checks the saved source span and detached audio, exempting still images from the duration check", () => {
    const project = draft();
    const [item] = recoverDraftMedia(project);
    const media = { ...item, isPlaceholder: false, blob: new Blob(["source"]) };
    project.mediaLibrary.items.push({ ...media, metadata: { ...media.metadata, duration: 9.98 } });
    expect(() => assertDraftMedia(project)).toThrow(/10.000/);
    project.mediaLibrary.items[0] = { ...media, type: "image", metadata: { ...media.metadata, duration: 0 } };
    expect(() => assertDraftMedia(project)).not.toThrow();
    project.mediaLibrary.items[0] = media;
    const clips = project.timeline.tracks[0].clips;
    clips[0] = { ...clips[0], audioTrackIndex: 1 };
    expect(() => assertDraftMedia(project)).toThrow("该素材缺少片段引用的音轨。");
    setPiEditorLocale("en");
    try {
      expect(() => assertDraftMedia(project)).toThrow(/audio track/);
    } finally {
      setPiEditorLocale("zh-CN");
    }
  });

  it("protects nested sequence sources exactly once and skips the synthetic timeline shell", () => {
    const project = draft();
    const [track] = project.timeline.tracks;
    const compound = new NestedSequenceEngine().createCompoundClip(track.clips, [track]);
    const shell = createClip("compound:" + compound.id, track.id);
    track.clips.splice(0, 2, shell);
    const nested = { ...project, compoundClips: [compound] };
    expect(mediaReferences(nested)).toMatchObject([
      { mediaId: "source", protected: true }, { mediaId: "source", protected: true },
    ]);
    expect(recoverDraftMedia(nested)).toMatchObject([{ id: "source", metadata: { duration: 10 } }]);
  });

  it("does not invent missing assets for motion layers but protects their image and audio sources", () => {
    const scene = motionEngine.createStarterComposition({ name: "Scene", duration: 4 });
    const instance = motionEngine.createInstance(scene, { startTime: 2 });
    const project = motionEngine.insertInstance({ ...createEmptyProject("Motion"), motionCompositions: [scene] }, instance);
    expect(recoverDraftMedia(project)).toHaveLength(0);
    expect(() => assertDraftMedia(project)).not.toThrow();
    const withSources = { ...project, motionCompositions: [{
      ...scene,
      assets: [{ id: "asset", type: "image" as const, name: "Logo", mediaId: "logo" }],
      audioClips: [{ id: "sound", mediaId: "voice", startTime: 0, duration: 4, trimStart: 2 }],
    }] };
    expect(mediaReferences(withSources)).toMatchObject([
      { mediaId: "logo", protected: true }, { mediaId: "voice", outPoint: 6, protected: true },
    ]);
  });
});
