import "../../test/install-local-storage-mock";
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useKeyboardShortcuts } from "../../hooks/useKeyboardShortcuts";
import { registerPiDraftActions } from "../../pi/environment";
import { piEditorLocale, setPiEditorLocale } from "../../pi/editor-copy-runtime";
import { createEmptyProject } from "../../stores/project/project-helpers";
import { useProjectStore } from "../../stores/project-store";
import { AssetsPanel } from "./AssetsPanel";
import { DraftMenu } from "./ProjectSwitcher";
import { Toolbar } from "./Toolbar";

describe("draft toolbar", () => {
  const initialLocale = piEditorLocale();
  const draft = {
    busy: false,
    dirty: true,
    revision: 1,
    reload: vi.fn(),
    save: vi.fn(async () => {}),
    pickFiles: vi.fn(),
  };
  const dropFiles = vi.fn(async () => []);
  let unregister: () => void;

  beforeEach(() => {
    setPiEditorLocale("en");
    vi.clearAllMocks();
    unregister = registerPiDraftActions({
      save: draft.save,
      dropFiles,
      replaceMedia: vi.fn(),
      separateAudio: vi.fn(),
      cloudCaptions: vi.fn(),
    });
    useProjectStore.setState({ project: createEmptyProject("Test project") });
  });

  afterEach(() => {
    setPiEditorLocale(initialLocale);
    cleanup();
    unregister();
  });

  it("offers one import and save action and still accepts drops on empty media", () => {
    const { container } = render(<><Toolbar draft={draft} /><AssetsPanel /></>);
    expect(screen.getByRole("status")).toHaveTextContent("v1");
    fireEvent.click(screen.getByRole("button", { name: /^Import media$/i }));
    expect(draft.pickFiles).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(draft.save).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
    // The separate caption picker must never take over ordinary media imports.
    const inputs = container.querySelectorAll('input[type="file"]');
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toHaveAttribute("aria-label", "Project caption file");
    expect(inputs[0]).toHaveAttribute("accept", ".srt,.vtt,text/srt,text/vtt,text/plain");
    const file = new File(["video"], "shot.mp4", { type: "video/mp4" });
    fireEvent.drop(container.querySelector("[data-pi-media-dropzone]")!, { dataTransfer: { files: [file] } });
    expect(dropFiles).toHaveBeenCalledWith([file]);
  });

  it("disables saved or busy actions without hiding them", () => {
    const { rerender } = render(<Toolbar draft={{ ...draft, dirty: false }} />);
    expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Import media" })).toBeEnabled();
    rerender(<Toolbar draft={{ ...draft, busy: true }} />);
    expect(screen.getByRole("banner")).toHaveAttribute("aria-busy", "true");
    for (const name of ["Test project", "Import media", "Save draft", "Export", "Export options"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
    }
  });

  it("offers rename, canvas background and reload under the draft name", async () => {
    render(<DraftMenu disabled={false} reload={draft.reload} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "Test project" }), { key: "Enter" });
    expect(await screen.findAllByRole("menuitem")).toHaveLength(3);
    expect(screen.getByRole("menuitem", { name: "Rename project" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Canvas background" })).toBeVisible();
    fireEvent.click(screen.getByRole("menuitem", { name: "Reload saved draft" }));
    expect(draft.reload).toHaveBeenCalledOnce();
  });

  it("trims draft names and leaves the existing name intact on cancel", async () => {
    render(<DraftMenu disabled={false} reload={draft.reload} />);
    const open = async () => {
      fireEvent.keyDown(screen.getByRole("button", { name: "Test project" }), { key: "Enter" });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Rename project" }));
      return screen.findByRole("textbox", { name: "Project name" });
    };
    fireEvent.change(await open(), { target: { value: "Discard" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    const field = await open();
    expect(field).toHaveValue("Test project");
    fireEvent.change(field, { target: { value: "  " } });
    expect(screen.getByRole("button", { name: "Save project name" })).toBeDisabled();
    fireEvent.change(field, { target: { value: "  Cut 2  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save project name" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Cut 2" })).toBeEnabled());
  });

  it("saves the active draft with Cmd or Ctrl + S while the editor is ready", () => {
    const { rerender } = renderHook((enabled) => useKeyboardShortcuts(enabled), { initialProps: true });
    fireEvent.keyDown(window, { key: "s", metaKey: true });
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(draft.save).toHaveBeenCalledTimes(2);
    rerender(false);
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(draft.save).toHaveBeenCalledTimes(2);
  });
});
