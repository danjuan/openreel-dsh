import { describe, it, expect } from "vitest";
import {
  listTools,
  toAnthropicTools,
  toOpenAITools,
  toMcpTools,
  toCapabilityDoc,
  getTool,
} from "./registry";

describe("tool registry", () => {
  it("has unique tool names", () => {
    const names = listTools().map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBeGreaterThanOrEqual(40);
  });

  it("every tool has an object input schema", () => {
    for (const t of listTools()) {
      expect(t.inputSchema.type).toBe("object");
      expect(typeof t.description).toBe("string");
      expect(t.description.length).toBeGreaterThan(0);
    }
  });

  it("read tools are read-only and never destructive", () => {
    for (const t of listTools()) {
      if (t.domain === "read") {
        expect(t.readOnly).toBe(true);
        expect(t.destructive).toBe(false);
      }
    }
  });

  it("exposes short-drama editing domains and omits retired operations", () => {
    for (const name of ["get_capabilities", "duplicate_track", "add_subtitle", "add_transition", "add_motion_keyframe"]) {
      expect(getTool(name)).toBeDefined();
    }
    for (const name of ["execute_action", "get_creation_capabilities", "inspect_3d_model", "rig_humanoid_model", "delete_media"]) {
      expect(getTool(name)).toBeUndefined();
    }
  });

  it("projects to all three provider formats with matching names", () => {
    const base = listTools().map((t) => t.name).sort();
    expect(toAnthropicTools().map((t) => t.name).sort()).toEqual(base);
    expect(toOpenAITools().map((t) => t.function.name).sort()).toEqual(base);
    expect(toMcpTools().map((t) => t.name).sort()).toEqual(base);
  });

  it("generates a capability doc", () => {
    const doc = toCapabilityDoc();
    expect(doc).toContain("OpenReel Agent Tools");
    expect(doc).toContain("add_subtitle");
    expect(doc).not.toContain("execute_action");
  });
});
