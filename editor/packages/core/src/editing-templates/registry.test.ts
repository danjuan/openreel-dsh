import { expect, it } from "vitest";
import { getBuiltInEditingTemplate, getBuiltInEditingTemplates } from "./registry";
import { resolveEditingTemplate } from "./resolver";

it("keeps all 43 clip recipes independently of whole-project templates", () => {
  const ids = getBuiltInEditingTemplates().map((entry) => entry.id);
  expect(ids).toHaveLength(43);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids).toContain("branding-lower-third");
});

it("uses a neutral watermark for new clips without replacing saved text", () => {
  const watermark = getBuiltInEditingTemplate("branding-watermark-drift")!;
  const context = { clip: { id: "clip", startTime: 1, duration: 5 } };
  const defaultOverlay = resolveEditingTemplate(watermark, context).overlays[0];
  expect(defaultOverlay).toMatchObject({ type: "text", content: { text: "@yourname" } });
  for (const saved of ["@openreel", "我的工作室"]) {
    const applied = resolveEditingTemplate(watermark, context, { watermarkText: saved });
    expect(applied.overlays[0]).toMatchObject({ content: { text: saved } });
  }
});
