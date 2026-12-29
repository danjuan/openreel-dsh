import type { Clip, Project, Track } from "@openreel/core";
import { useProjectStore } from "../stores/project-store";
import type { CaptionBridge } from "./caption-batches";
import { serializeDraft } from "./draft";
import { readFile } from "./media-input";
import { parse3dlLUT, parseCubeLUT } from "../components/editor/inspector/lut-file";
import { checkParams, operation, type Args } from "./operation-schema";
import type { Call } from "./review";

type Editor = {
  getInputReader(): CaptionBridge["readInput"];
  getConnectionSignal(): AbortSignal | undefined;
  markOperationChange(): void;
};
const store = useProjectStore.getState;
const replacement = { mediaId: "string", inputId: "string" };

// A media replacement also changes the picture inside a locked composition
// or nested sequence, even when the top-level clip is a synthetic shell.
function assertWritable(project: Project, mediaId: string) {
  const refs = new Set([mediaId]);
  const scenes = new Set(project.motionCompositions?.filter(scene =>
    scene.assets?.some(item => item.mediaId === mediaId) ||
    scene.audioClips?.some(item => item.mediaId === mediaId)).map(scene => scene.id));
  const uses = (clip: Clip) => refs.has(clip.mediaId) || (typeof clip.metadata?.motionCompositionId === "string" &&
    scenes.has(clip.metadata.motionCompositionId));
  const locked = (track: Track) => track.locked && track.clips.some(uses);
  const nested = project.compoundClips ?? [];
  let previous;
  do {
    previous = refs.size;
    for (const { id, content } of nested) {
      if (content.clips.some(uses) || content.tracks.some(track => track.clips.some(uses))) refs.add("compound:" + id);
    }
  } while (refs.size > previous);
  if (project.timeline.tracks.some(locked) || nested.some(item => item.content.tracks.some(locked))) {
    throw new Error("Unlock the tracks using this media before replacing it.");
  }
}

function fileText(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read the selected file."));
    reader.readAsText(file);
  });
}

export function createFileOperations(editor: Editor, activeCall: () => Call | undefined) {
  function request() {
    const call = activeCall();
    const read = editor.getInputReader();
    const bridge = editor.getConnectionSignal();
    if (!call || !read || !bridge || bridge.aborted) throw new Error("Reconnect the editor to access this attachment.");
    const { actionExecutor } = store();
    const signal = AbortSignal.any([call.signal, bridge, AbortSignal.timeout(Math.max(0, call.deadline - Date.now()))]);
    const current = () => !signal.aborted && Date.now() < call.deadline && activeCall() === call &&
      editor.getConnectionSignal() === bridge && store().actionExecutor === actionExecutor;
    const initial = serializeDraft(store().getFullProject());
    const unchanged = () => current() && initial === serializeDraft(store().getFullProject());
    return {
      current, unchanged,
      async file(inputId: string) {
        return (await readFile(inputId, read, signal, current)).file;
      },
      async check() {
        if (!current() || !await call.isActive() || !unchanged()) {
          throw new Error("The draft or request changed during file import. Read the draft again.");
        }
      },
    };
  }

  return {
    "color.loadLUT": operation("edit",{ inputId:"string",clipId:"string",intensity:"number 0 1?" },async data => {
      const transfer = request();
      const file = await transfer.file(String(data.inputId));
      if (!/\.(?:cube|3dl)$/i.test(file.name)) throw new Error("Choose a .cube or .3dl attachment.");
      const parse = /\.cube$/i.test(file.name) ? parseCubeLUT : parse3dlLUT;
      const lut = parse(await fileText(file));
      await transfer.check();
      return store().updateColorGrading(String(data.clipId),{lut:{ ...lut,intensity:Number(data.intensity ?? 1) }});
    }),
    "color.lutIntensity": operation("edit",{ clipId:"string",intensity:"number 0 1" },data => {
      const id = String(data.clipId);
      const lut = store().getColorGrading(id).lut;
      if (!lut) throw new Error("Load a LUT before changing its intensity.");
      return store().updateColorGrading(id,{lut:{...lut,intensity:Number(data.intensity)}});
    }),
    "color.removeLUT": operation("review",{ clipId:"string" },data =>
      store().updateColorGrading(String(data.clipId),{lut:undefined})),
    "media.replace": operation("review", { ...replacement, additional: "array?" }, async data => {
      const project = store().getFullProject();
      const targets = [{ mediaId: data.mediaId, inputId: data.inputId }, ...(data.additional as Args[] ?? [])];
      const seen = new Set<string>();
      for (const target of targets) {
        if (!target || typeof target !== "object" || Array.isArray(target)) throw new Error("Invalid replacement.");
        checkParams(replacement, target);
        const id = String(target.mediaId);
        if (seen.has(id) || !store().getMediaItem(id)) throw new Error("Use each current media ID once.");
        seen.add(id);
        assertWritable(project, id);
      }
      // An incomplete relink cannot be saved. Repair all missing originals
      // within the same confirmed operation and the same undo group.
      if (project.mediaLibrary.items.some(item => (item.isPlaceholder || !item.blob) && !seen.has(item.id))) {
        throw new Error("Relink all missing media together using additional [{ mediaId, inputId }].");
      }
      const transfer = request();
      const files = [];
      for (const target of targets) {
        const file = await transfer.file(String(target.inputId));
        const item = store().getMediaItem(String(target.mediaId));
        if (!item || !file.type.startsWith(item.type + "/")) throw new Error("Choose the same type of media.");
        files.push({ id: item.id, file });
      }
      await transfer.check();
      for (const { id, file } of files) {
        const original = serializeDraft(store().getFullProject());
        const result = await store().replaceMediaAsset(id, file, undefined,
          () => transfer.current() && original === serializeDraft(store().getFullProject()));
        if (!result.success) throw new Error("Check the replacement format, length and audio tracks.");
        editor.markOperationChange();
      }
      return { id: data.mediaId };
    }),
    "captions.importFile": operation("edit", { inputId: "string", clipId: "string?", maxWordsPerLine: "integer 2 11?",
      timeBase: "clip|timeline?" },
      async data => {
        const sourceClipId = data.clipId as string | undefined;
        const timeBase = data.timeBase as "clip" | "timeline" | undefined;
        if (timeBase === "clip" && !sourceClipId) throw new Error("Choose a clip for relative subtitle timing.");
        if (sourceClipId) {
          const source = store().project.timeline.tracks.find(row => row.clips.some(clip => clip.id === sourceClipId));
          if (!source || source.locked) throw new Error("Choose a clip on an unlocked track.");
        }
        const transfer = request();
        const file = await transfer.file(String(data.inputId));
        if (!/\.(srt|vtt)$/i.test(file.name)) throw new Error("Choose an SRT or WebVTT attachment.");
        const content = await fileText(file);
        await transfer.check();
        // Match the inspector's five-word default only for a clip import.
        const maxWordsPerLine = data.maxWordsPerLine as number | undefined;
        const previous = store().getAllTextClips().length;
        const result = await store().importSRT(content, {
          sourceClipId, maxWordsPerLine: maxWordsPerLine ?? (sourceClipId ? 5 : undefined),
          timeBase: timeBase ?? (sourceClipId ? "clip" : "timeline"),
        }, transfer.unchanged);
        if (!result.success) throw new Error("Check the SRT or WebVTT timing and the caption track lock.");
        return { skipped: result.errors.length, captionCount: store().getAllTextClips().length - previous };
      }),
  };
}
