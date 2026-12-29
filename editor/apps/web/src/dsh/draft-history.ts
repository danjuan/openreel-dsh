import { ActionHistory, type Action, type HistoryEntry, type MediaItem } from "@openreel/core";
import { useProjectStore, type ProjectState } from "../stores/project-store";

type LocalStacks = Pick<ProjectState,
  "clipUndoStack" | "clipRedoStack" | "templateUndoStack" | "templateRedoStack" | "redoJournal">;
export type DraftHistory = LocalStacks & {
  version: 1;
  projectId: string;
  undo: HistoryEntry[];
  redo: HistoryEntry[];
};
export type PendingStage = (history: ActionHistory) => void;

// Imports and caption/chat plans publish to the store only after IndexedDB
// commits. Record the same stage on a private cursor in that transaction.
export function captureHistory(projectId: string, stage?: PendingStage): DraftHistory {
  const state = useProjectStore.getState();
  const { actionHistory, clipUndoStack, clipRedoStack, templateUndoStack, templateRedoStack, redoJournal } = state;
  const cursor = new ActionHistory(actionHistory.getMaxHistorySize());
  cursor.restoreEntries(actionHistory.getHistoryEntries(), actionHistory.getRedoEntries());
  stage?.(cursor);
  return { version: 1, projectId, undo: cursor.getHistoryEntries(), redo: cursor.getRedoEntries(),
    clipUndoStack, templateUndoStack, clipRedoStack: stage ? [] : clipRedoStack,
    templateRedoStack: stage ? [] : templateRedoStack, redoJournal: stage ? [] : redoJournal };
}

export function validHistory(value: DraftHistory | undefined, id: string): value is DraftHistory {
  if (!value || value.version !== 1 || value.projectId !== id) return false;
  const action = (a: Action) => !!a && typeof a.type === "string" && typeof a.id === "string" &&
    !!a.params && typeof a.params === "object";
  const entries = (list: HistoryEntry[]) => Array.isArray(list) && list.every(e => e && Number.isFinite(e.timestamp) &&
    action(e.action) && (e.inverseAction === null || action(e.inverseAction)));
  return entries(value.undo) && entries(value.redo) &&
    [value.clipUndoStack, value.clipRedoStack, value.templateUndoStack, value.templateRedoStack].every(list =>
      Array.isArray(list) && list.every(entry => entry && Number.isFinite(entry.timestamp))) &&
    Array.isArray(value.redoJournal) && value.redoJournal.every(t => ["action", "clip", "template"].includes(t));
}

export function restoreHistory(value?: DraftHistory) {
  const state = useProjectStore.getState();
  if (!validHistory(value, state.project.id)) return;
  const { undo, redo, clipUndoStack, clipRedoStack, templateUndoStack, templateRedoStack, redoJournal } = value;
  state.actionHistory.restoreEntries(undo, redo);
  useProjectStore.setState({ clipUndoStack, clipRedoStack, templateUndoStack, templateRedoStack, redoJournal });
}

// Only restore/replace carry source material. Keep a separate reference for
// each source revision. Rename actions must retain their own historical name.
export function historyMedia(history: DraftHistory | undefined): MediaItem[] {
  const items: MediaItem[] = [];
  if (!history) return items;
  for (const entry of [...history.undo, ...history.redo]) {
    for (const a of [entry.action, entry.inverseAction]) {
      if (a?.type !== "media/restore" && a?.type !== "media/replace") continue;
      const item = (a.params as { mediaItem?: MediaItem }).mediaItem;
      if (item?.id && !item.isPlaceholder) items.push(item);
    }
  }
  return items;
}

export function mediaMetadata(item: MediaItem): MediaItem {
  return { ...item, fileHandle: null, blob: null, thumbnailUrl: null, waveformData: null,
    filmstripThumbnails: undefined, openReelMediaUrl: undefined };
}

export function historyMetadata(history: DraftHistory): DraftHistory {
  function strip(a: Action): Action {
    if (a.type !== "media/restore" && a.type !== "media/replace") return a;
    const params = a.params as { mediaItem: MediaItem };
    return { ...a, params: { ...params, mediaItem: mediaMetadata(params.mediaItem) } };
  }
  const entry = (e: HistoryEntry) => ({ ...e, action: strip(e.action), inverseAction: e.inverseAction && strip(e.inverseAction) });
  return { ...history, undo: history.undo.map(entry), redo: history.redo.map(entry) };
}
