import type { Project } from "@openreel/core";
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
import { openStorage, type Session } from "./storage";
import { confirmRemoval, confirmSaveForRead, type Call } from "./review";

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
  let pendingConflict = false;
  let state = { dirty: false, busy, revision };
  const listeners = new Set<() => void>();

  function changed() {
    const dirty = serializeDraft(snapshot()) !== baseline;
    if (dirty === state.dirty && state.busy === busy && state.revision === revision) return;
    state = { dirty, busy, revision };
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
    pendingConflict = false;
    revision = saved?.revision ?? 0;
    install(saved?.project);
    if (saved) void hydrateMediaThumbnails(() => !disposed);
  }

  try {
    await useEngineStore.getState().initialize();
    await load();
  } catch (error) {
    storage.close();
    throw error;
  }
  const off = useProjectStore.subscribe((next, previous) => {
    if (next.project !== previous.project) changed();
  });

  async function exclusive<T>(run: () => Promise<T>) {
    if (disposed || busy || useUIStore.getState().exportState.isExporting) {
      throw new Error("The editor is busy or closed. Try again when it is ready.");
    }
    busy = true;
    changed();
    try {
      return await run();
    } finally {
      busy = false;
      if (!disposed) changed();
    }
  }

  function report(error: unknown) {
    toast.error(zh() ? "操作未完成" : "Operation failed",
      error instanceof Error ? error.message : String(error));
  }

  async function save() {
    await exclusive(async () => {
      if (pendingConflict && !window.confirm(zh()
        ? "对话修改已另存为新版本。用当前手动修改覆盖它？取消会保留本地未保存的修改，重新载入会丢弃这些修改。"
        : "A newer chat edit is saved. Replace it with your manual changes? Cancel to keep both until you reload.")) return;
      const project = snapshot();
      const before = serializeDraft(project);
      revision = await storage.commit(project, revision, () => !disposed && before === serializeDraft(snapshot()));
      pendingConflict = false;
      baseline = before;
    }).catch(report);
  }
  async function reload() {
    if (state.dirty && !window.confirm(zh() ? "放弃未保存的更改并重新载入？" : "Discard unsaved changes and reload?")) return;
    await exclusive(load).catch(report);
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

  const unregister = registerPiDraftActions({
    save, dropFiles,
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
    save, saveLegacy, reload, pickFiles,
    async execute(command: unknown, call: Call) {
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
        const plan = planEdit(previous, revision, command);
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
          pendingConflict = true;
          baseline = serializeDraft(plan.project);
          toast.warning(zh() ? "已保留手动修改，请检查最新草稿" : "Check the latest draft before saving.");
        }
        return plan.result;
      });
    },
    dispose() {
      disposed = true;
      window.removeEventListener("beforeunload", beforeUnload);
      off();
      unregister();
      storage.close();
      listeners.clear();
    },
  };
}
