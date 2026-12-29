import "../../../test/install-local-storage-mock";
import { ColorGradingEngine, createTrack } from "@openreel/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { disposeEffectsBridge, getEffectsBridgeAsync } from "../../../bridges/effects-bridge";
import { createEmptyProject } from "../../../stores/project/project-helpers";
import { useProjectStore } from "../../../stores/project-store";
import { ShapeSection } from "./ShapeSection";
import { SVGSection } from "./SVGSection";

const store = useProjectStore.getState;
const opacity = () => screen.getByRole("button", { name: "Edit Opacity value" });

beforeAll(async () => {
  // Keep the real graphics engine. jsdom has no WebGL for the unrelated color controls.
  vi.spyOn(ColorGradingEngine.prototype, "initialize").mockImplementation(() => {});
  await getEffectsBridgeAsync();
});
afterAll(() => {
  disposeEffectsBridge();
  vi.restoreAllMocks();
});
beforeEach(() => {
  const project = createEmptyProject("Transparent overlays");
  project.timeline.tracks.push({ ...createTrack("video"), mode: "standard", id: "art" });
  store().loadProject(project);
});
afterEach(cleanup);

it("shows 0% fill and preserves transparent fill and stroke when editing other shape properties", () => {
  const { id } = store().createShapeClip("art", 0, "rectangle", 3, {
    fill: { type: "solid", color: "#ffffff", opacity: 0 },
    stroke: { color: "#000000", opacity: 0, width: 0 },
  })!;
  render(<ShapeSection clipId={id} />);
  expect(opacity()).toHaveTextContent(/^0%$/);
  fireEvent.click(screen.getByRole("radio", { name: "Shader" }));
  fireEvent.click(screen.getByRole("button", { name: "- - -" }));
  expect(store().getFullProject().shapeClips?.[0].style).toMatchObject({
    fill: { type: "shader", opacity: 0 },
    stroke: { dashArray: [5, 5], opacity: 0, width: 0 },
  });
  expect(opacity()).toHaveTextContent(/^0%$/);
});

it("shows the saved zero tint opacity of an SVG and allows the user to change it again", () => {
  const { id } = store().importSVG(
    '<svg viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg"><path d="M0 0H10V10Z"/></svg>', "art", 0, 3,
  )!;
  store().updateSVGClip(id, { colorStyle: { colorMode: "tint", tintColor: "#00ff00", tintOpacity: 0 } });
  render(<SVGSection clipId={id} />);
  expect(opacity()).toHaveTextContent(/^0%$/);
  fireEvent.click(opacity());
  const field = screen.getByRole("textbox", { name: "Opacity value" });
  fireEvent.change(field, { target: { value: "40%" } });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(store().getFullProject().svgClips?.[0].colorStyle).toMatchObject({ tintOpacity: 0.4 });
  expect(opacity()).toHaveTextContent(/^40%$/);
});
