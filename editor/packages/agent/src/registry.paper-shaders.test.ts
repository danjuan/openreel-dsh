import { describe, it, expect } from "vitest";
import { HeadlessHost } from "./headless-host";
import { executeTool } from "./executor";
import { makeEmptyProject } from "./test-fixtures";

interface ShaderInfo {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly collection: string | null;
  readonly params: readonly { readonly name: string; readonly type?: string }[];
}

interface ListShadersData {
  readonly fills?: readonly ShaderInfo[];
  readonly effects?: readonly ShaderInfo[];
  readonly text?: readonly ShaderInfo[];
}

function asListData(value: unknown): ListShadersData {
  if (!value || typeof value !== "object") {
    throw new Error("Expected shader list data");
  }
  return value as ListShadersData;
}





describe("list_motion_shaders (Paper collection)", () => {
  it("returns paper fill defs carrying the Paper collection field", async () => {
    const host = new HeadlessHost(makeEmptyProject());
    const res = await executeTool("list_motion_shaders", {}, host);
    expect(res.ok).toBe(true);
    const data = asListData(res.data);

    const mesh = data.fills?.find((fill) => fill.id === "paper-mesh-gradient");
    expect(mesh).toBeDefined();
    expect(mesh!.category).toBe("fill");
    expect(mesh!.collection).toBe("Paper");

    const halftone = data.effects?.find((effect) => effect.id === "paper-halftone-dots");
    expect(halftone).toBeDefined();
    expect(halftone!.collection).toBe("Paper");
  });

  it("filters to only the Paper collection with collection='Paper'", async () => {
    const host = new HeadlessHost(makeEmptyProject());
    const res = await executeTool("list_motion_shaders", { collection: "Paper" }, host);
    expect(res.ok).toBe(true);
    const data = asListData(res.data);

    const allReturned = [
      ...(data.fills ?? []),
      ...(data.effects ?? []),
      ...(data.text ?? []),
    ];
    expect(allReturned.length).toBeGreaterThan(0);
    expect(allReturned.every((entry) => entry.collection === "Paper")).toBe(true);
    expect(data.fills?.some((fill) => fill.id === "liquid-metal")).toBeFalsy();
    expect(data.fills?.some((fill) => fill.id === "paper-mesh-gradient")).toBe(true);
  });

  it("returns an empty list (not an error) for an unknown collection", async () => {
    const host = new HeadlessHost(makeEmptyProject());
    const res = await executeTool(
      "list_motion_shaders",
      { collection: "Nonexistent" },
      host,
    );
    expect(res.ok).toBe(true);
    const data = asListData(res.data);
    expect(data.fills ?? []).toEqual([]);
    expect(data.effects ?? []).toEqual([]);
    expect(data.text ?? []).toEqual([]);
  });

  it("combines category and collection filters", async () => {
    const host = new HeadlessHost(makeEmptyProject());
    const res = await executeTool(
      "list_motion_shaders",
      { category: "fill", collection: "Paper" },
      host,
    );
    expect(res.ok).toBe(true);
    const data = asListData(res.data);
    expect(data.effects).toBeUndefined();
    expect(data.text).toBeUndefined();
    expect(data.fills!.length).toBeGreaterThan(0);
    expect(
      data.fills!.every((fill) => fill.category === "fill" && fill.collection === "Paper"),
    ).toBe(true);
  });
});
