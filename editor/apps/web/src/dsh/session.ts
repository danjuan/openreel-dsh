import { playbackProject } from "../stores/project/media-jobs";
import { v5 as uuid } from "uuid";
import { type Project, recordTrackEdit, speedForClip, splitClipAt } from "@openreel/core";
import { planEdit } from "../../../../../src/edits/index.js";
import { useEngineStore } from "../stores/engine-store";
import { useProjectStore } from "../stores/project-store";
import { useUIStore } from "../stores/ui-store";
import { useTimelineStore } from "../stores/timeline-store";
import { toast } from "../stores/notification-store";
import { registerPiDraftActions } from "../pi/environment";
import { setPiEditorLocale, usesChinesePiEditorCopy as zh } from "../pi/editor-copy-runtime";
import { chatEditLabel, defaultMediaTrackName } from "../pi/timeline-copy";
import { piEditorError } from "../pi/editor-copy";
import { serializeDraft } from "./draft";
import { importFiles, picker, releasePreparedMedia } from "./media";
import { prepareInput } from "./media-input";
import { appendMedia, recordMediaImport } from "../stores/project/media-slice";
import { restoreHistory } from "./draft-history";
import { hydrateMediaThumbnails } from "./media-queue";
import { compareDrafts } from "./draft-comparison";
import { openStorage, type Recovery, type Session } from "./storage";
import { confirmRemoval, confirmSaveForRead, type Call } from "./review";
import { captionFailure, sourceKey, validTask, type CaptionTask, type CaptionBridge, type CaptionReview, type Preview,
  type SavedCaption } from "./caption-batches";
import { transcribeSelection, type AutomaticRequest, type CaptionProgress } from "./automatic-captions";
import { captionError } from "./caption-error";
import { captionBatchCount } from "./caption-limits";
import { cloudCaptionImpact } from "../stores/project/subtitle-slice";
import { captionSourceDuration } from "./caption-audio";
import { createMcpController } from "./mcp";

const store = useProjectStore.getState;
const snapshot = () => store().getFullProject();

// A chat operation has a distinct history boundary even if the editor receives
// another change to the same slider within the UI coalescing window.
export async function runOperation<T>(run: () => T | Promise<T>): Promise<T> {
  const { actionHistory } = store();
  actionHistory.beginGroup();
  try {
    return await run();
  } finally {
    actionHistory.endGroup();
  }
}

export async function createSession(scope: Session) {
  setPiEditorLocale(scope.locale);
  document.documentElement.lang = zh() ? "zh-CN" : "en";
  const storage = await openStorage(scope);
  let revision = 0;
  let baseline = "";
  let busy = false;
  let disposed = false;
  let pendingConflict: Project | undefined;
  let markOperationChange: (() => void) | undefined;
  const imported = new Map<string, { mediaId: string; sourceRevision?: string }>();
  let recovery: Recovery | undefined;
  let recoveryDetails: string | undefined;
  let backupTimer: ReturnType<typeof setTimeout> | undefined;
  let backupError = false;
  let bridge: CaptionBridge | undefined;
  const mcp = createMcpController();
  let captionReview: CaptionReview | undefined;
  let captionProgress: (CaptionProgress & { cancel: () => void }) | undefined;
  let lastCaption: SavedCaption | undefined;
  const tasks = new Map<string, CaptionTask>();
  let state: { dirty: boolean; busy: boolean; revision: number; recoveryDetails?: string; captionReview?: CaptionReview; captionProgress?: typeof captionProgress } =
    { dirty: false, busy, revision };
  const listeners = new Set<() => void>();

  function changed() {
    const dirty = serializeDraft(snapshot()) !== baseline;
    if (dirty === state.dirty && state.busy === busy && state.revision === revision &&
        state.recoveryDetails === recoveryDetails && state.captionReview === captionReview && state.captionProgress === captionProgress) return;
    state = { dirty, busy, revision, captionProgress, ...(recoveryDetails ? { recoveryDetails } : {}), ...(captionReview ? { captionReview } : {}) };
    listeners.forEach(fn => fn());
  }

  function install(project?: Project) {
    useTimelineStore.getState().pause();
    if (project) store().loadProject(project);
    else store().createNewProject(zh() ? "新建剪辑" : "New edit");
    useTimelineStore.setState({
      playheadPosition: 0,
      playbackState: "stopped",
      playbackLockedReason: null,
      isScrubbing: false,
      scrubPosition: null,
      loopEnabled: false,
      loopStart: 0,
      loopEnd: 0,
      scrollX: 0,
    });
    baseline = serializeDraft(snapshot());
    changed();
  }

  async function load() {
    const saved = await storage.load();
    if (disposed) return;
    pendingConflict = undefined;
    revision = saved?.revision ?? 0;
    install(saved?.project);
    restoreHistory(saved?.history);
    tasks.clear();
    try {
      for (const task of await storage.loadCaptionTasks()) {
        // Retain even a damaged checkpoint's token. It can be replaced by a
        // fresh run, but only validated results are offered to the reviewer.
        if (task?.clipId) tasks.set(task.clipId, task);
      }
    } catch (error) {
      if (!disposed) report(error);
    }
    if (saved) void hydrateMediaThumbnails(() => !disposed);
  }

  try {
    await useEngineStore.getState().initialize();
    await load();
    // Loading the optional copy must never prevent opening the saved edit.
    try {
      recovery = await storage.loadRecovery();
      if (recovery) {
        const date = new Date(recovery.savedAt).toLocaleString(zh() ? "zh-CN" : "en");
        const version = recovery.revision - 1;
        recoveryDetails = (zh() ? `${date}，基于 v${version}` : `${date}, based on v${version}`) +
          "\n" + compareDrafts(snapshot(), revision, recovery.project);
        changed();
      }
    } catch (error) {
      report(error);
    }
  } catch (error) {
    storage.close();
    throw error;
  }
  // Debounce edits, including undo back to the saved version. Never publish a
  // local copy as the official chat revision, even if a save or import races it.
  async function checkpoint() {
    if (disposed || busy || recovery) return;
    const project = snapshot();
    const content = serializeDraft(project);
    const current = () => !disposed && !busy && content === serializeDraft(snapshot());
    try {
      if (content !== baseline) await storage.backup(project, revision, current, !!pendingConflict);
      else await storage.discard(revision, current);
      backupError = false;
    } catch (error) {
      if (current() && !backupError) {
        backupError = true;
        toast.warning(zh() ? "本地恢复副本未更新，请手动保存。" : "Local recovery failed. Save your changes manually.",
          draftError(error, "无法保存恢复副本，请检查本机存储空间。"));
      }
    }
  }
  function scheduleBackup() {
    clearTimeout(backupTimer);
    if (!busy && !disposed && !recovery) backupTimer = setTimeout(checkpoint, 1500);
  }
  function onVisibilityChange() {
    if (document.visibilityState === "hidden") {
      clearTimeout(backupTimer);
      void checkpoint();
    }
  }
  document.addEventListener("visibilitychange", onVisibilityChange);
  const off = useProjectStore.subscribe((next, previous) => {
    if (playbackProject(next.project) !== playbackProject(previous.project)) {
      changed();
      scheduleBackup();
      // A source living only on the persisted redo side has no reusable
      // object URL. Decode it only when replay makes it visible again.
      if (next.redoJournal !== previous.redoJournal && next.actionHistory === previous.actionHistory &&
          next.redoJournal.length !== previous.redoJournal.length) {
        void hydrateMediaThumbnails(() => !disposed);
      }
    }
  });

  function ensureAvailable(choosingRecovery = false) {
    if (disposed || busy || (recovery && !choosingRecovery) || useUIStore.getState().exportState.isExporting) {
      throw new Error("The editor is busy or closed. Try again when it is ready.");
    }
  }

  async function exclusive<T>(run: () => Promise<T>, choosingRecovery = false) {
    ensureAvailable(choosingRecovery);
    clearTimeout(backupTimer);
    busy = true;
    changed();
    try {
      return await run();
    } finally {
      busy = false;
      if (!disposed) {
        changed();
        scheduleBackup();
      }
    }
  }

  function draftError(error: unknown, fallback: string) {
    if (zh() && error instanceof DOMException) {
      if (error.name === "QuotaExceededError") return "本机存储空间不足，请释放空间后重试。";
      if (error.name === "NotAllowedError" || error.name === "SecurityError") return "无法访问本机存储，请检查访问权限。";
    }
    return piEditorError(error instanceof Error ? error.message : String(error), fallback);
  }

  function report(error: unknown) {
    toast.error(zh() ? "操作未完成" : "Operation failed", draftError(error, "请检查草稿状态和本机存储空间后重试。"));
  }

  async function resolveRecovery(restore: boolean) {
    await exclusive(async () => {
      if (!recovery) return;
      if (restore) {
        const original = snapshot();
        const savedBaseline = baseline;
        install(recovery.project);
        restoreHistory(recovery.history);
        baseline = savedBaseline;
        if (recovery.conflict || recovery.revision - 1 !== revision) pendingConflict = original;
        void hydrateMediaThumbnails(() => !disposed);
      } else {
        await storage.discard(revision, () => !disposed);
      }
      recovery = undefined;
      recoveryDetails = undefined;
    }, true).catch(report);
    promptToResume();
  }

  async function save() {
    await exclusive(async () => {
      if (pendingConflict) {
        const prompt = zh() ? "用本地修改覆盖已保存的版本？取消可保留两个版本。"
          : "Replace the saved version with local changes? Cancel to keep both.";
        if (!window.confirm(compareDrafts(pendingConflict, revision, snapshot()) + "\n\n" + prompt)) return;
      }
      const project = snapshot();
      const before = serializeDraft(project);
      revision = await storage.commit(project, revision, () => !disposed && before === serializeDraft(snapshot()));
      pendingConflict = undefined;
      baseline = before;
    }).catch(report);
  }
  async function reload() {
    if (state.dirty && !window.confirm(zh() ? "放弃未保存的更改并重新载入？" : "Discard unsaved changes and reload?")) return;
    await exclusive(async () => {
      await load();
      await storage.discard(revision, () => !disposed);
    }).catch(report);
    promptToResume();
  }
  async function saveLegacy() {
    if (state.dirty || !revision || pendingConflict || !window.confirm(zh()
      ? "将本草稿转为旧版可读取的存储格式？这会重新写入素材，旧版可能无法显示新效果。再次普通保存会恢复新版格式。"
      : "Rewrite media for an older version? Some effects may look different. The next regular save restores the new format.")) return;
    await exclusive(async () => {
      revision = await storage.commit(snapshot(), revision, () => !disposed && serializeDraft(snapshot()) === baseline, 1);
      toast.success(zh() ? "已保存为旧版草稿格式" : "Saved in the previous draft format");
    }).catch(report);
  }
  async function dropFiles(files: readonly File[]) {
    return exclusive(() => importFiles(files, () => !disposed)).catch(error => {
      report(error);
      return [];
    });
  }
  const pickFiles = async () => picker("import", async files => { await dropFiles(files); });

  async function persistOperation(expectedRevision: number, call: Call, project: Project, content: string) {
    if (pendingConflict || expectedRevision !== revision) {
      throw new Error("The draft changed. Read the latest revision before editing.");
    }
    const current = () => !disposed && !call.signal.aborted && Date.now() < call.deadline &&
      content === serializeDraft(snapshot());
    if (!current() || !(await call.isActive()) || !current()) throw new Error("The edit is no longer current.");
    if (content !== baseline) {
      revision = await storage.commit(project, revision, current);
      baseline = content;
    }
    return revision;
  }

  function commitOperation(expectedRevision: number, call: Call) {
    return exclusive(() => {
      const project = snapshot();
      return persistOperation(expectedRevision, call, project, serializeDraft(project));
    });
  }

  function executeOperation<T>(run: () => T | Promise<T>, expectedRevision: number, call: Call) {
    return exclusive(async () => {
      if (pendingConflict || expectedRevision !== revision) {
        throw new Error("The draft changed. Read the latest revision before editing.");
      }
      const active = () => !disposed && !call.signal.aborted && Date.now() < call.deadline;
      if (!active() || !await call.isActive() || !active()) throw new Error("The edit is no longer current.");
      if (serializeDraft(snapshot()) !== baseline) throw new Error("Save your manual changes before editing.");
      const rollback = store().captureEditRollback();
      let candidate = baseline;
      markOperationChange = () => { candidate = serializeDraft(snapshot()); };
      try {
        const result = await runOperation(() => {
          try {
            return run();
          } catch (error) {
            // A synchronous failure can follow a partially applied change.
            // Awaited file reads must explicitly mark each successful write.
            markOperationChange?.();
            throw error;
          }
        });
        markOperationChange = undefined;
        const project = snapshot();
        candidate = serializeDraft(project);
        const saved = await persistOperation(expectedRevision, call, project, candidate);
        return { result, revision: saved };
      } catch (error) {
        // A newer hand edit takes precedence even when the commit failed.
        if (!disposed && candidate === serializeDraft(snapshot())) rollback();
        throw error;
      } finally {
        markOperationChange = undefined;
      }
    });
  }

  function applyCommitted(original: string, project: Project, apply: () => void) {
    if (disposed) return;
    if (original !== serializeDraft(snapshot())) {
      // Don't overwrite newer input if it arrived during IndexedDB commit.
      pendingConflict = project;
      baseline = serializeDraft(project);
      toast.warning(zh() ? "已保留手动修改，请检查最新草稿" : "Check the latest draft before saving.");
      return;
    }
    apply();
    baseline = serializeDraft(snapshot());
    changed();
  }

  async function importInput(inputId: string, previous: Project, original: string, call: Call, current: () => boolean) {
    const service = bridge;
    if (!service?.readInput || service.signal.aborted) throw new Error("Reconnect the editing panel to import this attachment.");
    const signal = AbortSignal.any([service.signal, call.signal, AbortSignal.timeout(Math.max(0, call.deadline - Date.now()))]);
    const live = () => !signal.aborted && bridge === service && current();
    if (!await call.isActive() || !live()) throw new Error("The import is no longer current.");
    // The store subscription observes manual edits. Avoid serializing the
    // entire timeline twice per media page; compare it exactly before saving.
    const reading = () => !disposed && !state.dirty && bridge === service && Date.now() < call.deadline;
    const { item, reused } = await prepareInput(inputId, service.readInput.bind(service), signal, previous.mediaLibrary.items, reading);
    let installed = false;
    try {
      if (!live() || !await call.isActive() || !live()) throw new Error("The import is no longer current.");
      const reference = { mediaId: item.id, sourceRevision: item.sourceRevision };
      if (reused) {
        imported.set(inputId, reference);
        return { action: "import_media", revision, mediaId: item.id, reused: true };
      }
      const project = {
        ...previous, modifiedAt: Date.now(),
        mediaLibrary: { ...previous.mediaLibrary, items: [...previous.mediaLibrary.items, item] },
      };
      revision = await storage.commit(project, revision, live, 2, undefined,
        history => recordMediaImport(history, [item], previous.mediaLibrary.items.length, project.modifiedAt));
      applyCommitted(original, project, () => {
        appendMedia(useProjectStore.setState, store, [item], () => !disposed, project.modifiedAt);
        imported.set(inputId, reference);
        installed = true;
      });
      return { action: "import_media", revision, mediaId: item.id };
    } finally {
      if (!installed && !reused) releasePreparedMedia(item);
    }
  }

  function promptToResume() {
    if (disposed || busy || captionReview || captionProgress || recovery || pendingConflict || !bridge || bridge.signal.aborted) return;
    const task = [...tasks.values()].filter(validTask).sort((a, b) => b.updatedAt - a.updatedAt)
      .find(item => !item.automatic && store().getClip(item.clipId));
    if (task) {
      const resume = () => captions(task.clipId, task.language, undefined, task.jobId);
      void (task.jobId ? resume() : exclusive(resume)).catch(report);
    }
  }

  async function persistTask(clipId: string, next: CaptionTask | undefined, current: () => boolean) {
    try { await storage.saveCaptionTask(clipId, tasks.get(clipId)?.token, next, current); }
    catch { throw captionFailure("caption-storage"); }
    if (next) tasks.set(clipId, next);
    else tasks.delete(clipId);
  }

  async function automaticCaptions(request: AutomaticRequest) {
    ensureAvailable();
    const { call, expectedRevision, jobId, clipIds, language, cancel } = request;
    const service = bridge;
    if (!call.captionIntent || !service || service.signal.aborted) throw captionFailure("caption-connection");
    if (captionReview || captionProgress) throw captionFailure("caption-busy");
    const project = snapshot();
    const before = serializeDraft(project);
    const signal = AbortSignal.any([call.signal, service.signal, AbortSignal.timeout(Math.max(0, call.deadline - Date.now()))]);
    const current = () => !signal.aborted && !disposed && bridge === service && Date.now() < call.deadline &&
      !recovery && !pendingConflict && expectedRevision === revision && before === baseline &&
      before === serializeDraft(snapshot());
    const isCurrent = async () => current() && await call.isActive() && current();
    if (!current()) throw captionFailure("caption-stale");
    try {
      const { entries, totalBatches } = await transcribeSelection({
        ...request, update(value) {
          request.update(value);
          if (disposed) return;
          captionProgress = { ...value, cancel };
          changed();
        },
      }, { project, bridge: service, signal, isCurrent, tasks, save: (id, next) => persistTask(id, next, current) });
      return await exclusive(async () => {
        if (!await isCurrent()) throw captionFailure("caption-stale");
        const plan = store().prepareCloudCaptionBatch(entries);
        if (!plan) throw captionFailure("caption-srt");
        const completed = entries.flatMap(entry => tasks.get(entry.clipId) ?? []);
        try { revision = await storage.commit(plan.project, revision, current, 2, completed, plan.record); }
        catch { throw captionFailure("caption-storage"); }
        for (const entry of entries) tasks.delete(entry.clipId);
        const captionCount = entries.reduce((sum, entry) => sum + entry.cues.length, 0);
        lastCaption = { jobId, clipId: clipIds[0], language, totalBatches, captionCount, savedRevision: revision };
        applyCommitted(before, plan.project, () => {
          plan.apply();
          toast.success(zh() ? `已添加 ${captionCount} 条字幕，可撤销` : `Added ${captionCount} editable captions`);
        });
        return { captionCount, revision };
      });
    } catch (error) {
      const { code, message } = captionError(error);
      if (!disposed && !signal.aborted) toast.error(zh() ? "字幕未添加" : "Captions not added", message);
      throw captionFailure(code);
    } finally {
      captionProgress = undefined;
      if (!disposed) changed();
    }
  }

  async function captions(clipId: string, language: CaptionReview["language"], call?: Call, jobId?: string) {
    if (captionReview || captionProgress) throw new Error("Finish the current caption job first.");
    const service = bridge;
    if (!service || service.signal.aborted) throw new Error(zh() ? "请重新连接剪辑面板。" : "Reconnect the editing panel.");
    const clip = store().getClip(clipId);
    const media = clip && store().getMediaItem(clip.mediaId);
    if (!clip || !media?.blob || media.isPlaceholder || media.type === "image") {
      throw new Error(zh() ? "请选择有音频的本地片段。" : "Choose a local clip with audio.");
    }
    if (jobId) captionSourceDuration(clip, media);
    const project = snapshot();
    const impact = cloudCaptionImpact(project, clip);
    if (impact.locked) throw new Error(zh() ? "请先解锁片段和字幕轨道。" : "Unlock the clip and caption tracks first.");
    if (pendingConflict) throw new Error(zh() ? "请先处理草稿版本冲突。" : "Resolve the draft conflict first.");
    useTimelineStore.getState().pause();
    const original = serializeDraft(project);
    const signals = [service.signal];
    if (call) signals.push(call.signal, AbortSignal.timeout(Math.max(0, call.deadline - Date.now())));
    const active = AbortSignal.any(signals);
    // While a detached job is waiting for the service, allow unrelated edits.
    // Do not let a stale preview replace changed titles or retimed dialogue.
    const source = sourceKey(clip, media);
    const current = () => {
      if (disposed || active.aborted || bridge !== service || (call && Date.now() >= call.deadline)) return false;
      if (!jobId) return original === serializeDraft(snapshot());
      const target = store().getClip(clipId);
      const asset = target && store().getMediaItem(target.mediaId);
      return !!target && !!asset && !pendingConflict && !recovery && asset.blob === media.blob &&
        sourceKey(target, asset) === source && target.startTime === clip.startTime &&
        target.duration === clip.duration && target.speed === clip.speed && !target.reversed &&
        !target.speedKeyframes?.length && !target.freezeFrames?.length && !target.metadata?.audioDetached;
    };
    const isCurrent = async () => current() && (!call || await call.isActive()) && current();
    const dialog = new AbortController();
    const live = () => !dialog.signal.aborted && current();
    const checkpoint = tasks.get(clipId);
    const task = checkpoint && validTask(checkpoint) ? checkpoint : undefined;
    const prepareDraft = async () => {
      // Detached jobs allow editing. Never back up an older project against
      // the new revision if a save finished while the dialog was open.
      const draft = snapshot();
      const serialized = serializeDraft(draft);
      const version = revision;
      if (serialized !== baseline) {
        try { await storage.backup(draft, version, () => live() &&
          revision === version && serialized === serializeDraft(snapshot()), false); }
        catch { throw captionFailure("caption-backup"); }
      }
    };
    const persist = (next?: CaptionTask, currentRequest?: () => boolean) =>
      persistTask(clipId, next, () => live() && (!currentRequest || currentRequest()));
    const preview = await new Promise<Preview | undefined>(resolve => {
      const cancel = () => finish();
      function finish(value?: Preview) {
        active.removeEventListener("abort", cancel);
        dialog.abort();
        resolve(value);
      }
      captionReview = { bridge: service, clip, media, jobId, language: call ? language : task?.language ?? language,
        task, prepareDraft, persist, signal: dialog.signal, isCurrent, finish,
        replaceCount: impact.replaceIds.length, keptCount: impact.keptOverlapCount };
      active.addEventListener("abort", cancel, { once: true });
      changed();
      if (!current()) cancel();
    });
    captionReview = undefined;
    changed();
    if (!preview) {
      if (!disposed && call && Date.now() >= call.deadline && tasks.has(clipId)) {
        toast.warning(zh() ? "聊天请求已超时，识别进度已保留。" : "Chat timed out. Caption progress was saved.",
          zh() ? "选中片段，在「属性 → 字幕 → 云端自动字幕」中继续识别。" :
            "Select the clip and resume in Properties → Captions → Cloud auto-captions.");
      }
      return;
    }
    const saveReview = async () => {
      const reviewed = snapshot();
      const before = serializeDraft(reviewed);
      const unchanged = () => current() && before === serializeDraft(snapshot());
      const affected = (p: Project) => p.textClips?.filter(title => title.metadata?.captionSourceClipId === clipId);
      if (!await isCurrent() || (await service.settings(active)).version !== preview.version || !unchanged() ||
          (jobId && (JSON.stringify(affected(project)) !== JSON.stringify(affected(reviewed)) ||
            JSON.stringify(impact) !== JSON.stringify(cloudCaptionImpact(reviewed, clip))))) {
        throw new Error(zh() ? "草稿或字幕设置已变更，请重新生成。" : "Draft or service changed. Generate captions again.");
      }
      const plan = store().prepareCloudCaptions(clipId, preview.cues);
      if (!plan) throw new Error(zh() ? "无法应用字幕，请检查轨道和时间码。" : "Check the caption tracks and timing.");
      revision = await storage.commit(plan.project, revision, unchanged, 2, tasks.get(clipId), plan.record);
      tasks.delete(clipId);
      if (jobId) lastCaption = { jobId, clipId, language, totalBatches: captionBatchCount(clip.outPoint - clip.inPoint),
        captionCount: preview.cues.length, savedRevision: revision };
      applyCommitted(before, plan.project, () => {
        plan.apply();
        toast.success(zh() ? "已保存可编辑字幕" : "Editable captions saved");
      });
      return preview.cues.length;
    };
    return jobId ? exclusive(saveReview) : saveReview();
  }

  const unregister = registerPiDraftActions({
    save, dropFiles,
    cloudCaptions: async id => {
      await exclusive(() => captions(id, "auto")).catch(report);
    },
    async replaceMedia(id) {
      const type = store().getMediaItem(id)?.type;
      if (!type) return;
      picker(type, async ([file]) => {
        if (!file || disposed) return;
        await exclusive(async () => {
          const result = await store().replaceMediaAsset(id, file);
          if (!result.success) throw new Error(result.error?.message || "Replace failed");
        }).catch(report);
      });
    },
    separateAudio: async id => {
      const result = await store().separateAudio(id);
      if (!result.success) report(result.error?.message);
    },
  });

  function beforeUnload(event: BeforeUnloadEvent) {
    if (busy || state.dirty || captionReview || captionProgress) event.preventDefault();
  }
  window.addEventListener("beforeunload", beforeUnload);

  return {
    mcp,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    getState: () => state,
    getInputReader: () => bridge?.readInput?.bind(bridge),
    markOperationChange: () => markOperationChange?.(),
    getCaptionTasks: () => [...tasks.values()].filter(task => validTask(task) && store().getClip(task.clipId)),
    getConnectionSignal: () => bridge?.signal,
    automaticCaptions,
    getLastCaption: () => lastCaption,
    setCaptionBridge(value: CaptionBridge) {
      bridge = value;
      promptToResume();
    },
    save, saveLegacy, reload, pickFiles, resolveRecovery, commitOperation,
    runOperation: executeOperation,
    async execute(command: unknown, call: Call & { captionJobId?: string }) {
      // Only the in-process job manager supplies this ID. It is never parsed
      // from model arguments, and does not grant upload or save permissions.
      if (call.captionJobId) {
        ensureAvailable();
        if (call.signal.aborted || Date.now() >= call.deadline) throw new Error("The edit has expired.");
        const previous = snapshot();
        if (serializeDraft(previous) !== baseline) throw new Error("Save your manual changes before starting captions.");
        const plan = planEdit(previous, revision, command);
        if (!plan.caption) throw new Error("Expected a caption request.");
        const count = await captions(plan.caption.clipId, plan.caption.language, call, call.captionJobId);
        if (!count) throw new Error("The caption request was cancelled.");
        return { ...plan.result, revision, captionCount: count };
      }
      // A clean read is synchronous and cannot race a mutation. Toggling
      // inert on the entire editor twice here stalls large playing timelines.
      // A dirty read still needs the exclusive save and consent flow below.
      if (command && typeof command === "object" && "action" in command && command.action === "read") {
        ensureAvailable();
        const project = snapshot();
        if (serializeDraft(project) === baseline) {
          if (call.signal.aborted || Date.now() >= call.deadline) throw new Error("The edit has expired.");
          return planEdit(project, revision, command).result;
        }
      }
      return exclusive(async () => {
        const previous = snapshot();
        const original = serializeDraft(previous);
        const current = () => !disposed && !call.signal.aborted && Date.now() < call.deadline &&
          original === serializeDraft(snapshot());
        if (!current()) throw new Error("The edit has expired.");
        if (original !== baseline) {
          if (pendingConflict || !command || typeof command !== "object" ||
              !("action" in command) || command.action !== "read") {
            throw new Error("Save your manual changes in the editor before using AI edits.");
          }
          // Validate the exact read request before showing a consent dialog.
          const read = planEdit(previous, revision + 1, command);
          if (!await confirmSaveForRead(previous.name, call)) throw new Error("Save your manual changes before reading.");
          if (!current() || !(await call.isActive()) || !current()) throw new Error("The read is no longer current.");
          revision = await storage.commit(previous, revision, current);
          baseline = original;
          if (!current() || !(await call.isActive()) || !current()) throw new Error("The read is no longer current.");
          return read.result;
        }
        const plan = planEdit(previous, revision, command, {
          trackName: defaultMediaTrackName,
          placementId(inputId, media) {
            const source = imported.get(inputId);
            if (!source || source.mediaId !== media.id || source.sourceRevision !== media.sourceRevision) {
              throw new Error("Import this attachment before placing it on the timeline.");
            }
            // The host rotates access tokens on reconnection. Persist only a
            // turn-specific placement id, never a file capability or path.
            const key = /^([0-9a-f]{64})\./.exec(inputId)?.[1] ?? inputId;
            return uuid(JSON.stringify([previous.id, media.id, media.sourceRevision, key]), uuid.URL);
          },
          splitRetimed(clip, time, rightId) {
            const duration = speedForClip(clip).getEffectiveDuration(clip.id);
            if (!Number.isFinite(duration) || Math.abs(duration - clip.duration) > 1e-6) return;
            return splitClipAt(clip, time, rightId);
          },
        });
        if (plan.inputId) return importInput(plan.inputId, previous, original, call, current);
        if (plan.caption) {
          const count = await captions(plan.caption.clipId, plan.caption.language, call);
          if (!count) throw new Error("The caption request was cancelled.");
          return { ...plan.result, captionCount: count };
        }
        const project = plan.project;
        if (!project) return plan.result;
        if (plan.review) {
          useTimelineStore.getState().pause();
          if (!await confirmRemoval(plan.review, call)) throw new Error("The deletion was not confirmed.");
        }
        if (!current() || !(await call.isActive()) || !current()) throw new Error("The edit is no longer current.");
        const label = chatEditLabel(plan.result.action);
        const batch = plan.captionEdit && { ...plan.captionEdit, before: previous, after: project };
        revision = await storage.commit(project, revision, current, 2, undefined,
          history => recordTrackEdit(history, previous.timeline.tracks, project.timeline.tracks, label, batch));
        applyCommitted(original, project, () => {
          useTimelineStore.getState().pause();
          store().applyTrackEdit(project.timeline.tracks, label, project.modifiedAt, batch);
        });
        return plan.result;
      });
    },
    dispose() {
      disposed = true;
      mcp.dispose();
      imported.clear();
      captionReview?.finish();
      clearTimeout(backupTimer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("beforeunload", beforeUnload);
      off();
      unregister();
      storage.close();
      listeners.clear();
    },
  };
}
