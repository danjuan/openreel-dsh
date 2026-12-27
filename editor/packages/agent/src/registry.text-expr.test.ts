import { describe, it, expect } from "vitest";
import { HeadlessHost } from "./headless-host";
import { executeTool } from "./executor";
import { makeEmptyProject } from "./test-fixtures";
import { DEFAULT_MOTION_TRANSFORM } from "@openreel/core/motion/types";
import type {
  MotionComposition,
  MotionLayer,
  MotionShapeLayer,
  MotionTextLayer,
} from "@openreel/core/motion/types";
import type { Project } from "@openreel/core/types/project";








function projectWithShapeAndText(): Project {
  const shape: MotionShapeLayer = {
    id: "layer-shape",
    type: "shape",
    name: "Shape",
    startTime: 0,
    duration: 4,
    visible: true,
    locked: false,
    transform: DEFAULT_MOTION_TRANSFORM,
    keyframes: [],
    shapeType: "rectangle",
    width: 200,
    height: 120,
    style: {
      fill: { type: "solid", color: "#14b8a6", opacity: 0.8 },
      stroke: { color: "#ffffff", width: 0, opacity: 1 },
    },
  };
  const text: MotionTextLayer = {
    id: "layer-text",
    type: "text",
    name: "Text",
    startTime: 0,
    duration: 4,
    visible: true,
    locked: false,
    transform: DEFAULT_MOTION_TRANSFORM,
    keyframes: [],
    text: "Hello",
    style: {
      fontFamily: "Inter",
      fontSize: 64,
      color: "#ffffff",
    },
  };
  const group: MotionLayer = {
    id: "layer-group",
    type: "group",
    name: "Group",
    startTime: 0,
    duration: 4,
    visible: true,
    locked: false,
    transform: DEFAULT_MOTION_TRANSFORM,
    keyframes: [],
    children: [],
  } as MotionLayer;
  const composition: MotionComposition = {
    id: "comp-tx",
    name: "Comp",
    width: 1280,
    height: 720,
    frameRate: 30,
    duration: 4,
    backgroundColor: "#101820",
    layers: [shape as MotionLayer, text as MotionLayer, group],
    assets: [],
    variables: [],
    markers: [],
    createdAt: 1,
    modifiedAt: 1,
  };
  return { ...makeEmptyProject(), motionCompositions: [composition] } as unknown as Project;
}

function comp(host: HeadlessHost): MotionComposition {
  return host
    .getProject()
    .motionCompositions!.find((candidate) => candidate.id === "comp-tx")!;
}

function textLayer(host: HeadlessHost): MotionTextLayer {
  return comp(host).layers.find((layer) => layer.id === "layer-text") as MotionTextLayer;
}


describe("set_motion_text_content", () => {
  it("replaces the source text string of a text layer", async () => {
    const host = new HeadlessHost(projectWithShapeAndText());
    const res = await executeTool(
      "set_motion_text_content",
      { compositionId: "comp-tx", layerId: "layer-text", text: "Goodbye world" },
      host,
    );
    expect(res.ok).toBe(true);
    expect(textLayer(host).text).toBe("Goodbye world");
  });

  it("accepts an empty string", async () => {
    const host = new HeadlessHost(projectWithShapeAndText());
    const res = await executeTool(
      "set_motion_text_content",
      { compositionId: "comp-tx", layerId: "layer-text", text: "" },
      host,
    );
    expect(res.ok).toBe(true);
    expect(textLayer(host).text).toBe("");
  });

  it("rejects a non-text layer with INVALID_PARAMS", async () => {
    const host = new HeadlessHost(projectWithShapeAndText());
    const res = await executeTool(
      "set_motion_text_content",
      { compositionId: "comp-tx", layerId: "layer-shape", text: "nope" },
      host,
    );
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe("INVALID_PARAMS");
  });

  it("rejects a missing text arg with INVALID_PARAMS", async () => {
    const host = new HeadlessHost(projectWithShapeAndText());
    const res = await executeTool(
      "set_motion_text_content",
      { compositionId: "comp-tx", layerId: "layer-text" },
      host,
    );
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe("INVALID_PARAMS");
  });

  it("returns NOT_FOUND for an unknown layer", async () => {
    const host = new HeadlessHost(projectWithShapeAndText());
    const res = await executeTool(
      "set_motion_text_content",
      { compositionId: "comp-tx", layerId: "nope", text: "x" },
      host,
    );
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe("NOT_FOUND");
  });
});




