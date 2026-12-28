import { playbackProject } from "../stores/project/media-jobs";
import { type Project, speedForClip, splitClipAt } from "@openreel/core";
import { planEdit } from "../../../../../src/edits/index.js";
import { useEngineStore } from "../stores/engine-store";
import { useProjectStore } from "../stores/project-store";
import { useUIStore } from "../stores/ui-store";
import { useTimelineStore } from "../stores/timeline-store";
import { toast } from "../stores/notification-store";
import { registerPiDraftActions } from "../pi/environment";
import { setPiEditorLocale, usesChinesePiEditorCopy as zh } from "../pi/editor-copy-runtime";
import { serializeDraft } from "./draft";
import { importFiles, picker } from "./media";
import { hydrateMediaThumbnails } from "./media-queue";
import { compareDrafts } from "./draft-comparison";
import { openStorage, type Recovery, type Session } from "./storage";
import { confirmRemoval, confirmSaveForRead, type Call } from "./review";
import { captionFailure, validTask, type CaptionTask, type CaptionBridge, type CaptionReview, type Preview } from "./caption-batches";
import { cloudCaptionImpact } from "../stores/project/subtitle-slice";

const store = useProjectStore.getState;
const snapshot = () => store().getFullProject();

export async function createSession(scope: Session) {
  setPiEditorLocale(scope.locale);
  document.documentElement.lang = zh() ? "zh-CN" : "en";
  const storage = await openStorage(scope);
  let revision = 0;
  let baseline = "";
  let busy = false;
  let disposed = false;
  let pendingConflict: Project | undefined;
  let recovery: Recovery | undefined;
  let recoveryDetails: string | undefined;
  let backupTimer: ReturnType<typeof setTimeout> | undefined;
  let backupError = false;
  let bridge: CaptionBridge | undefined;
  let captionReview: CaptionReview | undefined;
  const tasks = new Map<string, CaptionTask>();
  let state: { dirty: boolean; busy: boolean; revision: number; recoveryDetails?: string; captionReview?: CaptionReview } =
    { dirty: false, busy, revision };
  const listeners = new Set<() => void>();

  function changed() {
    const dirty = serializeDraft(snapshot()) !== baseline;
    if (dirty === state.dirty && state.busy === busy && state.revision === revision &&
        state.recoveryDetails === recoveryDetails && state.captionReview === captionReview) return;
    state = { dirty, busy, revision, ...(recoveryDetails ? { recoveryDetails } : {}), ...(captionReview ? { captionReview } : {}) };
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
          error instanceof Error ? error.message : String(error));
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

  function report(error: unknown) {
    toast.error(zh() ? "操作未完成" : "Operation failed",
      error instanceof Error ? error.message : String(error));
  }

  async function resolveRecovery(restore: boolean) {
    await exclusive(async () => {
      if (!recovery) return;
      if (restore) {
        const original = snapshot();
        const savedBaseline = baseline;
        install(recovery.project);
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

  function promptToResume() {
    if (disposed || busy || recovery || pendingConflict || !bridge || bridge.signal.aborted) return;
    const task = [...tasks.values()].filter(validTask).sort((a, b) => b.updatedAt - a.updatedAt)
      .find(item => store().getClip(item.clipId));
    if (task) void exclusive(() => captions(task.clipId, task.language)).catch(report);
  }

  async function captions(clipId: string, language: CaptionReview["language"], call?: Call) {
    const service = bridge;
    if (!service || service.signal.aborted) throw new Error(zh() ? "请重新连接剪辑面板。" : "Reconnect the editing panel.");
    const clip = store().getClip(clipId);
    const media = clip && store().getMediaItem(clip.mediaId);
    if (!clip || !media?.blob || media.isPlaceholder || media.type === "image") {
      throw new Error(zh() ? "请选择有音频的本地片段。" : "Choose a local clip with audio.");
    }
    const project = snapshot();
    const impact = cloudCaptionImpact(project, clip);
    if (impact.locked) throw new Error(zh() ? "请先解锁片段和字幕轨道。" : "Unlock the clip and caption tracks first.");
    if (pendingConflict) throw new Error(zh() ? "请先处理草稿版本冲突。" : "Resolve the draft conflict first.");
    useTimelineStore.getState().pause();
    const original = serializeDraft(project);
    const signals = [service.signal];
    if (call) signals.push(call.signal, AbortSignal.timeout(Math.max(0, call.deadline - Date.now())));
    const active = AbortSignal.any(signals);
    const current = () => !disposed && !active.aborted && bridge === service &&
      (!call || Date.now() < call.deadline) && original === serializeDraft(snapshot());
    const isCurrent = async () => current() && (!call || await call.isActive()) && current();
    const dialog = new AbortController();
    const live = () => !dialog.signal.aborted && current();
    const checkpoint = tasks.get(clipId);
    const task = checkpoint && validTask(checkpoint) ? checkpoint : undefined;
    const prepareDraft = async () => {
      // The regular recovery timer is paused while the review owns the editor.
      if (original !== baseline) {
        try { await storage.backup(project, revision, live, false); }
        catch { throw captionFailure("caption-backup"); }
      }
    };
    const persist = async (next?: CaptionTask) => {
      try { await storage.saveCaptionTask(clipId, tasks.get(clipId)?.token, next, live); }
      catch { throw captionFailure("caption-storage"); }
      if (next) tasks.set(clipId, next);
      else tasks.delete(clipId);
    };
    const preview = await new Promise<Preview | undefined>(resolve => {
      const cancel = () => finish();
      function finish(value?: Preview) {
        active.removeEventListener("abort", cancel);
        dialog.abort();
        resolve(value);
      }
      captionReview = { bridge: service, clip, media, language: call ? language : task?.language ?? language,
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
    if (!await isCurrent() || (await service.settings(active)).version !== preview.version || !current()) {
      throw new Error(zh() ? "草稿或字幕设置已变更，请重新生成。" : "Draft or service changed. Generate captions again.");
    }
    const plan = store().prepareCloudCaptions(clipId, preview.cues);
    if (!plan) throw new Error(zh() ? "无法应用字幕，请检查轨道和时间码。" : "Check the caption tracks and timing.");
    revision = await storage.commit(plan.project, revision, current, 2, tasks.get(clipId));
    tasks.delete(clipId);
    if (!disposed && original === serializeDraft(snapshot())) {
      plan.apply();
      baseline = serializeDraft(snapshot());
      toast.success(zh() ? "已保存可编辑字幕" : "Editable captions saved");
    } else if (!disposed) {
      pendingConflict = plan.project;
      baseline = serializeDraft(plan.project);
      toast.warning(zh() ? "已保留手动修改，请检查最新草稿" : "Check the latest draft before saving.");
    }
    return preview.cues.length;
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
    if (busy || state.dirty) event.preventDefault();
  }
  window.addEventListener("beforeunload", beforeUnload);

  return {
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    getState: () => state,
    setCaptionBridge(value: CaptionBridge) {
      bridge = value;
      promptToResume();
    },
    save, saveLegacy, reload, pickFiles, resolveRecovery,
    async execute(command: unknown, call: Call) {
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
          splitRetimed(clip, time, rightId) {
            const duration = speedForClip(clip).getEffectiveDuration(clip.id);
            if (!Number.isFinite(duration) || Math.abs(duration - clip.duration) > 1e-6) return;
            return splitClipAt(clip, time, rightId);
          },
        });
        if (plan.caption) {
          const count = await captions(plan.caption.clipId, plan.caption.language, call);
          if (!count) throw new Error("The caption request was cancelled.");
          return { ...plan.result, captionCount: count };
        }
        if (!plan.project) return plan.result;
        if (plan.review) {
          useTimelineStore.getState().pause();
          if (!await confirmRemoval(plan.review, call)) throw new Error("The deletion was not confirmed.");
        }
        if (!current() || !(await call.isActive()) || !current()) throw new Error("The edit is no longer current.");
        revision = await storage.commit(plan.project, revision, current);
        if (!disposed && original === serializeDraft(snapshot())) {
          useTimelineStore.getState().pause();
          store().applyTrackEdit(plan.project.timeline.tracks,
            (zh() ? "对话剪辑 · " : "Chat edit · ") + plan.result.action, plan.project.modifiedAt);
          baseline = serializeDraft(snapshot());
          changed();
        } else if (!disposed) {
          // Don't overwrite newer input if it arrived during IndexedDB commit.
          pendingConflict = plan.project;
          baseline = serializeDraft(plan.project);
          toast.warning(zh() ? "已保留手动修改，请检查最新草稿" : "Check the latest draft before saving.");
        }
        return plan.result;
      });
    },
    dispose() {
      disposed = true;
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
