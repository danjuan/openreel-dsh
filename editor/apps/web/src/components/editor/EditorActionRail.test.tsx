import "../../test/install-local-storage-mock";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useThemeStore } from "../../stores/theme-store";
import { useUIStore } from "../../stores/ui-store";
import { piEditorLabel } from "../../pi/editor-copy";
import { SpotlightTour, stopTour } from "./tour";
import { EditorActionRail } from "./EditorActionRail";

describe("EditorActionRail", () => {
  beforeEach(() => {
    useThemeStore.getState().setMode("light");
  });

  afterEach(() => {
    cleanup();
    stopTour();
    vi.useRealTimers();
  });

  it("opens the editor tour only on request, and retains action history", () => {
    vi.useFakeTimers();
    render(<><EditorActionRail /><SpotlightTour /></>);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.queryByText("Welcome to OpenReel")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Find editing tools|搜索剪辑工具|Tasks|任务/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: piEditorLabel("Editor tour") }));
    expect(screen.getByText("Welcome to OpenReel")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByText("Media and Creative Tools")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByText("Media and Creative Tools")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Action history" }));
    expect(useUIStore.getState().activeModal).toBe("history");
    act(() => useUIStore.getState().closeModal());
  });

  it("exposes theme switching as a visible rail action", () => {
    render(<EditorActionRail />);

    fireEvent.click(
      screen.getByRole("button", {
        name: "Theme: Light. Switch to Dark",
      }),
    );

    expect(useThemeStore.getState().mode).toBe("dark");
    expect(
      screen.getByRole("button", {
        name: "Theme: Dark. Switch to System",
      }),
    ).toBeInTheDocument();
  });

  it("keeps editing controls when loading preferences with retired standalone panels", async () => {
    const key = "openreel-ui-preferences";
    localStorage.setItem(key, JSON.stringify({
      version: 2,
      state: { panels: {
        mediaLibrary: { visible: false, width: 345 },
        audioMixer: { visible: true, width: 300 },
        agentChat: { visible: true, width: 380 },
      } },
    }));
    await useUIStore.persist.rehydrate();
    expect(useUIStore.getState().panels).not.toHaveProperty("audioMixer");
    expect(useUIStore.getState().panels).not.toHaveProperty("agentChat");
    expect(useUIStore.getState().panels.mediaLibrary).toEqual({ visible: false, width: 345 });
    localStorage.removeItem(key);

    render(<EditorActionRail />);

    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Keyframe editor" })).toBeInTheDocument();
    expect(screen.queryByRole("button", {
      name: /Audio mixer|AI Editor chat|Back to home|Create Motion Scene/,
    })).not.toBeInTheDocument();
  });
});
