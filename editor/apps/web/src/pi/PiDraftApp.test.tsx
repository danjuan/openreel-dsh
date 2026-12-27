import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PiDraftApp } from "./PiDraftApp";
import type { PiBridge } from "./pi-draft";
import type { EditorTaskAction } from "../components/editor/EditorActionRail";

vi.mock("../components/editor/EditorInterface", () => ({
  EditorInterface: ({ taskAction }: { taskAction?: EditorTaskAction }) => (
    <>
      <button ref={taskAction?.ref} onClick={taskAction?.open} type="button" aria-label="Tasks">
        {taskAction?.activity && <span data-testid="task-activity" />}
      </button>
      <div data-testid="timeline" />
    </>
  ),
}));
vi.mock("../stores/engine-store", () => ({
  useEngineStore: { getState: () => ({
    initialized: true,
    getTitleEngine: () => null,
    getGraphicsEngine: () => null,
  }) },
}));

const local = { sessionId: "local-session", projectPath: "/local", activeTurn: null };
const other = { sessionId: "other-session", projectPath: "/other", activeTurn: null };
const emptyDraft = { formatVersion: 2, revision: 0, project: null, mediaPaths: {} };

function connect(initialWorkspace: unknown = { path: local.projectPath }) {
  let workspace = initialWorkspace;
  const listeners = new Map<string, (payload: unknown) => void>();
  const readActive = vi.fn<[], Promise<unknown>>(async () => null);
  const readMediaJob = vi.fn<[], Promise<unknown>>(async () => null);
  const readReview = vi.fn<[payload: Parameters<PiBridge["invoke"]>[1]], Promise<unknown>>(async () => null);
  const invoke = vi.fn<Parameters<PiBridge["invoke"]>, Promise<unknown>>(
    async (channel, payload) => {
      if (channel === "app.getAppearance") return { locale: "en", base: "light" };
      if (channel === "session.getActive") return readActive();
      if (channel === "workspace.get") return workspace;
      if (channel === "openreel.jobs.list") return [];
      if (channel === "openreel.draft.load") return payload?.newerThan === undefined ? emptyDraft : null;
      if (channel === "openreel.mediaJob.get") return readMediaJob();
      if (channel === "openreel.review.get") return readReview(payload);
      if (channel === "openreel.analysisJob.get") return null;
      throw new Error(`Unexpected bridge call: ${channel}`);
    },
  );
  window.pluginBridge = {
    invoke,
    on(event, handler) {
      listeners.set(event, handler);
      return () => { listeners.delete(event); };
    },
  };
  return {
    invoke,
    readActive,
    readMediaJob,
    readReview,
    reportProgress(session: typeof local, jobId: string, phase: string) {
      act(() => listeners.get("openreel:jobProgress")?.({ ...session, kind: "caption", jobId, phase }));
    },
    changeAppearance(appearance: unknown) {
      act(() => listeners.get("appearance:changed")?.(appearance));
    },
    activate(session: unknown, nextWorkspace: unknown) {
      workspace = nextWorkspace;
      act(() => listeners.get("session:activated")?.(session));
    },
    changeWorkspace(session: unknown, nextWorkspace: unknown) {
      workspace = nextWorkspace;
      readActive.mockResolvedValueOnce(session);
      act(() => listeners.get("workspace:changed")?.(nextWorkspace));
    },
  };
}

afterEach(() => {
  cleanup();
  delete window.pluginBridge;
  vi.restoreAllMocks();
});

describe("OpenReel panel session binding", () => {
  it("distinguishes a pending lookup from no local project and opens the timeline on selection", async () => {
    const host = connect();
    let finishLookup!: (active: unknown) => void;
    host.readActive.mockReturnValueOnce(new Promise(resolve => { finishLookup = resolve; }));
    render(<PiDraftApp />);
    expect(await screen.findByText("Opening the video editor…")).toBeVisible();
    expect(screen.queryByText("Select a conversation in a local project to edit video.")).toBeNull();

    await act(async () => { finishLookup(null); });
    expect(screen.getByText("Select a conversation in a local project to edit video.")).toBeVisible();
    expect(screen.queryByTestId("timeline")).toBeNull();

    host.activate(local, { path: local.projectPath });
    expect(await screen.findByTestId("timeline")).toBeVisible();
    expect(host.invoke).toHaveBeenCalledWith("openreel.draft.load", {
      sessionId: local.sessionId, projectPath: local.projectPath,
    });
    expect(host.invoke).toHaveBeenCalledWith("openreel.review.get", {
      sessionId: local.sessionId, projectPath: local.projectPath,
    });
  });

  it("retries a failed connection and ignores a stale lookup after switching sessions", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const host = connect();
    host.readActive.mockRejectedValueOnce(new Error("Bridge unavailable"));
    render(<PiDraftApp />);
    expect(await screen.findByText("The video editor could not connect to 麦浪 studio.")).toBeVisible();

    let finishLookup!: (active: unknown) => void;
    host.readActive.mockReturnValueOnce(new Promise(resolve => { finishLookup = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    host.activate(other, { path: other.projectPath });
    expect(await screen.findByTestId("timeline")).toBeVisible();
    await act(async () => { finishLookup(local); });

    expect(screen.getByTestId("timeline")).toBeVisible();
    expect(host.invoke).toHaveBeenCalledWith("openreel.draft.load", {
      sessionId: other.sessionId, projectPath: other.projectPath,
    });
    expect(host.invoke).not.toHaveBeenCalledWith("openreel.draft.load", expect.objectContaining({ sessionId: local.sessionId }));
  });

  it("clears the old timeline when the selected session belongs to a different workspace", async () => {
    const host = connect();
    host.readActive.mockResolvedValueOnce(local);
    render(<PiDraftApp />);
    expect(await screen.findByTestId("timeline")).toBeVisible();

    host.activate(other, { path: local.projectPath });
    expect(await screen.findByText("The open project does not match the selected conversation. Try again.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
    expect(screen.queryByTestId("timeline")).toBeNull();
    expect(host.invoke).not.toHaveBeenCalledWith("openreel.draft.load", expect.objectContaining({ sessionId: other.sessionId }));
    expect(host.invoke).not.toHaveBeenCalledWith("openreel.review.get", expect.objectContaining({ sessionId: other.sessionId }));

    host.changeWorkspace(other, { path: other.projectPath });
    expect(await screen.findByTestId("timeline")).toBeVisible();
    expect(host.invoke).toHaveBeenCalledWith("openreel.draft.load", {
      sessionId: other.sessionId, projectPath: other.projectPath,
    });
    expect(host.invoke.mock.calls.some(([channel]) => channel === "openreel.draft.save")).toBe(false);
  });

  it("keeps a remote project out of the editor and follows the host palette on the placeholder", async () => {
    const host = connect({ path: "remote-project:example" });
    host.readActive.mockResolvedValueOnce({ ...local, projectPath: "remote-project:example" });
    render(<PiDraftApp />);
    const guidance = await screen.findByText("Select a conversation in a local project to edit video.");
    const placeholder = guidance.parentElement;
    expect(placeholder).toHaveAttribute("data-theme", "light");

    host.changeAppearance({ locale: "zh-CN", base: "dark" });
    host.activate({ ...local, projectPath: "/local" }, { path: "/local", remote: { path: "/srv", readOnly: true } });
    expect(await screen.findByText("请选择本地项目中的会话来剪辑视频。")).toBeVisible();
    expect(placeholder).toHaveAttribute("data-theme", "dark");
    expect(host.invoke).not.toHaveBeenCalledWith("openreel.draft.load", expect.anything());
  });

  it("rechecks the session when focused without replacing an unchanged timeline", async () => {
    const host = connect();
    host.readActive.mockResolvedValueOnce(local);
    render(<PiDraftApp />);
    const timeline = await screen.findByTestId("timeline");

    let finishLookup!: (active: unknown) => void;
    host.readActive.mockReturnValueOnce(new Promise(resolve => { finishLookup = resolve; }));
    fireEvent.focus(window);
    expect(timeline).toBeVisible();
    await act(async () => { finishLookup(local); });
    expect(screen.getByTestId("timeline")).toBe(timeline);

    host.readActive.mockResolvedValueOnce(null);
    fireEvent.focus(window);
    expect(await screen.findByText("Select a conversation in a local project to edit video.")).toBeVisible();
    expect(screen.queryByTestId("timeline")).toBeNull();
  });

  it("keeps task progress in the task page and retains the editor across view switches", async () => {
    const host = connect();
    const jobId = "append-caption-job";
    host.readActive.mockResolvedValueOnce(local);
    host.readMediaJob.mockResolvedValue({ id: jobId, action: "auto_caption", state: "running", expectedRevision: 1 });
    render(<PiDraftApp />);
    const timeline = await screen.findByTestId("timeline");
    host.reportProgress(local, jobId, "waiting");
    host.reportProgress(local, "other-caption-job", "extracting");
    host.reportProgress(other, "other-session-job", "uploading");
    expect(screen.getByTestId("task-activity")).toBeVisible();
    expect(screen.queryByText("Waiting for subtitles")).toBeNull();
    expect(screen.queryByText("Extracting the audio track")).toBeNull();

    const taskButton = screen.getByRole("button", { name: "Tasks" });
    fireEvent.click(taskButton);
    const list = screen.getByRole("region", { name: "Current conversation" });
    expect(within(list).getAllByText("Waiting for subtitles")).toHaveLength(1);
    expect(within(list).getByText("Extracting the audio track")).toBeVisible();
    expect(within(list).queryByText("Uploading clip audio")).toBeNull();
    expect(timeline.closest("[inert]")).not.toBeNull();
    host.changeAppearance({ locale: "en", base: "dark" });
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");

    fireEvent.click(screen.getByRole("button", { name: "Back to editing" }));
    expect(screen.queryByRole("region", { name: "Current conversation" })).toBeNull();
    expect(screen.getByTestId("timeline")).toBe(timeline);
    expect(taskButton).toHaveFocus();
    expect(screen.queryByText("Waiting for subtitles")).toBeNull();

    host.readMediaJob.mockResolvedValue(null);
    host.activate(other, { path: other.projectPath });
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Tasks" }));
    expect(await screen.findByText("No tasks in this conversation.")).toBeVisible();
  });

  it("opens each pending edit once and keeps the preview off the editing workspace", async () => {
    const host = connect();
    host.readActive.mockResolvedValueOnce(local);
    host.readReview.mockImplementation(async payload => payload?.sessionId === local.sessionId ? {
      id: "pending-deletion", action: "delete_objects", revision: 0, state: "pending",
      impact: {
        targets: [{ id: "cue", label: "Caption", text: "A reviewed caption.", display: { start: 4.46, end: 6.24 } }],
        previousDuration: 25, duration: 25,
      },
    } : null);
    render(<PiDraftApp />);
    const edited = await screen.findByText("A reviewed caption.", { exact: false });
    const editor = screen.getByTestId("pi-openreel-editor");
    expect(editor.querySelector(".pi-task-center")).toContainElement(edited);
    const timeline = screen.getByTestId("timeline");
    expect(timeline.closest("[inert]")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Back to editing" }));
    const reads = host.readReview.mock.calls.length;
    await waitFor(() => expect(host.readReview.mock.calls.length).toBeGreaterThan(reads));
    expect(screen.queryByText("A reviewed caption.")).toBeNull();
    expect(screen.getByTestId("timeline")).toBe(timeline);
    expect(timeline.closest("[inert]")).toBeNull();
    expect(screen.getByTestId("task-activity")).toBeVisible();
    expect(host.invoke.mock.calls.some(([channel]) => channel === "openreel.review.cancel" || channel === "openreel.review.confirm")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Tasks" }));
    expect(await screen.findByText("A reviewed caption.")).toBeVisible();
    host.activate(other, { path: other.projectPath });
    await waitFor(() => expect(screen.queryByText("A reviewed caption.")).toBeNull());
  });
});
