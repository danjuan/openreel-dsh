import "../../test/install-local-storage-mock";
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Project } from "@openreel/core";
import { createEmptyProject } from "../../stores/project/project-helpers";
import { useProjectStore } from "../../stores/project-store";
import { useUIStore } from "../../stores/ui-store";
import { InspectorPanel } from "./InspectorPanel";

const clipId = "clip-vid";
const trackId = "track-vid";

function seedClip(opts: {
  mediaId: string;
  trackType: "video" | "audio" | "image";
  silent?: boolean;
}): Project {
  const project = createEmptyProject("Inspector Sections Test");
  const mediaType = opts.trackType;
  const seeded: Project = {
    ...project,
    mediaLibrary: {
      items: [
        {
          id: opts.mediaId,
          name: opts.mediaId,
          type: mediaType,
          fileHandle: null,
          blob: null,
          metadata: {
            duration: 10,
            width: mediaType === "audio" ? 0 : 1920,
            height: mediaType === "audio" ? 0 : 1080,
            frameRate: mediaType === "audio" ? 0 : 30,
            codec: mediaType === "audio" ? "aac" : "h264",
            sampleRate: mediaType === "image" || opts.silent ? 0 : 48_000,
            channels: mediaType === "image" || opts.silent ? 0 : 2,
            fileSize: 1,
          },
          thumbnailUrl: null,
          waveformData: null,
        },
      ],
    },
    timeline: {
      ...project.timeline,
      duration: 10,
      tracks: [
        {
          id: trackId,
          type: opts.trackType,
          name: "Track",
          clips: [
            {
              id: clipId,
              mediaId: opts.mediaId,
              trackId,
              startTime: 0,
              duration: 10,
              inPoint: 0,
              outPoint: 10,
              effects: [],
              audioEffects: [],
              transform: {
                position: { x: 0, y: 0 },
                scale: { x: 1, y: 1 },
                rotation: 0,
                anchor: { x: 0.5, y: 0.5 },
                opacity: 1,
              },
              volume: 1,
              keyframes: [],
            },
          ],
          transitions: [],
          locked: false,
          hidden: false,
          muted: false,
          solo: false,
        },
      ],
    },
  };
  useProjectStore.setState({ project: seeded });
  useUIStore.getState().select({ type: "clip", id: clipId, trackId });
  return seeded;
}

describe("InspectorPanel (no tabs, collapsible sections by clip type)", () => {
  afterEach(() => {
    cleanup();
    useUIStore.getState().clearSelection();
    useProjectStore.setState({ project: createEmptyProject("Reset") });
  });

  it("updates the available shortcuts and sections when the selection changes", () => {
    seedClip({ mediaId: "media-vid", trackType: "video" });
    const { container } = render(<InspectorPanel />);
    const shortcuts = () => within(screen.getByRole("group", { name: "片段常用操作" })).getAllByRole("button");
    expect(shortcuts()).toHaveLength(5);
    act(() => { seedClip({ mediaId: "media-img", trackType: "image" }); });
    expect(shortcuts()).toHaveLength(3);
    expect(container.querySelector('[data-section-id="auto-captions"]')).toBeNull();
    act(() => { seedClip({ mediaId: "media-audio", trackType: "audio" }); });
    expect(shortcuts()).toHaveLength(1);
    expect(shortcuts()[0]).toHaveAccessibleName("字幕");
    expect(container.querySelector('[data-section-id="transform"]')).toBeNull();
  });

  it("renders collapsible sections, not a tab bar", () => {
    seedClip({ mediaId: "media-vid", trackType: "video" });
    const { container } = render(<InspectorPanel />);
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(
      container.querySelector('[data-section-id="transform"]'),
    ).not.toBeNull();
  });

  it("the Transform section is a collapsible with a toggle header", () => {
    seedClip({ mediaId: "media-vid", trackType: "video" });
    const { container } = render(<InspectorPanel />);
    const transformSection = container.querySelector<HTMLDivElement>(
      '[data-section-id="transform"]',
    );
    expect(transformSection).not.toBeNull();
    expect(transformSection?.querySelector("button")).not.toBeNull();
    expect(transformSection?.textContent).toContain("Transform");
  });

  it("a video clip renders the Transform section", () => {
    seedClip({ mediaId: "media-vid", trackType: "video" });
    const { container } = render(<InspectorPanel />);
    expect(
      container.querySelector('[data-section-id="transform"]'),
    ).not.toBeNull();
  });

  it("an audio clip does NOT render the Transform section", () => {
    seedClip({ mediaId: "media-audio", trackType: "audio" });
    const { container } = render(<InspectorPanel />);
    expect(
      container.querySelector('[data-section-id="transform"]'),
    ).toBeNull();
  });

  it("shows per-clip volume and fade controls for audio media", () => {
    seedClip({ mediaId: "media-audio", trackType: "audio" });
    const { container } = render(<InspectorPanel />);

    expect(container.querySelector('[data-section-id="clip-audio"]')).not.toBeNull();
    expect(screen.getByText("Volume")).toBeTruthy();
    expect(screen.getByText("Fade in")).toBeTruthy();
    expect(screen.getByText("Fade out")).toBeTruthy();
  });

  it.each(["audio", "video"] as const)("offers cloud captions alongside local subtitle import for %s", async (trackType) => {
    seedClip({ mediaId: "spoken", trackType });
    const { container } = render(<InspectorPanel />);
    const controls = within(screen.getByRole("group", { name: "片段常用操作" }));
    expect(controls.queryByRole("button", { name: "检测静音" })).toBeNull();
    expect(container.querySelector('[data-section-id="auto-cut-silence"]')).toBeNull();
    const captions = container.querySelector<HTMLElement>('[data-section-id="auto-captions"]');
    if (!captions) throw new Error("Missing captions section");
    captions.scrollIntoView = () => {};
    const toggle = within(captions).getByRole("button", { expanded: false });
    expect(within(captions).queryByRole("button", { name: "Import SRT / VTT as Text" })).toBeNull();
    fireEvent.click(controls.getByRole("button", { name: "字幕" }));
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(await within(captions).findByRole("button", { name: "Import SRT / VTT as Text" })).toBeEnabled();
    expect(within(captions).getByRole("button", { name: "云端自动字幕" })).toBeEnabled();
    expect(screen.queryByRole("textbox", { name: "字幕服务地址" })).toBeNull();
  });

  it.each([
    ["video", false, true, true],
    ["video", true, true, false],
    ["image", true, true, false],
    ["audio", false, false, true],
  ] as const)("groups quick actions by capability for %s (silent=%s)", async (trackType, silent, color, audio) => {
    seedClip({ mediaId: "sample", trackType, silent });
    const { container } = render(<InspectorPanel />);
    for (const [id, name, visible] of [
      ["background-noise-removal", "Quick Dialogue Cleanup", audio],
      ["color-grading", "Auto-Color", color],
      ["auto-captions", "Import SRT / VTT as Text", trackType !== "image"],
    ] as const) {
      const section = container.querySelector<HTMLElement>(`[data-section-id="${id}"]`);
      if (!visible) {
        expect(section).toBeNull();
        continue;
      }
      if (!section) throw new Error(`Missing section ${id}`);
      fireEvent.click(within(section).getByRole("button", { expanded: false }));
      expect(await within(section).findByRole("button", { name })).toBeEnabled();
    }
  });

  it("an image clip renders the Transform section", () => {
    seedClip({ mediaId: "media-img", trackType: "image" });
    const { container } = render(<InspectorPanel />);
    expect(
      container.querySelector('[data-section-id="transform"]'),
    ).not.toBeNull();
  });
});
