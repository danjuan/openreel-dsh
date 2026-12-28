import { describe, it, expect } from "vitest";
import { getTabIdsForClipType } from "./clip-tabs.config";

describe("clip-tabs.config", () => {
  it("video has all 7 media tabs in workflow order", () => {
    expect(getTabIdsForClipType("video")).toEqual([
      "transform", "color", "effects", "audio", "speed", "animate", "captions",
    ]);
  });

  it("image has speed but no audio", () => {
    expect(getTabIdsForClipType("image")).toEqual([
      "transform", "color", "effects", "speed", "animate",
    ]);
  });

  it("audio shows audio and captions", () => {
    expect(getTabIdsForClipType("audio")).toEqual(["audio", "captions"]);
  });

  it("text/shape/svg share transform/style/effects/animate", () => {
    for (const t of ["text", "shape", "svg"] as const) {
      expect(getTabIdsForClipType(t)).toEqual(["transform", "style", "effects", "animate"]);
    }
  });

  it("sticker has transform/effects/animate (no style/captions)", () => {
    expect(getTabIdsForClipType("sticker")).toEqual(["transform", "effects", "animate"]);
  });

  it("null clip type yields no tabs", () => {
    expect(getTabIdsForClipType(null)).toEqual([]);
  });
});
