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
import type { MotionShapePathPoint } from "@openreel/core/motion/motion-shape-path";
import { parseMotionPathSegments } from "@openreel/core/motion/motion-shape-path";
import type { Project } from "@openreel/core/types/project";

const COMP_ID = "comp-paths-kf";
const SHAPE_ID = "layer-shape";

const trianglePath: readonly MotionShapePathPoint[] = [
  { x: -60, y: -40 },
  { x: 60, y: -40, inX: 30, inY: -80, outX: 90, outY: 0 },
  { x: 0, y: 50 },
];

function baseShape(): MotionShapeLayer {
  return {
    id: SHAPE_ID,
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
}


function projectWith(...layers: MotionShapeLayer[]): Project {
  const composition: MotionComposition = {
    id: COMP_ID,
    name: "Comp",
    width: 1280,
    height: 720,
    frameRate: 30,
    duration: 4,
    backgroundColor: "#101820",
    layers: layers as unknown as MotionLayer[],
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

function layerFrom(host: HeadlessHost, layerId: string): MotionLayer {
  const comp = host
    .getProject()
    .motionCompositions!.find((candidate) => candidate.id === COMP_ID)!;
  return comp.layers.find((layer) => layer.id === layerId)!;
}


describe("add_motion_layer shape:path", () => {
  it("creates a path shape from pathData + pathClosed", async () => {
    const host = new HeadlessHost(projectWith(baseShape()));
    const res = await executeTool(
      "add_motion_layer",
      {
        compositionId: COMP_ID,
        layerType: "shape",
        shapeType: "path",
        name: "Pen Path",
        pathData: "M 0 0 L 100 0 L 100 100 Z",
        pathClosed: true,
      },
      host,
    );
    expect(res.ok).toBe(true);
    const data = res.data as { layerId?: string };
    const layer = layerFrom(host, data.layerId!);
    expect(layer.type).toBe("shape");
    const shape = layer as MotionShapeLayer;
    expect(shape.shapeType).toBe("path");
    expect(shape.pathClosed).toBe(true);
    expect((shape.pathData ?? "").length).toBeGreaterThan(0);
  });

  it("creates a path shape from pathPoints", async () => {
    const host = new HeadlessHost(projectWith(baseShape()));
    const res = await executeTool(
      "add_motion_layer",
      {
        compositionId: COMP_ID,
        layerType: "shape",
        shapeType: "path",
        pathPoints: trianglePath,
      },
      host,
    );
    expect(res.ok).toBe(true);
    const data = res.data as { layerId?: string };
    const shape = layerFrom(host, data.layerId!) as MotionShapeLayer;
    expect(shape.shapeType).toBe("path");
    expect(parseMotionPathSegments(shape.pathData).length).toBe(3);
  });

  it("rejects shapeType path with no path input", async () => {
    const host = new HeadlessHost(projectWith(baseShape()));
    const res = await executeTool(
      "add_motion_layer",
      { compositionId: COMP_ID, layerType: "shape", shapeType: "path" },
      host,
    );
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe("INVALID_PARAMS");
  });
});


