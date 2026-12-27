import "../../../test/install-local-storage-mock";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Clip, Track } from "@openreel/core";
import { setPiEditorLocale } from "../../../pi/editor-copy-runtime";
import { createEmptyProject } from "../../../stores/project/project-helpers";
import { useProjectStore } from "../../../stores/project-store";
import { EffectsPanel, TRANSITION_DRAG_MIME, TransitionsPanel } from "../panels/EffectsTransitionsPanel";
import { TrackHeader } from "../timeline/TrackHeader";
import { FilterPresetsPanel } from "./FilterPresetsPanel";
import { KeyframesSection } from "./KeyframesSection";
import { PiPSection } from "./PiPSection";
import { VideoEffectsSection } from "./VideoEffectsSection";

vi.mock("../../../pi/environment", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../pi/environment")>(),
  isPiEmbedded: true,
}));

const track: Track = {
  id: "author-track", type: "video", name: "Top Left", clips: [],
  transitions: [], locked: false, hidden: false, muted: false, solo: false,
};

afterEach(() => {
  cleanup();
  setPiEditorLocale("zh-CN");
  useProjectStore.setState({ hasOpenProject: false, project: createEmptyProject("Reset") });
});

it("updates tool presets when the host language changes and leaves an authored track name intact", () => {
  render(<>
    <PiPSection clipId="video" />
    <FilterPresetsPanel clipId="video" />
    <TrackHeader track={track} index={0} onDragStart={vi.fn()} onDragOver={vi.fn()} onDrop={vi.fn()} onDragEnd={vi.fn()} />
  </>);

  expect(screen.getByRole("button", { name: "左上角" })).toBeInTheDocument();
  expect(screen.getByText("青橙色调")).toBeInTheDocument();
  expect(screen.getByText("经典好莱坞调色")).toBeInTheDocument();
  expect(screen.getByText("Top Left")).toBeInTheDocument();

  act(() => setPiEditorLocale("en"));
  expect(screen.getByRole("button", { name: "Top Left" })).toBeInTheDocument();
  expect(screen.getByText("Teal & Orange")).toBeInTheDocument();
  expect(screen.getByText("Classic Hollywood color grade")).toBeInTheDocument();
  expect(screen.queryByText("青橙色调")).not.toBeInTheDocument();
});

it("finds built-in effects by the visible Chinese name while retaining the effect ID", () => {
  render(<EffectsPanel />);

  const name = screen.getByRole("textbox");
  fireEvent.change(name, { target: { value: "亮度" } });
  const card = screen.getByRole("button", { name: /^亮度\./ });
  expect(card.querySelector('[data-effect-preview="brightness"]')).not.toBeNull();
  expect(screen.queryByText("对比度")).not.toBeInTheDocument();

  act(() => setPiEditorLocale("en"));
  expect(screen.queryByRole("button", { name: /^Brightness\./ })).not.toBeInTheDocument();
  fireEvent.change(name, { target: { value: "brightness" } });
  expect(screen.getByRole("button", { name: /^Brightness\./ })).toBeInTheDocument();
});

it("localizes transition groups and count buttons while retaining the active group", () => {
  render(<TransitionsPanel />);

  for (const [group, count] of [["叠化", 6], ["擦除", 15], ["移动", 21]] as const) {
    expect(screen.getByRole("heading", { name: group })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: `${group} ${count}` })).toBeInTheDocument();
  }

  fireEvent.click(screen.getByRole("button", { name: "擦除 15" }));
  expect(screen.getByRole("heading", { name: "擦除" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "移动" })).not.toBeInTheDocument();

  act(() => setPiEditorLocale("en"));
  expect(screen.getByRole("button", { name: "Wipes 15" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("heading", { name: "Wipes" })).toBeInTheDocument();
});

it("localizes transition directions without translating the parameters applied to a clip", () => {
  render(<TransitionsPanel />);

  for (const description of [
    "沿左方向揭开画面",
    "将下一片段向上滑入",
    "向水平翻转画面，如同翻动卡片",
    "从中线向外揭开下一画面",
    "将前一段画面向右翻折",
    "两段画面一起向下移动",
    "带运动模糊的甩镜向上",
  ]) expect(screen.getAllByText(description).length).toBeGreaterThan(0);

  const setData = vi.fn();
  fireEvent.dragStart(screen.getByRole("button", { name: /^向左擦除\./ }), {
    dataTransfer: { setData },
  });
  expect(setData).toHaveBeenCalledWith(TRANSITION_DRAG_MIME, JSON.stringify({
    transitionType: "wipe", transitionParams: { direction: "left", softness: 0 },
  }));

  fireEvent.change(screen.getByRole("textbox"), { target: { value: "左方向" } });
  expect(screen.getByText("沿左方向揭开画面")).toBeInTheDocument();
  expect(screen.queryByText("沿右方向揭开画面")).not.toBeInTheDocument();

  act(() => setPiEditorLocale("en"));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Directional left" } });
  expect(screen.getByText("Directional left reveal")).toBeInTheDocument();
});

it("translates applied effects and keyframe controls without changing their saved IDs", () => {
  const original = createEmptyProject("Inspector locale");
  const clip: Clip = {
    id: "video", mediaId: "source", trackId: track.id,
    startTime: 0, duration: 5, inPoint: 0, outPoint: 5,
    effects: [{ id: "effect", type: "brightness", enabled: true, params: { value: 1 } }],
    audioEffects: [], volume: 1, keyframes: [],
    transform: {
      position: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0,
      anchor: { x: 0.5, y: 0.5 }, opacity: 1,
    },
  };
  useProjectStore.setState({
    hasOpenProject: true,
    project: { ...original, timeline: { ...original.timeline, tracks: [{ ...track, clips: [clip] }] } },
  });
  render(<><VideoEffectsSection clipId={clip.id} /><KeyframesSection clipId={clip.id} /></>);

  expect(screen.getByRole("button", { name: "亮度" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "选择属性" }));
  fireEvent.click(screen.getByRole("button", { name: "Select X 轴位置" }));
  fireEvent.click(screen.getByRole("button", { name: /Add Keyframe at/ }));
  expect(screen.getByRole("button", { name: "线性" })).toBeInTheDocument();

  act(() => setPiEditorLocale("en"));
  expect(screen.getByRole("button", { name: "Brightness" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Linear" })).toBeInTheDocument();
  expect(useProjectStore.getState().getClip(clip.id)).toMatchObject({
    effects: [{ id: "effect", type: "brightness" }],
    keyframes: [{ property: "position.x", easing: "linear" }],
  });
});
