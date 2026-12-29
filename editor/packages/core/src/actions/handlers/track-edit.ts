import type { Track } from "../../types/timeline";
import type { TextClip } from "../../text/types";
import type { Project } from "../../types/project";
import type { Action } from "../../types/actions";
import type { MutableTimeline } from "../../utils/immutable-updates";
import type { ActionHistory } from "../action-history";
import { registerActionHandler } from "../registry";

interface TrackPatch {
  ids: string[];
  rows: { index: number; track: Track }[];
  captions?: {
    remove?: string[];
    restore?: { index: number; clip: TextClip }[];
    styles?: Array<[string, Pick<TextClip["style"], "fontFamily" | "fontSize" | "color" | "backgroundColor">]>;
    capabilities?: Project["capabilities"];
    minimumReaderVersion?: string;
  };
}

// History-only operation. Neither the host nor imported edit requests may
// supply arbitrary rows. Snapshots include affected tracks, never media bytes.
registerActionHandler({
  type: "timeline/restoreTracks",
  validate: () => ({ valid: false, errors: [{ code: "INVALID_PARAMS", message: "Internal history operation" }] }),
  invert: () => null,
  apply(action, project) {
    const { ids, rows, captions } = action.params as unknown as TrackPatch;
    const tracks = project.timeline.tracks.filter(track => !ids.includes(track.id));
    for (const { index, track } of rows) tracks.splice(index, 0, structuredClone(track));
    (project.timeline as MutableTimeline).tracks = tracks;
    if (captions) {
      const remove = new Set(captions.remove);
      const styles = new Map(captions.styles);
      const textClips = (project.textClips ?? []).filter(clip => !remove.has(clip.id)).map(clip => {
        const patch = styles.get(clip.id);
        return patch ? { ...clip, style: { ...clip.style, ...patch } } : clip;
      });
      // Replaced captions may be interleaved with unrelated overlays.
      for (const { index, clip } of captions.restore ?? []) textClips.splice(index, 0, structuredClone(clip));
      Object.assign(project, {
        textClips,
        capabilities: captions.capabilities,
        minimumReaderVersion: captions.minimumReaderVersion,
      });
    }
  },
});

export function recordTrackEdit(
  history: ActionHistory, before: Track[], after: Track[], label: string,
  batch?: { added?: TextClip[]; removed?: ReadonlySet<string>; styled?: ReadonlySet<string>; before: Project; after: Project },
) {
  const next = new Map(after.map(track => [track.id, track]));
  const changed = new Set<string>();
  for (const track of before) {
    if (next.get(track.id) !== track) changed.add(track.id);
    next.delete(track.id);
  }
  for (const id of next.keys()) changed.add(id);
  if (!changed.size && !batch?.added?.length && !batch?.removed?.size && !batch?.styled?.size) return;
  const styles = (project: Project): NonNullable<TrackPatch["captions"]>["styles"] =>
    batch?.styled && project.textClips
      ?.filter(clip => batch.styled!.has(clip.id))
      .map(({ id, style: { fontFamily, fontSize, color, backgroundColor } }) =>
        [id, { fontFamily, fontSize, color, backgroundColor }]);
  const snapshot = (tracks: Track[], captions?: TrackPatch["captions"]): Action => ({
    type: "timeline/restoreTracks", id: crypto.randomUUID(), timestamp: Date.now(),
    params: {
      label, ids: [...changed], captions,
      rows: tracks.flatMap((track, index) =>
        changed.has(track.id) ? [{ index, track: structuredClone(track) }] : []),
    },
  });
  const addedIds = batch?.added && new Set(batch.added.map(clip => clip.id));
  const positions = (project: Project, ids?: ReadonlySet<string>) =>
    ids && project.textClips?.flatMap((clip, index) =>
      ids.has(clip.id) ? [{ index, clip: structuredClone(clip) }] : []);
  history.push(
    snapshot(after, batch && {
      remove: batch.removed && [...batch.removed],
      restore: positions(batch.after, addedIds), styles: styles(batch.after), capabilities: batch.after.capabilities,
      minimumReaderVersion: batch.after.minimumReaderVersion,
    }),
    snapshot(before, batch && {
      restore: positions(batch.before, batch.removed),
      remove: addedIds && [...addedIds], styles: styles(batch.before), capabilities: batch.before.capabilities,
      minimumReaderVersion: batch.before.minimumReaderVersion,
    }),
  );
}
