import "../../test/install-local-storage-mock";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useThemeStore } from "../../stores/theme-store";
import { useUIStore } from "../../stores/ui-store";
import { EditorActionRail } from "./EditorActionRail";

describe("EditorActionRail", () => {
  beforeEach(() => {
    useThemeStore.getState().setMode("light");
  });

  afterEach(() => cleanup());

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
