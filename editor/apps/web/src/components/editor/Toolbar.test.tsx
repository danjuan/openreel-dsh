import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useProjectStore } from "../../stores/project-store";
import { createEmptyProject } from "../../stores/project/project-helpers";
import { Toolbar } from "./Toolbar";

const runner = vi.hoisted(() => ({
  state: { isExporting: false, progress: 0, phase: "" },
  runExport: vi.fn(),
  showSavePicker: vi.fn(async () => ({})),
  beginExport: vi.fn(),
  finishExportSoon: vi.fn(),
  failExport: vi.fn(),
}));

vi.mock("../../services/export-runner", async importOriginal => ({
  ...await importOriginal<typeof import("../../services/export-runner")>(),
  useExportRunner: () => runner,
}));

vi.mock("@openreel/core", async importOriginal => ({
  ...await importOriginal<typeof import("@openreel/core")>(),
  getDeviceProfile: vi.fn(() => new Promise<never>(() => undefined)),
}));

function renderPortrait(duration: number) {
  const project = createEmptyProject("Portrait", { width: 2160, height: 3840, frameRate: 60 });
  useProjectStore.setState({ project: { ...project, timeline: { ...project.timeline, duration } } });
  render(<Toolbar draft={{
    busy: false, revision: 1, dirty: false, pickFiles: vi.fn(), save: vi.fn(), reload: vi.fn(),
  }} />);
  return screen.getByRole("button", { name: "Export" });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("keeps one-click MP4 export when the project needs no browser adjustment", async () => {
  const button = renderPortrait(120);
  expect(button).toHaveAttribute("title", "2160×3840 · 60 帧/秒");
  fireEvent.click(button);
  await waitFor(() => expect(runner.runExport).toHaveBeenCalledWith(
    expect.objectContaining({ width: 2160, height: 3840, frameRate: 60, bitrate: 12000 }),
    "mp4", expect.anything(),
  ));
});

it("shows final dimensions before opening a file and sends the selected portrait settings", async () => {
  const button = renderPortrait(121);
  expect(button.title).toContain("1080×1920 · 30 帧/秒");
  expect(button.title).toContain("120 秒");
  fireEvent.click(button);
  const item = await screen.findByRole("menuitem", { name: /1080p 60fps/ });
  expect(item).toHaveTextContent("1080×1920 · 30 帧/秒");
  expect(item).toHaveTextContent("120 秒");
  expect(runner.beginExport).not.toHaveBeenCalled();
  expect(runner.showSavePicker).not.toHaveBeenCalled();
  fireEvent.click(item);
  await waitFor(() => expect(runner.runExport).toHaveBeenCalledWith(
    expect.objectContaining({ width: 1080, height: 1920, frameRate: 30, bitrate: 25000 }),
    "mp4", expect.anything(),
  ));
});
