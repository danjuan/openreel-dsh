import { describe, it, expect } from "vitest";
import { HeadlessHost } from "./headless-host";
import { executeTool } from "./executor";
import { makeEmptyProject } from "./test-fixtures";
import { DEFAULT_MOTION_TRANSFORM } from "@openreel/core/motion/types";
import type {
  MotionComposition,
  MotionLayer,
  MotionShapeLayer,
} from "@openreel/core/motion/types";
import type { Project } from "@openreel/core/types/project";

const COMP_ID = "comp-layer-ops";

function baseLayer(id: string): Omit<MotionLayer, "type"> {
  return {
    id,
    name: id,
    startTime: 0,
    duration: 4,
    visible: true,
    locked: false,
    transform: DEFAULT_MOTION_TRANSFORM,
    keyframes: [],
  } as Omit<MotionLayer, "type">;
}

function shapeLayer(id: string, overrides: Partial<MotionShapeLayer> = {}): MotionShapeLayer {
  return {
    ...baseLayer(id),
    type: "shape",
    shapeType: "rectangle",
    width: 200,
    height: 120,
    style: {
      fill: { type: "solid", color: "#14b8a6", opacity: 1 },
      stroke: { color: "#ffffff", width: 0, opacity: 1 },
    },
    ...overrides,
  } as MotionShapeLayer;
}

function projectWith(layers: MotionLayer[]): Project {
  const composition: MotionComposition = {
    id: COMP_ID,
    name: "Comp",
    width: 1280,
    height: 720,
    frameRate: 30,
    duration: 10,
    backgroundColor: "#101820",
    layers,
    assets: [],
    variables: [],
    markers: [],
    createdAt: 1,
    modifiedAt: 1,
  };
  return {
    ...makeEmptyProject(),
    motionCompositions: [composition],
  } as unknown as Project;
}

function comp(host: HeadlessHost): MotionComposition {
  return host
    .getProject()
    .motionCompositions!.find((candidate) => candidate.id === COMP_ID)!;
}

function layerById<T extends MotionLayer = MotionLayer>(
  host: HeadlessHost,
  id: string,
): T {
  return comp(host).layers.find((layer) => layer.id === id) as T;
}


describe("#10 set_motion_layer_name", () => {
  it("renames a layer", async () => {
    const host = new HeadlessHost(projectWith([shapeLayer("s1") as MotionLayer]));
    const res = await executeTool(
      "set_motion_layer_name",
      { compositionId: COMP_ID, layerId: "s1", name: "Hero Card" },
      host,
    );
    expect(res.ok).toBe(true);
    expect(layerById(host, "s1").name).toBe("Hero Card");
  });

  it("rejects empty names", async () => {
    const host = new HeadlessHost(projectWith([shapeLayer("s1") as MotionLayer]));
    const res = await executeTool(
      "set_motion_layer_name",
      { compositionId: COMP_ID, layerId: "s1", name: "   " },
      host,
    );
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe("INVALID_PARAMS");
  });

  it("fails for missing layer", async () => {
    const host = new HeadlessHost(projectWith([shapeLayer("s1") as MotionLayer]));
    const res = await executeTool(
      "set_motion_layer_name",
      { compositionId: COMP_ID, layerId: "nope", name: "X" },
      host,
    );
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe("NOT_FOUND");
  });
});

describe("#21 set_motion_layer_solo", () => {
  it("solos a layer", async () => {
    const host = new HeadlessHost(projectWith([shapeLayer("s1") as MotionLayer]));
    const res = await executeTool(
      "set_motion_layer_solo",
      { compositionId: COMP_ID, layerId: "s1", solo: true },
      host,
    );
    expect(res.ok).toBe(true);
    expect(layerById(host, "s1").solo).toBe(true);
  });

  it("clears solo", async () => {
    const host = new HeadlessHost(
      projectWith([shapeLayer("s1", { solo: true }) as MotionLayer]),
    );
    const res = await executeTool(
      "set_motion_layer_solo",
      { compositionId: COMP_ID, layerId: "s1", solo: false },
      host,
    );
    expect(res.ok).toBe(true);
    expect(layerById(host, "s1").solo).toBe(false);
  });

  it("requires the solo boolean", async () => {
    const host = new HeadlessHost(projectWith([shapeLayer("s1") as MotionLayer]));
    const res = await executeTool(
      "set_motion_layer_solo",
      { compositionId: COMP_ID, layerId: "s1" },
      host,
    );
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe("INVALID_PARAMS");
  });
});

describe("#5 set_motion_layer_timing", () => {
  it("moves startTime and duration", async () => {
    const host = new HeadlessHost(projectWith([shapeLayer("s1") as MotionLayer]));
    const res = await executeTool(
      "set_motion_layer_timing",
      { compositionId: COMP_ID, layerId: "s1", startTime: 2, duration: 3 },
      host,
    );
    expect(res.ok).toBe(true);
    const layer = layerById(host, "s1");
    expect(layer.startTime).toBe(2);
    expect(layer.duration).toBe(3);
  });

  it("only changes fields provided", async () => {
    const host = new HeadlessHost(projectWith([shapeLayer("s1") as MotionLayer]));
    const res = await executeTool(
      "set_motion_layer_timing",
      { compositionId: COMP_ID, layerId: "s1", startTime: 1 },
      host,
    );
    expect(res.ok).toBe(true);
    const layer = layerById(host, "s1");
    expect(layer.startTime).toBe(1);
    expect(layer.duration).toBe(4);
  });

  it("requires at least one of startTime/duration", async () => {
    const host = new HeadlessHost(projectWith([shapeLayer("s1") as MotionLayer]));
    const res = await executeTool(
      "set_motion_layer_timing",
      { compositionId: COMP_ID, layerId: "s1" },
      host,
    );
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe("INVALID_PARAMS");
  });
});

