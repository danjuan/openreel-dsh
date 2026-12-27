import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PiTaskCenter, type PiTaskCenterItem } from "./PiTaskCenter";
import type { PiEditReviewSnapshot } from "./PiEditReview";
import { setPiEditorLocale } from "./editor-copy-runtime";

const captions = {
  id: "captions",
  title: "Caption analysis",
  state: "done",
  details: { kind: "captions", cues: [
    { startTime: 10, endTime: 12.48, text: "灯怎么关了？" },
    { startTime: 59.9997, endTime: 60.231, text: "你在这里等我。" },
  ] },
} satisfies PiTaskCenterItem;

beforeEach(() => setPiEditorLocale("en"));
afterEach(() => {
  cleanup();
  setPiEditorLocale("zh-CN");
});

it("opens task details with verbatim subtitle text and millisecond timestamps while export progress continues", () => {
  const onReturn = vi.fn();
  const outgoing: PiTaskCenterItem = {
    id: "export", title: "Export MP4", icon: "video", state: "running", phase: "Encoding", progress: 0.44,
  };
  const { rerender } = render(<PiTaskCenter items={[outgoing, captions]} onReturn={onReturn} />);

  const backToEditing = screen.getByRole("button", { name: "Back to editing" });
  expect(backToEditing).toHaveFocus();
  const taskList = within(screen.getByRole("region", { name: "Current conversation" }));
  const exportRow = taskList.getByRole("button", { name: /Export MP4.*Encoding.*44%/ });
  expect(screen.getByRole("progressbar", { name: "Task progress" })).toHaveAttribute("value", "0.44");
  fireEvent.click(taskList.getByRole("button", { name: /Caption analysis/ }));

  const details = within(screen.getByRole("region", { name: "Caption analysis" }));
  expect(details.getByText("2 captions")).toBeVisible();
  expect(details.getByText("00:10.000–00:12.480")).toBeVisible();
  expect(details.getByText("01:00.000–01:00.231")).toBeVisible();
  expect(details.getByText("灯怎么关了？")).toBeVisible();
  expect(details.queryByRole("button", { name: /cancel|save|apply/i })).not.toBeInTheDocument();
  expect(exportRow).toBeVisible();
  rerender(<PiTaskCenter items={[{ ...outgoing, progress: 0.72 }, captions]} onReturn={onReturn} />);
  expect(taskList.getByRole("button", { name: /Export MP4.*Encoding.*72%/ })).toBeVisible();
  expect(details.getByText("你在这里等我。")).toBeVisible();
  fireEvent.click(backToEditing);
  expect(onReturn).toHaveBeenCalledTimes(1);
});

it("offers cancellation only for the selected running task with a scoped action", () => {
  const cancel = vi.fn();
  const running = { id: "export", title: "Export WAV", state: "running", cancel } satisfies PiTaskCenterItem;
  const manual = { id: "manual", title: "Manual export", state: "running" } satisfies PiTaskCenterItem;
  const onReturn = vi.fn();
  const { rerender } = render(<PiTaskCenter items={[manual, running]} onReturn={onReturn} />);
  expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
  expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Export WAV/ }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(cancel).toHaveBeenCalledTimes(1);

  rerender(<PiTaskCenter items={[manual, { ...running, state: "cancelling" }]} onReturn={onReturn} />);
  expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("Cancelling…");
});

it("drops stale preview content and shows a replacement task's error with no false progress or cancel", () => {
  const onReturn = vi.fn();
  const { rerender } = render(<PiTaskCenter items={[captions]} onReturn={onReturn} />);
  fireEvent.click(screen.getByRole("button", { name: /Caption analysis/ }));
  rerender(<PiTaskCenter items={[{ ...captions, details: { kind: "stale" } }]} onReturn={onReturn} />);
  expect(screen.queryByText("灯怎么关了？")).not.toBeInTheDocument();
  expect(screen.getByText("The saved draft changed. Run analysis again.")).toBeVisible();

  const failed = { id: "failed", title: "Separate audio", state: "failed", error: "The file could not be decoded.", progress: 0.53 } satisfies PiTaskCenterItem;
  rerender(<PiTaskCenter items={[failed]} onReturn={onReturn} />);
  expect(screen.queryByRole("button", { name: /Caption analysis/ })).not.toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent("The file could not be decoded.");
  expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();

  rerender(<PiTaskCenter items={[]} onReturn={onReturn} />);
  expect(screen.getByText("No tasks in this conversation.")).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("tracks the host locale without resetting the selected task or changing subtitle text", () => {
  const running = { id: "export", title: "Export MP4", state: "running" } satisfies PiTaskCenterItem;
  render(<PiTaskCenter items={[running, captions]} onReturn={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: /Caption analysis/ }));

  act(() => setPiEditorLocale("zh-CN"));
  expect(screen.getByRole("heading", { name: "任务" })).toBeVisible();
  expect(screen.getByRole("button", { name: "返回剪辑" })).toBeVisible();
  const detail = within(screen.getByRole("region", { name: "Caption analysis" }));
  expect(detail.getByText("2 条字幕")).toBeVisible();
  expect(detail.getByText("灯怎么关了？")).toBeVisible();
});

const pendingDeletion = {
  context: { sessionId: "test-session", projectPath: "/local" },
  id: "pending-deletion",
  action: "delete_objects",
  revision: 3,
  state: "pending",
  stale: false,
  impact: {
    targets: [
      { id: "first", label: "First", text: "早上好，各位。", display: { start: 4.46, end: 6.24 } },
      { id: "second", label: "Second", text: "你在做什么？", display: { start: 18.06, end: 19.84 } },
    ],
    duration: 25,
    previousDuration: 25,
  },
} satisfies PiEditReviewSnapshot;

it("opens the exact pending deletion without approving scripted clicks or same-request selection updates", () => {
  const onReturn = vi.fn();
  const onConfirm = vi.fn();
  const review = { ...pendingDeletion, onConfirm, onCancel: vi.fn() };
  const { rerender } = render(
    <PiTaskCenter items={[captions]} review={review} openReviewId={review.id} onReturn={onReturn} />,
  );
  const detail = within(screen.getByRole("region", { name: "Delete timeline items" }));
  expect(detail.getByRole("heading", { name: "Delete timeline items" })).toHaveFocus();
  expect(detail.getByText("Draft version 3 · 2 items")).toBeVisible();
  expect(detail.getByText("00:04.460–00:06.240")).toBeVisible();
  expect(detail.getByText("00:18.060–00:19.840")).toBeVisible();
  expect(detail.getByText("早上好，各位。")).toBeVisible();
  expect(detail.getByText("你在做什么？")).toBeVisible();
  expect(detail.getByText("Timeline duration 25.000 seconds")).toBeVisible();
  expect(screen.getByRole("button", { name: /Delete timeline items.*Awaiting confirmation/ })).toHaveAttribute("aria-pressed", "true");
  expect(onConfirm).not.toHaveBeenCalled();
  const confirm = detail.getByRole("button", { name: "Confirm deletion" });
  expect(confirm).toHaveAttribute("data-pi-openreel-confirm", review.id);
  fireEvent.click(confirm);
  expect(onConfirm).not.toHaveBeenCalled();
  expect(confirm).toBeEnabled();

  fireEvent.click(screen.getByRole("button", { name: /Caption analysis/ }));
  rerender(<PiTaskCenter items={[captions]} review={{ ...review, impact: { ...review.impact } }}
    openReviewId={review.id} onReturn={onReturn} />);
  expect(screen.getByRole("region", { name: "Caption analysis" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Confirm deletion" })).not.toBeInTheDocument();
});

it("keeps a stale preview cancellable, preserves ripple impact and gives replacements their own confirmation action", () => {
  const onReturn = vi.fn();
  const onCancel = vi.fn();
  const ripple = { ...pendingDeletion, id: "ripple", action: "ripple_delete_ranges", stale: true,
    onConfirm: vi.fn(), onCancel, impact: { ranges: [{ start: 1.5, end: 3.25 }],
      impact: { captionCount: 1, musicClipCount: 2, overlayCount: 3 },
      previousDuration: 25, duration: 23.25 } } satisfies PiEditReviewSnapshot;
  const replacement = { ...pendingDeletion, id: "replacement", action: "apply_timeline_template",
    onConfirm: vi.fn(), onCancel, impact: { name: "Preview template", duration: 6, previousDuration: 25 },
  } satisfies PiEditReviewSnapshot;
  const { rerender } = render(<PiTaskCenter items={[]} review={ripple} openReviewId={ripple.id} onReturn={onReturn} />);
  const detail = within(screen.getByRole("region", { name: "Ripple delete" }));
  expect(detail.getByText("00:01.500–00:03.250")).toBeVisible();
  expect(detail.getByText("1 captions, 2 music clips and 3 overlays affected")).toBeVisible();
  expect(detail.getByText("Timeline duration: 25.000 s → 23.250 s")).toBeVisible();
  expect(detail.getByRole("button", { name: "Confirm ripple deletion" })).toBeDisabled();
  fireEvent.click(detail.getByRole("button", { name: "Cancel" }));
  expect(onCancel).toHaveBeenCalledTimes(1);

  rerender(<PiTaskCenter items={[]} review={replacement} openReviewId={replacement.id} onReturn={onReturn} />);
  const newDetail = within(screen.getByRole("region", { name: "Replace timeline" }));
  expect(newDetail.getByText("Preview template")).toBeVisible();
  expect(newDetail.getByRole("button", { name: "Confirm replacement" })).toBeEnabled();

  rerender(<PiTaskCenter items={[]} review={{ ...replacement, state: "expired",
    notice: "The edit preview ended. Ask the editing expert for a new preview." }}
    openReviewId={replacement.id} onReturn={onReturn} />);
  expect(newDetail.getByRole("status")).toHaveTextContent("The edit preview ended. Ask the editing expert for a new preview.");
  expect(newDetail.queryByRole("button", { name: /confirm|cancel/i })).not.toBeInTheDocument();
});
