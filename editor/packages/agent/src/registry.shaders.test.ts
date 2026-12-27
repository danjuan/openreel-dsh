import { describe, it, expect } from "vitest";
import { HeadlessHost } from "./headless-host";
import { executeTool } from "./executor";
import { makeEmptyProject } from "./test-fixtures";

interface ShaderParamInfo {
  readonly name: string;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly default: number;
  readonly step: number;
}

interface ShaderInfo {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly params: readonly ShaderParamInfo[];
}

interface ListShadersData {
  readonly fills?: readonly ShaderInfo[];
  readonly effects?: readonly ShaderInfo[];
}

function asData(value: unknown): ListShadersData {
  if (!value || typeof value !== "object") {
    throw new Error("Expected shader list data");
  }
  return value as ListShadersData;
}

function assertParamShape(param: ShaderParamInfo): void {
  expect(typeof param.name).toBe("string");
  expect(typeof param.label).toBe("string");
  expect(typeof param.min).toBe("number");
  expect(typeof param.max).toBe("number");
  expect(typeof param.default).toBe("number");
  expect(typeof param.step).toBe("number");
}

describe("list_motion_shaders", () => {
  it("returns fill and effect shaders with full param descriptors", async () => {
    const host = new HeadlessHost(makeEmptyProject());
    const res = await executeTool("list_motion_shaders", {}, host);
    expect(res.ok).toBe(true);
    const data = asData(res.data);

    const liquidMetal = data.fills?.find((fill) => fill.id === "liquid-metal");
    expect(liquidMetal).toBeDefined();
    expect(liquidMetal!.params.length).toBeGreaterThan(0);
    liquidMetal!.params.forEach(assertParamShape);

    const pixelate = data.effects?.find((effect) => effect.id === "pixelate");
    expect(pixelate).toBeDefined();
    pixelate!.params.forEach(assertParamShape);
  });

  it("filters by category='fill'", async () => {
    const host = new HeadlessHost(makeEmptyProject());
    const res = await executeTool("list_motion_shaders", { category: "fill" }, host);
    expect(res.ok).toBe(true);
    const data = asData(res.data);
    expect(data.fills).toBeDefined();
    expect(data.effects).toBeUndefined();
    expect(data.fills!.every((fill) => fill.category === "fill")).toBe(true);
  });

  it("filters by category='effect'", async () => {
    const host = new HeadlessHost(makeEmptyProject());
    const res = await executeTool("list_motion_shaders", { category: "effect" }, host);
    expect(res.ok).toBe(true);
    const data = asData(res.data);
    expect(data.effects).toBeDefined();
    expect(data.fills).toBeUndefined();
    expect(data.effects!.every((effect) => effect.category === "effect")).toBe(true);
  });
});





