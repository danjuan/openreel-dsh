import { afterEach, expect, it } from "vitest";
import { STABILIZATION_ANALYSIS_VERSION, type Clip } from "@openreel/core";
import { createEmptyProject } from "../stores/project/project-helpers";
import { assertPiVisualExportAvailable, requiresLegacyStabilization } from "./pi-legacy-visuals";

import { setPiEditorLocale } from "./editor-copy-runtime";

afterEach(() => setPiEditorLocale("zh-CN"));

const stabilization = {
  enabled: true, analyzed: true, strength: 50, cropMode: "auto" as const,
  analysisVersion: STABILIZATION_ANALYSIS_VERSION,
};

const clip: Clip = {
  id: "legacy-clip", mediaId: "source", trackId: "track", startTime: 0, duration: 2,
  inPoint: 0, outPoint: 2, effects: [], audioEffects: [], volume: 1, keyframes: [],
  transform: {
    position: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0,
    anchor: { x: 0.5, y: 0.5 }, opacity: 1,
  },
  stabilization,
};

it("names legacy stabilization without analysis before MP4 export and allows the disabled effect", () => {
  const project = createEmptyProject("Legacy stabilization");
  const track = {
    id: clip.trackId, type: "video" as const, name: "Video", clips: [clip],
    transitions: [], locked: false, hidden: false, muted: false, solo: false,
  };
  const withLegacy = { ...project, timeline: { ...project.timeline, tracks: [track] } };

  expect(requiresLegacyStabilization(track.clips[0])).toBe(true);
  setPiEditorLocale("en");
  expect(() => assertPiVisualExportAvailable(withLegacy)).toThrow(
    "Remove legacy stabilization without saved analysis before exporting video. legacy-clip (Video, 0–2 s)",
  );
  setPiEditorLocale("zh-CN");
  expect(() => assertPiVisualExportAvailable(withLegacy)).toThrow(/旧版防抖缺少分析数据.*legacy-clip/);
  track.clips[0] = { ...clip, stabilization: { ...stabilization, enabled: false } };
  expect(() => assertPiVisualExportAvailable(withLegacy)).not.toThrow();
});
