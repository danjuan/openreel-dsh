import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PiEditReview, type PiEditReviewSnapshot } from "./PiEditReview";
import type { DraftState } from "./pi-draft";

const context = { sessionId: "editing", projectPath: "/project" };
const draft: DraftState = { context, revision: 2, dirty: false, busy: false, ready: true, error: null,
  retained: 0, newerRevision: null };
const review = { id: "review", action: "delete_objects", revision: draft.revision, state: "pending", impact: {
  targets: [1, 3].map(start => ({ id: `cue-${start}`, label: "Caption", text: `台词 ${start}`,
    display: { start, end: start + 1 } })),
  previousDuration: 40, duration: 40,
} };

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function setup() {
  const invoke = vi.fn(async (channel: string, _payload: unknown): Promise<unknown> =>
    channel === "openreel.review.get" ? structuredClone(review) : {
      state: channel === "openreel.review.confirm" ? "applied" : "cancelled", revision: 3,
    });
  vi.stubGlobal("pluginBridge", { invoke });
  const publish = vi.fn<[PiEditReviewSnapshot | null], void>();
  const latest = () => publish.mock.lastCall?.[0];
  return { invoke, publish, latest };
}

async function poll() {
  await act(async () => { await vi.advanceTimersByTimeAsync(500); });
}

it("publishes the exact review once and consumes one confirmation even when an earlier poll is still in flight", async () => {
  const { invoke, publish, latest } = setup();
  const { container } = render(<PiEditReview context={context} draft={draft} onReviewChange={publish} />);
  await act(async () => {});
  expect(container).toBeEmptyDOMElement();
  expect(latest()).toMatchObject({ ...review, context, stale: false });
  await poll();
  expect(publish).toHaveBeenCalledTimes(1);

  let replay!: (value: unknown) => void;
  invoke.mockReturnValueOnce(new Promise(resolve => { replay = resolve; }));
  await poll();
  const confirm = latest()?.onConfirm;
  expect(confirm).toBeTypeOf("function");
  await act(async () => {
    confirm?.();
    confirm?.();
  });
  expect(invoke.mock.calls.filter(args => args[0] === "openreel.review.confirm")).toEqual([
    ["openreel.review.confirm", { ...context, id: review.id }],
  ]);
  expect(latest()).toMatchObject({ id: review.id, state: "applied" });
  expect(latest()?.onConfirm).toBeUndefined();
  await act(async () => { replay(review); });
  await poll();
  expect(latest()).toMatchObject({ id: review.id, state: "applied" });
});

it("revokes an earlier confirm callback when the draft changes and still permits cancellation", async () => {
  const { invoke, publish, latest } = setup();
  const { rerender } = render(<PiEditReview context={context} draft={draft} onReviewChange={publish} />);
  await act(async () => {});
  const oldConfirm = latest()?.onConfirm;
  expect(oldConfirm).toBeTypeOf("function");
  rerender(<PiEditReview context={context} draft={{ ...draft, newerRevision: 3 }} onReviewChange={publish} />);
  expect(latest()).toMatchObject({ id: review.id, state: "pending", stale: true });
  expect(latest()?.onConfirm).toBeUndefined();
  await act(async () => {
    oldConfirm?.();
    latest()?.onCancel?.();
  });
  expect(invoke.mock.calls.map(args => args[0])).toEqual(["openreel.review.get", "openreel.review.cancel"]);
  expect(latest()).toMatchObject({ id: review.id, state: "cancelled" });
});

it("retains a finished preview notice until a new review arrives", async () => {
  const { invoke, publish, latest } = setup();
  render(<PiEditReview context={context} draft={draft} onReviewChange={publish} />);
  await act(async () => {});
  const oldConfirm = latest()?.onConfirm;
  invoke.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
  await poll();
  expect(latest()).toMatchObject({ id: review.id, state: "expired" });
  expect(latest()?.notice).toMatch(/preview ended/);
  await poll();
  expect(publish).toHaveBeenCalledTimes(2);
  await act(async () => { oldConfirm?.(); });
  expect(invoke).not.toHaveBeenCalledWith("openreel.review.confirm", expect.anything());
  invoke.mockResolvedValueOnce({ ...review, id: "next-review", action: "apply_timeline_template" });
  await poll();
  expect(latest()).toMatchObject({ id: "next-review", state: "pending", action: "apply_timeline_template" });
});

it("discards an in-flight response and old controls when the review's scope changes", async () => {
  const { invoke, publish, latest } = setup();
  const { rerender } = render(<PiEditReview context={context} draft={draft} onReviewChange={publish} />);
  await act(async () => {});
  const oldConfirm = latest()?.onConfirm;
  const oldCancel = latest()?.onCancel;
  expect(oldConfirm).toBeTypeOf("function");
  expect(oldCancel).toBeTypeOf("function");

  let replay!: (value: unknown) => void;
  invoke.mockReturnValueOnce(new Promise(resolve => { replay = resolve; }));
  await poll();
  const newContext = { sessionId: "other", projectPath: "/other-project" };
  invoke.mockResolvedValueOnce(null);
  rerender(<PiEditReview context={newContext} draft={{ ...draft, context: newContext }} onReviewChange={publish} />);
  await act(async () => {
    oldConfirm?.();
    oldCancel?.();
    replay(review);
  });
  expect(latest()).toBeNull();
  expect(invoke.mock.calls).toEqual([
    ["openreel.review.get", context],
    ["openreel.review.get", context],
    ["openreel.review.get", newContext],
  ]);
});
