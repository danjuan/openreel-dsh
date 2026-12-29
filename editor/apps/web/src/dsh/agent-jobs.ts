import { v4 as uuid } from "uuid";
import { validateRequest } from "../../../../../src/edits/request.js";
import { useProjectStore } from "../stores/project-store";
import { useUIStore } from "../stores/ui-store";
import { getExporter, type ExportOutcome } from "../services/export-runner";
import { captionControls, type CaptionReview, type CaptionTask, type Language, type SavedCaption } from "./caption-batches";
import { captionBatchCount } from "./caption-limits";
import { confirmExportAdjustment, exportOptions, planAgentExport, type AgentExportPlan, type ExportPreset } from "./agent-export";
import { captionError } from "./caption-error";
import type { AutomaticRequest, CaptionProgress } from "./automatic-captions";
import type { Call } from "./review";

interface Editor {
  automaticCaptions(request: AutomaticRequest): Promise<{ revision: number; captionCount: number }>;
  execute(command: unknown, call: Call & { captionJobId?: string }): Promise<unknown>;
  getState(): { revision: number; busy: boolean; dirty: boolean; recoveryDetails?: string; captionProgress?: CaptionProgress; captionReview?: CaptionReview };
  getCaptionTasks?(): readonly CaptionTask[];
  getLastCaption?(): SavedCaption | undefined;
  getConnectionSignal?(): AbortSignal | undefined;
}

type Command =
  | { action: "caption_start"; expectedRevision: number; clipId?: string; clipIds?: string[]; language?: Language }
  | { action: "auto_caption"; expectedRevision: number; clipId: string; language?: Language }
  | { action: "job"; operation?: "status" | "cancel" | "listen" | "download" | "resume" | "clear" | "settings"; jobId?: string; index?: number }
  | { action: "export"; operation: "status" | "cancel" | "plan" | "start"; jobId?: string;
      expectedRevision?: number; preset?: ExportPreset; params?: Record<string, unknown> };

type CaptionJob = {
  jobId: string; clipId: string; language: Language; totalBatches: number;
  clipIds?: string[]; intent?: string; progress?: CaptionProgress; failure?: string;
  status: "starting" | "running" | "settings_required" | "saving" | "cancelled" | "failed" | "completed" | "paused" | "expired";
  abort?: AbortController; savedRevision?: number; captionCount?: number;
};
type ExportJob = {
  jobId: string; plan: AgentExportPlan; sourceRevision: number; abort: AbortController;
  status: "awaiting_confirmation" | "running" | "cancelling" | ExportOutcome;
};

const exporting = (job?: ExportJob) => job && ["awaiting_confirmation", "running", "cancelling"].includes(job.status);

// A request is short lived: the RPC transport aborts its signal immediately
// after delivering the response. Jobs have their own cancellation and are
// instead bound to this workbench, its bridge and the reviewed project.
export function createAgentJobs(editor: Editor) {
  let disposed = false;
  let lastExport: ExportJob | undefined;
  const jobs = new Map<string, CaptionJob>();
  let latest: CaptionJob | undefined;
  const state = editor.getState;
  const revision = () => state().revision;
  const checkpoint = (id: string) => editor.getCaptionTasks?.().find(task => task.jobId === id);

  function remember(job: CaptionJob) {
    jobs.delete(job.jobId);
    jobs.set(job.jobId, job);
    latest = job;
    if (jobs.size > 32) jobs.delete(jobs.keys().next().value!);
    return job;
  }
  function checkDraft(expected?: number) {
    const active = state();
    if (active.dirty || expected !== active.revision) throw new Error("Save manual changes and read the current draft first.");
    if (active.busy || active.captionProgress || active.recoveryDetails || useUIStore.getState().exportState.isExporting ||
        editor.getConnectionSignal?.()?.aborted) throw new Error("The editor is busy or disconnected.");
  }
  function currentReview(job: CaptionJob) {
    const review = state().captionReview;
    return review?.jobId === job.jobId && !review.signal.aborted ? review : undefined;
  }
  function findJob(id?: string) {
    const review = state().captionReview;
    const target = id ?? review?.jobId ?? latest?.jobId;
    if (target && jobs.has(target)) return jobs.get(target);
    const saved = editor.getLastCaption?.();
    if (saved && (!target || saved.jobId === target)) return remember({ ...saved, status: "completed" });
    // Only accept restored IDs from this workspace/session's validated storage.
    const task = target ? checkpoint(target) : editor.getCaptionTasks?.().find(item => item.jobId);
    if (task?.jobId) return remember({
      ...(task.automatic && { clipIds: [task.clipId] }),
      jobId: task.jobId, clipId: task.clipId, language: task.language, status: "paused", totalBatches: task.batches.length,
    });
    if (id) throw new Error("Unknown caption job in this editor. Check job status without an ID.");
  }
  function describe(job: CaptionJob, action: "job" | "caption_start") {
    const review = currentReview(job);
    const controls = review && captionControls.get(review);
    const saved = editor.getLastCaption?.();
    const task = checkpoint(job.jobId);
    if (saved?.jobId === job.jobId && !review) {
      job.status = "completed";
      job.captionCount = saved.captionCount;
      job.savedRevision = saved.savedRevision;
    }
    const status = review ? controls?.status ?? "loading" : job.status;
    // Explicit allowlist. Never serialize review data, server errors, audio,
    // the configured endpoint or text captured in local checkpoints.
    return {
      revision: revision(), action, kind: "caption", jobId: job.jobId, clipId: job.clipId, status,
      language:controls?.language ?? task?.language ?? job.language,
      ...(controls && controls.status !== "loading" && { configured:controls.configured }),
      totalBatches: controls?.totalBatches ?? job.totalBatches,
      ...(job.clipIds && { clipIds: job.clipIds, totalClips: job.clipIds.length, completedClips: job.progress?.completedClips ?? 0,
        skippedClipIds: job.progress?.skippedClipIds ?? [] }),
      ...(job.failure && { failure: job.failure }),
      completedBatches: controls?.completedBatches ?? job.progress?.completedBatches ?? (status === "completed" ? job.totalBatches : task?.completed.length ?? 0),
      ...(controls?.captionCount !== undefined && { captionCount: controls.captionCount }),
      ...(status === "completed" && { savedRevision: job.savedRevision, captionCount: job.captionCount }),
      ...(task && { checkpoint: true }),
      ...(controls?.failure && { failure: controls.failure }),
      ...(review && { replacing: review.replaceCount, otherOverlaps: review.keptCount }),
    };
  }
  function automatic(clipIds: string[], language: Language, expected: number, call: Call, wait = false, previous?: CaptionJob) {
    if (!call.captionIntent) throw new Error("Ask to add subtitles to these clips in the current message.");
    const existing = [...jobs.values()].find(item => item.intent === call.captionIntent && item.language === language &&
      item.clipIds?.length === clipIds.length && item.clipIds.every((id, i) => id === clipIds[i]));
    if (existing && !previous && expected === revision() && (existing.abort ||
        (existing.status === "completed" && existing.savedRevision === expected))) {
      if (wait) throw new Error("This request already started. Check caption job status.");
      return { job: existing };
    }
    checkDraft(expected);
    if (state().captionReview || exporting(lastExport)) throw new Error("Finish the current review or export first.");
    const abort = new AbortController();
    const job = remember({
      jobId: previous?.jobId ?? uuid(), clipId: clipIds[0], clipIds, language, intent: call.captionIntent,
      abort, status: "starting", totalBatches: clipIds.length,
    });
    const deadline = wait ? call.deadline : Date.now() + 24 * 60 * 60 * 1000;
    const signal = wait ? AbortSignal.any([abort.signal, call.signal]) : abort.signal;
    const isActive = async () => !disposed && !signal.aborted && jobs.get(job.jobId) === job &&
      Date.now() < deadline && (!wait || await call.isActive());
    const pending = editor.automaticCaptions({
      jobId: job.jobId, clipIds, language, expectedRevision: expected,
      call: { captionIntent: call.captionIntent, signal, deadline, isActive },
      cancel: () => abort.abort(),
      update(value) {
        job.progress = value;
        job.totalBatches = value.totalBatches;
        job.status = value.saving ? "saving" : "running";
      },
    }).then(value => {
      job.status = "completed";
      job.savedRevision = value.revision;
      job.captionCount = value.captionCount;
      return value;
    }, error => {
      if (Date.now() >= deadline) job.status = "expired";
      else if (signal.aborted || editor.getConnectionSignal?.()?.aborted) job.status = "cancelled";
      else {
        job.failure = captionError(error).code;
        job.status = ["caption-intranet", "caption-endpoint"].includes(job.failure) ? "settings_required" : "failed";
      }
    }).finally(() => { job.abort = undefined; });
    return { job, pending };
  }

  async function startCaption(clipId: string, language: Language, expectedRevision: number, previous?: CaptionJob) {
    checkDraft(expectedRevision);
    const active = state().captionReview;
    if (active || latest?.abort) {
      if (active?.jobId && active.clip.id === clipId && active.language === language) {
        const current = findJob(active.jobId);
        if (current) return current;
      }
      throw new Error("Finish the current caption review first.");
    }
    const saved = editor.getCaptionTasks?.().find(task => task.clipId === clipId && task.language === language);
    const abort = new AbortController();
    const job: CaptionJob = {
      jobId: previous?.jobId ?? (saved?.automatic ? undefined : saved?.jobId) ?? uuid(), clipId, language, abort, status: "starting",
      totalBatches: saved?.batches.length ?? 1,
    };
    const deadline = Date.now() + 24 * 60 * 60 * 1000;
    const isActive = async () => !disposed && !abort.signal.aborted && Date.now() < deadline && jobs.get(job.jobId) === job;
    const pending = editor.execute({ action: "auto_caption", clipId, language, expectedRevision },
      { signal: abort.signal, deadline, isActive, captionJobId: job.jobId });
    const review = currentReview(job);
    if (!review) {
      // The session installs a review synchronously before it first yields.
      // Surface its preflight error instead of handing out a dead job ID.
      await pending;
      throw new Error("The caption review is unavailable.");
    }
    remember(job);
    job.totalBatches = captionBatchCount(review.clip.outPoint - review.clip.inPoint);
    review.signal.addEventListener("abort", () => { job.status = "saving"; }, { once: true });
    void pending.then(result => {
      const value = result as { revision: number; captionCount: number };
      job.status = "completed";
      job.savedRevision = value.revision;
      job.captionCount = value.captionCount;
    }, error => {
      if (Date.now() >= deadline) job.status = "expired";
      else if (checkpoint(job.jobId)) job.status = "paused";
      else if (abort.signal.aborted || error?.message === "The caption request was cancelled.") job.status = "cancelled";
      else job.status = "failed";
    }).finally(() => { job.abort = undefined; });
    return job;
  }
  async function captionCommand(cmd: Extract<Command, { action: "job" }>, live: () => Promise<boolean>, active: () => boolean, call: Call) {
    const op = cmd.operation ?? "status";
    if ((op === "listen") !== (cmd.index !== undefined)) throw new Error("Supply a 1-based index only for listen.");
    const job = findJob(cmd.jobId);
    if (!job) {
      if (op !== "status") throw new Error("No caption job in this editor.");
      return { action: cmd.action, revision: revision(), status: "idle" };
    }
    const review = currentReview(job);
    const controls = review && captionControls.get(review);
    if (op === "status") return describe(job, cmd.action);
    if (op === "cancel") {
      if (review || job.abort) {
        job.abort?.abort();
        review?.finish();
        job.status = checkpoint(job.jobId) ? "paused" : "cancelled";
      }
    } else if (op === "resume" && !review) {
      if (job.status === "completed" || editor.getLastCaption?.()?.jobId === job.jobId) return describe(job, cmd.action);
      if (job.clipIds) return describe(automatic(job.clipIds, job.language, revision(), call, false, job).job, cmd.action);
      return describe(await startCaption(job.clipId, checkpoint(job.jobId)?.language ?? job.language, revision(), job), cmd.action);
    } else {
      if (!review || !controls) throw new Error("Wait for or resume the caption review first.");
      if (!await review.isCurrent() || !await live() || currentReview(job) !== review || captionControls.get(review) !== controls) {
        throw new Error("Caption review changed. Check job status again.");
      }
      if (op === "listen") controls.listen(cmd.index!);
      if (op === "settings") controls.settings();
      if (op === "download") controls.download();
      if (op === "resume") controls.resume();
      if (op === "clear") {
        const cleared = await controls.clear(live, active);
        return { ...describe(job, cmd.action), cleared };
      }
    }
    return { ...describe(job, cmd.action), ...(op === "download" && { download: "started" }) };
  }

  function describeExport(job: ExportJob) {
    const progress = useUIStore.getState().exportState;
    return {
      revision: revision(), action: "export", kind: "export", jobId: job.jobId, sourceRevision: job.sourceRevision,
      status: job.status, ...job.plan,
      progress: job.status === "download_started" ? 100 : exporting(job) ? progress.progress : 0,
      ...(job.status === "running" && progress.isExporting && { phase: progress.phase }),
    };
  }
  function exportCommand(cmd: Extract<Command, { action: "export" }>) {
    if (cmd.operation === "status" || cmd.operation === "cancel") {
      if (cmd.params !== undefined || cmd.preset) throw new Error("Only supply the export job ID.");
      const job = lastExport;
      if (cmd.jobId && cmd.jobId !== job?.jobId) throw new Error("Unknown export job in this editor.");
      if (!job) return { action: "export", revision: revision(), status: "idle" };
      if (cmd.operation === "cancel" && exporting(job)) {
        job.status = "cancelling";
        job.abort.abort();
      }
      return describeExport(job);
    }
    if (cmd.jobId) throw new Error("Job IDs are assigned by the editor.");
    const project = useProjectStore.getState().project;
    const plan = planAgentExport(project, cmd.preset, cmd.params);
    if (cmd.operation === "plan") return {
      revision: revision(), action: "export", status: "planned", ...plan, options: exportOptions(),
      ready: plan.duration > 0 && !state().dirty && !state().busy && !state().captionReview &&
        !state().recoveryDetails && !exporting(lastExport) && !useUIStore.getState().exportState.isExporting,
    };
    checkDraft(cmd.expectedRevision);
    if (exporting(lastExport) || state().captionReview) throw new Error("Finish the current review or export first.");
    if (!(plan.duration > 0)) throw new Error("Add a clip to the timeline before exporting.");
    const run = getExporter(project);
    if (!run) throw new Error("The video editor is not ready to export.");
    const job: ExportJob = {
      jobId: uuid(), plan, sourceRevision: revision(), abort: new AbortController(),
      status: plan.wasAdjusted ? "awaiting_confirmation" : "running",
    };
    lastExport = job;
    const connection = editor.getConnectionSignal?.();
    const signal = connection ? AbortSignal.any([job.abort.signal, connection]) : job.abort.signal;
    async function start() {
      if (plan.wasAdjusted && !await confirmExportAdjustment(plan, signal)) return "cancelled";
      signal.throwIfAborted();
      checkDraft(job.sourceRevision);
      if (state().captionReview || project !== useProjectStore.getState().project) throw new Error("Project changed.");
      job.status = "running";
      return run!(plan.settings.format === "wav" ? "wav" : plan.settings, signal);
    }
    void start().then(status => { job.status = status; }, () => { job.status = signal.aborted ? "cancelled" : "failed"; });
    return describeExport(job);
  }

  return {
    async execute(command: unknown, call: Call) {
      validateRequest(command);
      const cmd = command as Command;
      const active = () => !disposed && !call.signal.aborted && Date.now() < call.deadline;
      const live = async () => active() && await call.isActive() && active();
      if (!await live()) throw new Error("The request is no longer active.");
      if (cmd.action === "export") return exportCommand(cmd);
      if (cmd.action === "job") return captionCommand(cmd, live, active, call);
      if (cmd.action === "auto_caption") {
        const { job, pending } = automatic([cmd.clipId], cmd.language ?? "auto", cmd.expectedRevision, call, true);
        const result = await pending;
        if (!result) throw new Error(job.failure ?? "The caption request was cancelled.");
        return { action: cmd.action, ...result };
      }
      if (cmd.action === "caption_start") {
        if (exporting(lastExport)) throw new Error("Wait for the export to finish.");
        if (call.captionIntent || cmd.clipIds) {
          const { job } = automatic(cmd.clipIds ?? [cmd.clipId!], cmd.language ?? "auto", cmd.expectedRevision, call);
          return describe(job, cmd.action);
        }
        return describe(await startCaption(cmd.clipId!, cmd.language ?? "auto", cmd.expectedRevision), cmd.action);
      }
      throw new Error("Expected caption_start, job or export.");
    },
    dispose() {
      disposed = true;
      for (const job of jobs.values()) job.abort?.abort();
      lastExport?.abort.abort();
      jobs.clear();
    },
  };
}
