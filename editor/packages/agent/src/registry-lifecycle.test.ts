import { describe, it, expect } from "vitest";
import { HeadlessHost } from "./headless-host";
import { executeTool } from "./executor";
import { getTool } from "./registry";
import { makeEmptyProject } from "./test-fixtures";
import type {
  EditingHost,
  ProjectRef,
  CreateProjectOptions,
} from "./host";

describe("project/media lifecycle tools", () => {

  it("create_project requires no open project to dispatch", () => {
    expect(getTool("create_project")?.readOnly).toBe(false);
    expect(getTool("list_projects")?.readOnly).toBe(true);
  });

  it("create_project calls host.createProject and returns the ref", async () => {
    let received: CreateProjectOptions | undefined;
    const base = new HeadlessHost(makeEmptyProject());
    const host: EditingHost = Object.assign(base, {
      async createProject(options: CreateProjectOptions): Promise<ProjectRef> {
        received = options;
        return { id: "p1", name: options.name ?? "Untitled", width: options.width, height: options.height };
      },
    });

    const res = await executeTool(
      "create_project",
      { name: "Promo", width: 1920, height: 1080, frameRate: 30 },
      host,
    );
    expect(res.ok).toBe(true);
    expect(received).toEqual({ name: "Promo", width: 1920, height: 1080, frameRate: 30 });
    expect((res.data as ProjectRef).id).toBe("p1");
  });

  it("create_text_clip routes through the engine-aware host method when available", async () => {
    let received: unknown;
    const base = new HeadlessHost(makeEmptyProject());
    const host: EditingHost = Object.assign(base, {
      async createTextOverlay(opts: unknown) {
        received = opts;
        return { id: "tx1", trackId: "tt" };
      },
    });

    const res = await executeTool(
      "create_text_clip",
      { clip: { text: "Hello", startTime: 1, duration: 2 } },
      host,
    );
    expect(res.ok).toBe(true);
    expect(received).toEqual({ text: "Hello", startSec: 1, durationSec: 2, trackId: undefined, style: undefined });
    expect((res.data as { id: string }).id).toBe("tx1");
  });

  it("create_text_clip falls back to the raw action on a host without the engine method", async () => {
    const host = new HeadlessHost(makeEmptyProject());
    const res = await executeTool(
      "create_text_clip",
      {
        clip: {
          id: "tx-fallback",
          trackId: "tt",
          startTime: 0,
          duration: 1,
          text: "Hi",
          style: {},
          transform: { position: { x: 0.5, y: 0.5 }, scale: { x: 1, y: 1 }, anchor: { x: 0.5, y: 0.5 }, rotation: 0, opacity: 1 },
          keyframes: [],
        },
      },
      host,
    );
    expect(res.ok).toBe(true);
  });

  it("update_text_clip routes content/style/animation to the engine-aware host method", async () => {
    let received: { id: string; opts: Record<string, unknown> } | undefined;
    const base = new HeadlessHost(makeEmptyProject());
    const host: EditingHost = Object.assign(base, {
      async updateTextOverlay(id: string, opts: Record<string, unknown>) {
        received = { id, opts };
        return { id, trackId: "tt" };
      },
    });
    const res = await executeTool(
      "update_text_clip",
      {
        clipId: "tx1",
        updates: {
          text: "New",
          animation: { preset: "fade", inDuration: 0.8, outDuration: 0.4 },
        },
      },
      host,
    );
    expect(res.ok).toBe(true);
    expect(received?.id).toBe("tx1");
    expect(received?.opts.text).toBe("New");
    expect(received?.opts.animation).toBe("fade");
    expect(received?.opts.animationInSec).toBe(0.8);
    expect(received?.opts.animationOutSec).toBe(0.4);
  });

  it("overlay update tools reject non-object updates", async () => {
    const host = new HeadlessHost(makeEmptyProject());
    const res = await executeTool(
      "update_shape_clip",
      { clipId: "shape-1", updates: null },
      host,
    );
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe("INVALID_PARAMS");
  });
});
