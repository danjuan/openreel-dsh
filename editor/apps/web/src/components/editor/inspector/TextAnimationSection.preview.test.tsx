import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TEXT_ANIMATION_PRESETS, type TextClip } from "@openreel/core";
import { setPiEditorLocale } from "../../../pi/editor-copy-runtime";
import { inspectorLabel } from "../../../pi/inspector-copy";
import { createEmptyProject } from "../../../stores/project/project-helpers";
import { useEngineStore } from "../../../stores/engine-store";
import { useProjectStore } from "../../../stores/project-store";
import { TextAnimationSection } from "./TextAnimationSection";

const CLIP_ID = "animated-title";

function textClip(): TextClip {
  return {
    id: CLIP_ID,
    trackId: "title-track",
    startTime: 0,
    duration: 5,
    text: "OpenReel",
    style: {
      fontFamily: "Inter",
      fontSize: 72,
      fontWeight: "bold",
      fontStyle: "normal",
      color: "#ffffff",
      textAlign: "center",
      verticalAlign: "middle",
      lineHeight: 1.2,
      letterSpacing: 0,
    },
    transform: {
      position: { x: 0.5, y: 0.5 },
      scale: { x: 1, y: 1 },
      rotation: 0,
      anchor: { x: 0.5, y: 0.5 },
      opacity: 1,
    },
    keyframes: [],
  };
}

describe("TextAnimationSection previews", () => {
  beforeEach(() => {
    const clip = textClip();
    useEngineStore.getState().getTitleEngine()?.loadTextClips([clip]);
    useProjectStore.setState({
      hasOpenProject: true,
      project: {
        ...createEmptyProject("Text animation previews"),
        textClips: [clip],
      },
    });
  });

  afterEach(() => {
    cleanup();
    setPiEditorLocale("zh-CN");
    useEngineStore.getState().getTitleEngine()?.clear();
    useProjectStore.setState({ hasOpenProject: false });
  });

  it("translates every animation name and description without translating authored text or stored IDs", async () => {
    render(<TextAnimationSection clipId={CLIP_ID} />);
    for (const preset of TEXT_ANIMATION_PRESETS) {
      const name = inspectorLabel(preset.name);
      const description = inspectorLabel(preset.description);
      expect(name).toMatch(/\p{Script=Han}/u);
      expect(description).toMatch(/\p{Script=Han}/u);
      expect(screen.getByRole("option", { name })).toHaveValue(preset.id);
      expect(screen.getByText(description)).toBeInTheDocument();
    }
    fireEvent.click(screen.getByText("上浮", { selector: "span" }));
    await waitFor(() => expect(useProjectStore.getState().getTextClip(CLIP_ID)).toMatchObject({
      text: "OpenReel", animation: { preset: "rise" },
    }));
    act(() => setPiEditorLocale("en"));
    expect(screen.getByRole("button", { name: "Preview and apply Rise" })).toHaveAttribute("aria-pressed", "true");
  });

  it("previews every animation and applies the selected look", async () => {
    setPiEditorLocale("en");
    render(<TextAnimationSection clipId={CLIP_ID} />);

    expect(
      screen.getAllByTestId("text-animation-preset-preview"),
    ).toHaveLength(24);
    fireEvent.click(
      screen.getByRole("button", { name: "Preview and apply Rise" }),
    );

    await waitFor(() => {
      expect(
        useEngineStore.getState().getTitleEngine()?.getTextClip(CLIP_ID)
          ?.animation?.preset,
      ).toBe("rise");
    });
    expect(
      screen.getByRole("button", { name: "Preview and apply Rise" }),
    ).toHaveAttribute("aria-pressed", "true");
  });
});
