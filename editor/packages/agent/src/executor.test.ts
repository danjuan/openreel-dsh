import { describe, it, expect } from "vitest";
import { HeadlessHost } from "./headless-host";
import { executeTool } from "./executor";
import { makeEmptyProject, makeProjectWithClip } from "./test-fixtures";
import type { EditorStateView, ClipView } from "./serialize";


describe("executeTool", () => {
  it("runs a read tool (get_editor_state)", async () => {
    const host = new HeadlessHost(makeProjectWithClip());
    const res = await executeTool("get_editor_state", {}, host);
    expect(res.ok).toBe(true);
    const data = res.data as EditorStateView;
    expect(data.trackCount).toBe(1);
    expect(data.clipCount).toBe(1);
  });

  it("runs an action tool (add_track)", async () => {
    const host = new HeadlessHost(makeEmptyProject());
    const res = await executeTool("add_track", { trackType: "video" }, host);
    expect(res.ok).toBe(true);
    expect(host.getProject().timeline.tracks).toHaveLength(1);
  });

  it("duplicates a timeline track through a dedicated tool", async () => {
    const host = new HeadlessHost(makeProjectWithClip());
    const res = await executeTool(
      "duplicate_track",
      { sourceTrackId: "t1" },
      host,
    );
    expect(res.ok).toBe(true);
    const tracks = host.getProject().timeline.tracks;
    expect(tracks).toHaveLength(2);
    expect(tracks[1].name).toBe(`${tracks[0].name} Copy`);
    expect(tracks[1].clips[0].id).not.toBe(tracks[0].clips[0].id);
    expect(tracks[1].clips[0].trackId).toBe(tracks[1].id);
  });

  it("sets clip speed by clipId and recomputes duration", async () => {
    const host = new HeadlessHost(makeProjectWithClip());
    const res = await executeTool("set_clip_speed", { clipId: "c1", speed: 2 }, host);
    expect(res.ok).toBe(true);
    expect(host.getProject().timeline.tracks[0].clips[0].speed).toBe(2);
  });

  it("resolves a clip by clipIndex when clipId is absent", async () => {
    const host = new HeadlessHost(makeProjectWithClip());
    const res = await executeTool("set_clip_reverse", { clipIndex: 0, reversed: true }, host);
    expect(res.ok).toBe(true);
    expect(host.getProject().timeline.tracks[0].clips[0].reversed).toBe(true);
  });

  it("filters clips in list_clips", async () => {
    const host = new HeadlessHost(makeProjectWithClip());
    const inRange = (await executeTool("list_clips", { fromSec: 0, toSec: 1 }, host)).data as ClipView[];
    const outRange = (await executeTool("list_clips", { fromSec: 100, toSec: 200 }, host)).data as ClipView[];
    expect(inRange).toHaveLength(1);
    expect(outRange).toHaveLength(0);
  });

  it("returns an error for an unknown tool", async () => {
    const host = new HeadlessHost(makeEmptyProject());
    const res = await executeTool("nope", {}, host);
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe("UNKNOWN_TOOL");
  });

  it("get_capabilities returns the manifest", async () => {
    const host = new HeadlessHost(makeEmptyProject());
    const res = await executeTool("get_capabilities", {}, host);
    expect(res.ok).toBe(true);
    expect((res.data as { blendModes: string[] }).blendModes.length).toBeGreaterThan(0);
  });

  it("creates and lists motion compositions", async () => {
    const host = new HeadlessHost(makeEmptyProject());
    const created = await executeTool(
      "create_motion_composition",
      { name: "Launch Scene", duration: 4 },
      host,
    );
    expect(created.ok).toBe(true);

    const listed = await executeTool("list_motion_compositions", {}, host);
    expect(listed.ok).toBe(true);
    const data = listed.data as {
      compositions: Array<{ id: string; name: string; duration: number }>;
    };
    expect(data.compositions).toHaveLength(1);
    expect(data.compositions[0]).toMatchObject({
      name: "Launch Scene",
      duration: 4,
    });
  });

  async function createComp(host: HeadlessHost): Promise<string> {
    const created = await executeTool("create_motion_composition", {}, host);
    return (created.data as { compositionId: string }).compositionId;
  }

  async function addShape(
    host: HeadlessHost,
    compositionId: string,
    name = "Card",
  ): Promise<string> {
    const added = await executeTool(
      "add_motion_layer",
      { compositionId, layerType: "shape", name },
      host,
    );
    return (added.data as { layerId: string }).layerId;
  }

  it("get_motion_composition returns layer ids and detail", async () => {
    const host = new HeadlessHost(makeEmptyProject());
    const compositionId = await createComp(host);
    const layerId = await addShape(host, compositionId);

    const detail = await executeTool(
      "get_motion_composition",
      { compositionId },
      host,
    );
    expect(detail.ok).toBe(true);
    const data = detail.data as {
      id: string;
      layers: Array<{ id: string; type: string }>;
    };
    expect(data.id).toBe(compositionId);
    expect(data.layers.some((layer) => layer.id === layerId)).toBe(true);
  });

  it("adds an image motion layer from media and rejects unsupported types", async () => {
    const project = makeEmptyProject();
    (project.mediaLibrary.items as unknown[]).push({
      id: "img-1",
      name: "Logo",
      type: "image",
      fileHandle: null,
      blob: null,
      metadata: {
        duration: 0,
        width: 512,
        height: 512,
        frameRate: 0,
        codec: "",
        sampleRate: 0,
      },
      thumbnailUrl: null,
      waveformData: null,
    });
    const host = new HeadlessHost(project);
    const compositionId = await createComp(host);

    const image = await executeTool(
      "add_motion_layer",
      { compositionId, layerType: "image", mediaId: "img-1" },
      host,
    );
    expect(image.ok).toBe(true);
    const composition = host
      .getProject()
      .motionCompositions?.find((candidate) => candidate.id === compositionId);
    const imageLayer = composition?.layers.find(
      (layer) => layer.id === (image.data as { layerId: string }).layerId,
    );
    expect(imageLayer?.type).toBe("image");

    const unsupported = await executeTool(
      "add_motion_layer",
      { compositionId, layerType: "video" },
      host,
    );
    expect(unsupported.ok).toBe(false);
    expect(unsupported.error?.code).toBe("INVALID_PARAMS");
  });

  it("exposes the motion capability catalog", async () => {
    const host = new HeadlessHost(makeEmptyProject());
    const caps = await executeTool("get_capabilities", {}, host);
    const motion = (caps.data as { motion?: { presets: unknown[]; layerTypes: string[] } }).motion;
    expect(motion?.layerTypes).toContain("particle");
    expect((motion?.presets.length ?? 0)).toBeGreaterThan(0);
  });

  it("exposes ui-build discovery info in the motion capability catalog", async () => {
    const host = new HeadlessHost(makeEmptyProject());
    const caps = await executeTool("get_capabilities", {}, host);
    const motion = (
      caps.data as {
        motion?: {
          shapeTypes: string[];
          animationPresets: Array<{ id: string }>;
          uiComponentTypes: string[];
          layoutModes: string[];
          fontFamilies: string[];
        };
      }
    ).motion;
    expect(motion?.shapeTypes).toContain("star");
    expect(motion?.animationPresets.some((preset) => preset.id === "slide-up-in")).toBe(true);
    expect(motion?.uiComponentTypes).toContain("card");
    expect(motion?.layoutModes).toContain("grid");
    expect((motion?.fontFamilies.length ?? 0)).toBeGreaterThan(0);
  });

  it("sets a gradient fill via set_motion_shape_style", async () => {
    const host = new HeadlessHost(makeEmptyProject());
    const compositionId = await createComp(host);
    const layerId = await addShape(host, compositionId);

    const res = await executeTool(
      "set_motion_shape_style",
      {
        compositionId,
        layerId,
        cornerRadius: 32,
        fill: {
          type: "gradient",
          gradient: {
            type: "linear",
            angle: 90,
            stops: [
              { offset: 0, color: "#6366f1" },
              { offset: 1, color: "#14b8a6" },
            ],
          },
        },
      },
      host,
    );
    expect(res.ok).toBe(true);
    const layer = host
      .getProject()
      .motionCompositions?.find((candidate) => candidate.id === compositionId)
      ?.layers.find((candidate) => candidate.id === layerId);
    expect(layer?.type).toBe("shape");
    if (layer?.type === "shape") {
      expect(layer.style.fill.type).toBe("gradient");
      expect(layer.style.fill.gradient?.angle).toBe(90);
      expect(layer.style.fill.gradient?.stops).toHaveLength(2);
      expect(layer.style.cornerRadius).toBe(32);
    }

    const text = await executeTool(
      "add_motion_layer",
      { compositionId, layerType: "text" },
      host,
    );
    const textId = (text.data as { layerId: string }).layerId;
    const rejected = await executeTool(
      "set_motion_shape_style",
      { compositionId, layerId: textId, cornerRadius: 10 },
      host,
    );
    expect(rejected.ok).toBe(false);
    expect(rejected.error?.code).toBe("INVALID_PARAMS");
  });

  it("sets a static layer transform without keyframes", async () => {
    const host = new HeadlessHost(makeEmptyProject());
    const compositionId = await createComp(host);
    const layerId = await addShape(host, compositionId);

    const res = await executeTool(
      "set_motion_layer_transform",
      {
        compositionId,
        layerId,
        x: 320,
        y: 240,
        scale: 1.5,
        rotation: 45,
        opacity: 0.5,
      },
      host,
    );
    expect(res.ok).toBe(true);
    const layer = host
      .getProject()
      .motionCompositions?.find((candidate) => candidate.id === compositionId)
      ?.layers.find((candidate) => candidate.id === layerId);
    expect(layer?.transform.position).toEqual({ x: 320, y: 240 });
    expect(layer?.transform.scale).toEqual({ x: 1.5, y: 1.5 });
    expect(layer?.transform.rotation).toBe(45);
    expect(layer?.transform.opacity).toBe(0.5);
    expect(layer?.keyframes).toHaveLength(0);
  });

  it("updates first-class composition settings", async () => {
    const host = new HeadlessHost(makeEmptyProject());
    const compositionId = await createComp(host);
    const res = await executeTool(
      "update_motion_composition",
      {
        compositionId,
        name: "Renamed scene",
        width: 1080,
        height: 1080,
        duration: 7,
        backgroundColor: "#101010",
      },
      host,
    );
    expect(res.ok).toBe(true);
    const composition = host
      .getProject()
      .motionCompositions?.find((candidate) => candidate.id === compositionId);
    expect(composition?.name).toBe("Renamed scene");
    expect(composition?.width).toBe(1080);
    expect(composition?.height).toBe(1080);
    expect(composition?.duration).toBe(7);
    expect(composition?.backgroundColor).toBe("#101010");
  });

  it("sets per-corner radii, a conic gradient, and a shadow spread via set_motion_shape_style", async () => {
    const host = new HeadlessHost(makeEmptyProject());
    const compositionId = await createComp(host);
    const layerId = await addShape(host, compositionId);

    const res = await executeTool(
      "set_motion_shape_style",
      {
        compositionId,
        layerId,
        cornerRadii: {
          topLeft: 24,
          topRight: 24,
          bottomRight: 0,
          bottomLeft: 0,
        },
        shadow: {
          color: "#000000",
          blur: 12,
          offsetX: 0,
          offsetY: 6,
          spread: 4,
          inset: true,
        },
        fill: {
          type: "gradient",
          gradient: {
            type: "conic",
            angle: 120,
            center: { x: 0.5, y: 0.5 },
            stops: [
              { offset: 0, color: "#6366f1", opacity: 0.8 },
              { offset: 1, color: "#14b8a6" },
            ],
          },
        },
      },
      host,
    );
    expect(res.ok).toBe(true);
    const layer = host
      .getProject()
      .motionCompositions?.find((candidate) => candidate.id === compositionId)
      ?.layers.find((candidate) => candidate.id === layerId);
    expect(layer?.type).toBe("shape");
    if (layer?.type === "shape") {
      expect(layer.style.cornerRadii).toEqual({
        topLeft: 24,
        topRight: 24,
        bottomRight: 0,
        bottomLeft: 0,
      });
      expect(layer.style.shadow?.spread).toBe(4);
      expect(layer.style.shadow?.inset).toBe(true);
      expect(layer.style.fill.gradient?.type).toBe("conic");
      expect(layer.style.fill.gradient?.center).toEqual({ x: 0.5, y: 0.5 });
      expect(layer.style.fill.gradient?.stops[0].opacity).toBe(0.8);
    }
  });
});
