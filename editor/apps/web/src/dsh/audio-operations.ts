import { resolveAudibleAudioTarget, trackHasAudioItems } from "@openreel/core";
import { analyzeDucking, DEFAULT_SETTINGS, isAudioDuckingSettings, PRESET_CONFIGS } from "../components/editor/inspector/audio-ducking";
import { useProjectStore } from "../stores/project-store";
import { serializeDraft } from "./draft";
import { operation, string, target } from "./operation-schema";

const store = useProjectStore.getState;
const invalidate = () => window.dispatchEvent(new CustomEvent("openreel:preview-invalidate"));

export function audibleTarget(clipId: string) {
  const selected = store().getClip(clipId);
  if (!selected) throw new Error("Choose a video or audio clip.");
  const timeline = store().project.timeline;
  const clip = resolveAudibleAudioTarget(selected, timeline);
  if (timeline.tracks.some(row => row.locked && (row.id === clip.trackId || row.id === selected.trackId))) {
    throw new Error("Unlock the selected and linked audio tracks first.");
  }
  return clip;
}

export const audioOperations = {
  "audio.duck": operation("edit", {
    ...target, sourceTrackId: "string", preset: "subtle|moderate|aggressive|podcast?",
    threshold: "number -50 -10?", reduction: "number 0 1?",
    attack: "number 0.01 0.5?", release: "number 0.1 1?", holdTime: "number 0 0.5?",
  }, async data => {
    const selected = string(data, "clipId");
    const clip = audibleTarget(selected);
    const { project, actionExecutor } = store();
    const track = project.timeline.tracks.find(row => row.id === data.sourceTrackId);
    if (!track || track.id === clip.trackId || !trackHasAudioItems(project, track.id) ||
        track.clips.every(item => item.id === selected || item.id === clip.id)) {
      throw new Error("Select a trigger track containing other audio or video clips.");
    }
    const saved = clip.metadata?.audioDucking;
    const settings = {
      ...(isAudioDuckingSettings(saved) ? saved : DEFAULT_SETTINGS),
      ...PRESET_CONFIGS.find(preset => preset.id === data.preset)?.settings,
      enabled: true, sourceTrackId: track.id,
    };
    for (const key of ["threshold", "reduction", "attack", "release", "holdTime"] as const) {
      if (typeof data[key] === "number") settings[key] = data[key];
    }
    const before = serializeDraft(store().getFullProject());
    const points = await analyzeDucking(project, clip, track, settings);
    if (actionExecutor !== store().actionExecutor || before !== serializeDraft(store().getFullProject())) {
      throw new Error("The draft changed during audio analysis.");
    }
    if (!store().setClipAudioDucking(clip.id, settings, points)) throw new Error("Could not apply audio ducking.");
    invalidate();
    return { id: clip.id };
  }),
  "audio.preview": operation("view", { ...target, mode: "original|cleaned", effectId: "string?" }, data => {
    const clip = audibleTarget(string(data, "clipId"));
    const effect = store().getAudioEffects(clip.id).find(item => item.type === "noiseReduction" &&
      (data.effectId === undefined || item.id === data.effectId));
    if (!effect || !store().setAudioEffectPreviewBypass(clip.id, effect.id, data.mode === "original")) {
      throw new Error("Choose a clip with an existing noise reduction effect.");
    }
    invalidate();
    return { id: effect.id };
  }),
};
