import { cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useKeyboardShortcuts } from "../../hooks/useKeyboardShortcuts";
import { ProjectSwitcher } from "./ProjectSwitcher";

const harness = vi.hoisted(() => ({
  embedded: true,
  forceSave: vi.fn(async () => {}),
  reloadDraft: vi.fn(async () => {}),
  newProject: vi.fn(),
  recover: vi.fn(),
  rename: vi.fn(async () => {}),
  initialize: vi.fn(async () => {}),
  checkForRecovery: vi.fn(async () => []),
}));

vi.mock("../../pi/environment", () => ({
  get isPiEmbedded() {
    return harness.embedded;
  },
  reloadPiDraft: harness.reloadDraft,
}));

vi.mock("../../stores/project-store", () => ({
  useProjectStore: () => ({
    project: { id: "a", name: "Test project", settings: { frameRate: 30 }, timeline: { tracks: [], markers: [] } },
    forceSave: harness.forceSave,
    createNewProject: harness.newProject,
    recoverFromAutoSave: harness.recover,
    renameProject: harness.rename,
  }),
}));

vi.mock("../../services/auto-save", () => ({
  autoSaveManager: {
    initialize: harness.initialize,
    checkForRecovery: harness.checkForRecovery,
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  harness.embedded = true;
});

afterEach(cleanup);

describe("project menu", () => {
  it("saves and reloads the Pi draft from the existing project menu", () => {
    render(<ProjectSwitcher />);

    fireEvent.click(screen.getByRole("button", { name: "Test project" }));
    expect(screen.queryByRole("button", { name: "New Project" })).toBeNull();
    expect(harness.initialize).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(harness.forceSave).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "Test project" }));
    expect(screen.getByRole("button", { name: "Rename project" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reload saved draft" }));
    expect(harness.reloadDraft).toHaveBeenCalledOnce();
  });

  it("leaves the standalone project actions in place", async () => {
    harness.embedded = false;
    render(<ProjectSwitcher />);

    fireEvent.click(screen.getByRole("button", { name: "Test project" }));
    expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New Project" }));
    expect(harness.newProject).toHaveBeenCalledOnce();
    renderHook(() => useKeyboardShortcuts());
    fireEvent.keyDown(window, { key: "s", metaKey: true });
    expect(harness.forceSave).not.toHaveBeenCalled();
    await waitFor(() => expect(harness.checkForRecovery).toHaveBeenCalledOnce());
  });

  it("uses the existing save shortcut for the Pi draft", () => {
    renderHook(() => useKeyboardShortcuts());

    fireEvent.keyDown(window, { key: "s", metaKey: true });
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });

    expect(harness.forceSave).toHaveBeenCalledTimes(2);
  });
});
