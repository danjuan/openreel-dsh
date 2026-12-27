import { describe, expect, it } from "vitest";
import {
  DEFAULT_MOTION_TRANSFORM,
  type MotionComposition,
  type Project,
} from "@openreel/core";
import {
  resolveMotionCreatorCompositionId,
  resolveMotionCreatorPreviewTime,
} from "./composition-selection";

function composition(
  id: string,
  layers: MotionComposition["layers"] = [],
): MotionComposition {
  return {
    id,
    name: id,
    width: 1920,
    height: 1080,
    frameRate: 30,
    duration: 5,
    backgroundColor: "transparent",
    layers,
    assets: [],
    variables: [],
    markers: [],
    createdAt: 1,
    modifiedAt: 1,
  };
}

function project(overrides: Partial<Project> = {}): Project {
  return {
    id: "project",
    name: "Project",
    createdAt: 1,
    modifiedAt: 1,
    settings: {
      width: 1920,
      height: 1080,
      frameRate: 30,
      sampleRate: 48000,
      channels: 2,
    },
    mediaLibrary: { items: [] },
    timeline: { tracks: [], duration: 0 },
    motionCompositions: [],
    motionInstances: [],
    ...overrides,
  } as Project;
}

describe("resolveMotionCreatorCompositionId", () => {
  it("keeps a valid explicit route composition ahead of timeline usage", () => {
    const starter = composition("starter");
    const timeline = composition("timeline");

    expect(
      resolveMotionCreatorCompositionId({
        project: project({
          motionInstances: [
            {
              id: "instance",
              compositionId: "timeline",
              startTime: 0,
              duration: 5,
              transform: DEFAULT_MOTION_TRANSFORM,
              opacity: 1,
            },
          ],
        }),
        compositions: [starter, timeline],
        routeCompositionId: "starter",
      }),
    ).toBe("starter");
  });

  it("prefers timeline-inserted MCP compositions over starter scenes", () => {
    const starter = composition("starter");
    const mcpScene = composition("mcp-scene");

    expect(
      resolveMotionCreatorCompositionId({
        project: project({
          motionInstances: [
            {
              id: "instance",
              compositionId: "mcp-scene",
              startTime: 0,
              duration: 8,
              transform: DEFAULT_MOTION_TRANSFORM,
              opacity: 1,
            },
          ],
        }),
        compositions: [starter, mcpScene],
      }),
    ).toBe("mcp-scene");
  });

});

describe("resolveMotionCreatorPreviewTime", () => {
  it("opens regular motion scenes near the middle", () => {
    expect(resolveMotionCreatorPreviewTime(composition("regular"))).toBe(2.5);
  });
});
