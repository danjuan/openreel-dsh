import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PiAgentAnalysis, type PiAgentTaskSnapshot } from "./PiAgentAnalysis";
import { registerPiDraftActions } from "./environment";
import type { PiContext } from "./pi-draft";

const context = { sessionId: "dialogue", projectPath: "/project" };
const jobId = "job";
const cues = [{ startTime: 1, endTime: 2, text: "台词" }];

type Descriptor = {
  id: string;
  expectedRevision: number;
  state: PiAgentTaskSnapshot["state"];
  launch: boolean;
  errorCode?: string;
  result?: PiAgentTaskSnapshot["result"];
} & ({ kind: "caption"; clipId: string } | { action: "auto_caption" | "export_video" });

function setup(job: { kind: "caption"; clipId: string } | { action: "auto_caption" | "export_video" }) {
  vi.useFakeTimers();
  let descriptor: Descriptor = { id: jobId, expectedRevision: 2, state: "running", launch: true, ...job };
  let resolveRun!: (value: unknown) => void;
  const nativeRun = new Promise<unknown>(resolve => { resolveRun = resolve; });
  const invoke = vi.fn(async (channel: string, payload?: { seenResultId?: string; sessionId?: string }) => {
    if (channel === "openreel.analysisJob.get" || channel === "openreel.mediaJob.get") {
      const target = "kind" in job ? "openreel.analysisJob.get" : "openreel.mediaJob.get";
      if (channel !== target || payload?.sessionId !== context.sessionId) return null;
      const reply = structuredClone(descriptor);
      if (payload?.seenResultId === reply.id) delete reply.result;
      descriptor.launch = false;
      return reply;
    }
    if (channel === "openreel.analysis.run" || channel === "openreel.mediaJob.run") return nativeRun;
    return {};
  });
  vi.stubGlobal("pluginBridge", { invoke });
  const unregister = registerPiDraftActions({
    pickFiles: async () => {}, dropFiles: async () => [], replaceMedia: async () => {}, save: async () => {}, reload: async () => {},
    importFile: async (file, perform) => perform(file), captureTarget: () => null, separateAudio: async () => {},
    cancelAudioSeparation: async () => {},
    captureAnalysisTarget: () => ({ context, revision: 2, bridge: { invoke }, isCurrent: () => true, refresh: async () => {} }),
  });
  const onTaskChange = vi.fn((_task: PiAgentTaskSnapshot | null) => {});
  const view = (scope: PiContext = context, report = onTaskChange) => (
    <PiAgentAnalysis context={scope} mediaBusy={false} onTaskChange={report} />
  );
  return {
    invoke,
    resolveRun,
    onTaskChange,
    view,
    unregister,
    snapshot: () => onTaskChange.mock.lastCall?.[0],
    update: (next: Partial<Descriptor>) => { descriptor = { ...descriptor, ...next }; },
    poll: async () => { await act(async () => { await vi.advanceTimersByTimeAsync(500); }); },
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("runs a read-only chat preview and retains its cue result when later polls omit it", async () => {
  const fixture = setup({ kind: "caption", clipId: "dialogue-clip" });
  try {
    await act(async () => { render(fixture.view()); });
    expect(fixture.snapshot()).toMatchObject({ context, id: jobId, kind: "caption", state: "running", cancel: expect.any(Function) });
    expect(fixture.invoke).toHaveBeenCalledWith("openreel.analysis.run", {
      ...context, jobId, expectedRevision: 2, clipId: "dialogue-clip", kind: "caption",
    });

    await act(async () => { fixture.resolveRun({ revision: 2, result: { cues, replaceCount: 1, unknownOverlapCount: 0 } }); });
    expect(fixture.invoke).toHaveBeenCalledWith("openreel.analysisJob.complete", {
      ...context, id: jobId, result: { revision: 2, result: { cues, replaceCount: 1, unknownOverlapCount: 0 } },
    });
    expect(fixture.invoke).toHaveBeenCalledWith("openreel.analysis.cancel", { ...context, jobId });

    fixture.update({ state: "done", result: { cues } });
    await fixture.poll();
    expect(fixture.snapshot()).toMatchObject({ context, id: jobId, kind: "caption", state: "done", result: { cues } });
    expect(fixture.snapshot()?.cancel).toBeUndefined();
    await fixture.poll();
    expect(fixture.invoke).toHaveBeenCalledWith("openreel.analysisJob.get", { ...context, seenResultId: jobId });
    expect(fixture.snapshot()?.result).toEqual({ cues });
    expect(fixture.invoke.mock.calls.map(([channel]) => channel)).not.toContain("openreel.analysis.applyCaption");
  } finally { fixture.unregister(); }
});

it("cancels analysis exactly once and discards the late native result", async () => {
  const fixture = setup({ kind: "caption", clipId: "dialogue-clip" });
  try {
    await act(async () => { render(fixture.view()); });
    const cancel = fixture.snapshot()?.cancel;
    expect(cancel).toBeTypeOf("function");
    await act(async () => { cancel?.(); cancel?.(); });

    const cancelled = ["openreel.analysis.cancel", { ...context, jobId }];
    const completion = ["openreel.analysisJob.complete", { ...context, id: jobId, errorCode: "TOOL_ABORTED" }];
    expect(fixture.invoke.mock.calls.filter(([channel]) => channel === "openreel.analysis.cancel")).toEqual([cancelled]);
    expect(fixture.invoke.mock.calls.filter(([channel]) => channel === "openreel.analysisJob.complete")).toEqual([completion]);

    await act(async () => { fixture.resolveRun({ revision: 2, result: { cues, replaceCount: 1, unknownOverlapCount: 0 } }); });
    fixture.update({ state: "cancelled" });
    await fixture.poll();
    expect(fixture.snapshot()).toMatchObject({ state: "cancelled" });
    expect(fixture.snapshot()?.cancel).toBeUndefined();
    expect(fixture.snapshot()?.result).toBeUndefined();
    expect(fixture.invoke.mock.calls.filter(([channel]) => channel === "openreel.analysisJob.complete")).toEqual([completion]);
  } finally { fixture.unregister(); }
});

it("keeps a running media job attached when the consumer rerenders and forwards one cancellation", async () => {
  const fixture = setup({ action: "auto_caption" });
  try {
    const mounted = render(fixture.view());
    await act(async () => {});
    const cancel = fixture.snapshot()?.cancel;
    expect(cancel).toBeTypeOf("function");
    const report = vi.fn();
    mounted.rerender(fixture.view({ ...context }, report));
    await fixture.poll();

    expect(fixture.invoke.mock.calls.filter(([channel]) => channel === "openreel.mediaJob.run"))
      .toEqual([["openreel.mediaJob.run", { ...context, id: jobId }]]);
    expect(fixture.invoke.mock.calls.filter(([channel]) => channel === "openreel.mediaJob.cancel")).toHaveLength(0);

    await act(async () => { cancel?.(); cancel?.(); });
    fixture.update({ state: "cancelling" });
    await fixture.poll();
    expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ context, id: jobId, state: "cancelling" }));
    expect(report.mock.lastCall?.[0]?.cancel).toBeUndefined();
    expect(fixture.invoke.mock.calls.filter(([channel]) => channel === "openreel.mediaJob.cancel"))
      .toEqual([["openreel.mediaJob.cancel", { ...context, id: jobId }]]);
    await act(async () => { fixture.resolveRun({}); });
    fixture.update({ state: "failed", errorCode: "OPENREEL_CAPTION_HTTP_500" });
    await fixture.poll();
    expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ state: "failed", errorCode: "OPENREEL_CAPTION_HTTP_500" }));
    expect(fixture.invoke.mock.calls.map(([channel]) => channel)).not.toContain("openreel.mediaJob.complete");
  } finally { fixture.unregister(); }
});

it("clears a task and revokes its cancel callback when the editor changes conversations", async () => {
  const fixture = setup({ action: "export_video" });
  try {
    const mounted = render(fixture.view());
    await act(async () => {});
    const cancel = fixture.snapshot()?.cancel;
    expect(cancel).toBeTypeOf("function");
    mounted.rerender(fixture.view({ ...context, sessionId: "another-conversation" }));
    await act(async () => { fixture.resolveRun({}); cancel?.(); });
    expect(fixture.snapshot()).toBeNull();
    expect(fixture.invoke.mock.calls.filter(([channel]) => channel === "openreel.mediaJob.cancel"))
      .toEqual([["openreel.mediaJob.cancel", { ...context, id: jobId }]]);
  } finally { fixture.unregister(); }
});

it("reports the committed media result once when identical descriptors are polled", async () => {
  const fixture = setup({ action: "export_video" });
  try {
    await act(async () => { render(fixture.view()); });
    await act(async () => { fixture.resolveRun({}); });
    const result = { revision: 2, artifact: { path: "output.mp4" } };
    fixture.update({ state: "done", result });
    await fixture.poll();
    expect(fixture.snapshot()).toMatchObject({ context, id: jobId, action: "export_video", state: "done", result });
    const reported = fixture.snapshot();
    await fixture.poll();
    expect(fixture.snapshot()).toBe(reported);
    expect(fixture.onTaskChange.mock.calls.filter(([task]) => task?.state === "done")).toHaveLength(1);
  } finally { fixture.unregister(); }
});
