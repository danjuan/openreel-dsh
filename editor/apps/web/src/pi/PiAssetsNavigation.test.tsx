import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PiAssetsNavigation, type AssetsTab } from "./PiAssetsNavigation";

const tabs = [
  ["media", "Media"],
  ["text", "Text"],
  ["graphics", "Graphics"],
  ["effects", "Effects"],
  ["transitions", "Transitions"],
  ["recipes", "Recipes"],
] as const satisfies readonly (readonly [AssetsTab, string])[];

function renderAt(width: number, activeTab: AssetsTab) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, width, 40));
  const onSelect = vi.fn();
  render(<PiAssetsNavigation
    tabs={tabs.map(([value, label]) => ({ value, label }))}
    activeTab={activeTab}
    onSelect={onSelect}
  />);
  return onSelect;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("keeps the current category selected in More just below the wide threshold", () => {
  renderAt(299, "transitions");
  expect(screen.getAllByRole("button").map((button) => button.textContent))
    .toEqual(["素材", "文字", "特效", "更多"]);
  const more = screen.getByRole("button", { name: "更多素材分类" });
  expect(more.closest("[data-current]")).toHaveAttribute("data-current", "true");
});

it("puts the five primary categories in order at 300 pixels and supports direct selection", () => {
  const onSelect = renderAt(300, "transitions");
  expect(screen.getAllByRole("button").map((button) => button.textContent))
    .toEqual(["素材", "文字", "图形", "特效", "转场", "更多"]);
  expect(screen.getByRole("button", { name: "转场" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "文字" }));
  expect(onSelect).toHaveBeenCalledWith("text");
});

it.each([
  [299, ["图形", "转场", "剪辑方案"]],
  [300, ["剪辑方案"]],
] as const)("keeps clip presets available in More at %i pixels", async (width, labels) => {
  const onSelect = renderAt(width, "media");
  fireEvent.keyDown(screen.getByRole("button", { name: "更多素材分类" }), { key: "Enter" });
  expect((await screen.findAllByRole("menuitem")).map(item => item.textContent)).toEqual(labels);
  fireEvent.click(screen.getByRole("menuitem", { name: "剪辑方案" }));
  expect(onSelect).toHaveBeenCalledWith("recipes");
});
