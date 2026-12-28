import "../../../test/install-local-storage-mock";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { createClip, createTrack, getBuiltInEditingTemplates } from "@openreel/core";
import { piEditorLocale, setPiEditorLocale } from "../../../pi/editor-copy-runtime";
import { createEmptyProject } from "../../../stores/project/project-helpers";
import { useProjectStore } from "../../../stores/project-store";
import { useUIStore } from "../../../stores/ui-store";
import { RecipesTab } from "./RecipesTab";

const initialLocale = piEditorLocale();

function showRecipes(type: "video" | "image") {
  setPiEditorLocale("en");
  const project = createEmptyProject("Recipes");
  const track = createTrack(type);
  const clip = createClip("asset", track.id);
  useProjectStore.setState({
    project: {
      ...project,
      timeline: { ...project.timeline, tracks: [{ ...track, clips: [clip] }] },
    },
  });
  useUIStore.getState().select({ type: "clip", id: clip.id, trackId: track.id });
  render(<RecipesTab />);
  return { type: "clip" as const, id: clip.id, trackId: track.id };
}

afterEach(() => {
  cleanup();
  setPiEditorLocale(initialLocale);
  useUIStore.getState().clearSelection();
  useProjectStore.setState({ project: createEmptyProject("Reset") });
});

it.each(["video", "image"] as const)("shows only populated categories and all 43 recipes for %s", (type) => {
  showRecipes(type);
  expect(screen.getAllByRole("checkbox").map((item) => item.textContent)).toEqual([
    "ALL", "Cinema", "Glitch", "Retro", "Social", "Branding", "Color", "Overlay", "Text Effects", "Ads",
  ]);
  expect(screen.getAllByRole("button", { name: "Apply" })).toHaveLength(43);
  for (const { name } of getBuiltInEditingTemplates()) {
    expect(screen.getByText(name)).toBeInTheDocument();
  }
});

it("keeps filters available while searching by name, description or tag", () => {
  showRecipes("video");
  fireEvent.click(screen.getByRole("checkbox", { name: "Branding" }));
  const search = screen.getByRole("textbox", { name: "Search recipes" });
  for (const query of [" LOWER third ", "branded name tag", "branding"]) {
    fireEvent.change(search, { target: { value: query } });
    expect(screen.getByText("Lower Third")).toBeInTheDocument();
  }
  fireEvent.change(search, { target: { value: "Warm Fade" } });
  expect(screen.getByText("No recipes match")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", { name: "Cinema" }));
  expect(screen.getByText("Warm Fade")).toBeInTheDocument();
});

it("tracks selection changes without waiting for a project edit", () => {
  const clip = showRecipes("video");
  act(() => useUIStore.getState().clearSelection());
  expect(screen.getByText("Select a clip first")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  act(() => useUIStore.getState().select(clip));
  expect(screen.getAllByRole("button", { name: "Apply" })).toHaveLength(43);
});
