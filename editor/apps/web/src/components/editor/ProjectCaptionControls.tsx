import { useRef } from "react";
import { Captions } from "@/icons/lucide-compat";
import { useProjectStore } from "../../stores/project-store";
import { isCaptionsTrack } from "../../stores/project/subtitle-slice";
import { CAPTION_FORMATS, importCaptionFile } from "./caption-file";

export function ProjectCaptionControls() {
  const input = useRef<HTMLInputElement>(null);
  const tracks = useProjectStore(state => state.project.timeline.tracks);
  const captions = tracks.filter(isCaptionsTrack);
  const applyPreset = useProjectStore(state => state.applySubtitleStylePreset);
  const label = captions.some(track => track.locked) ? "Style unlocked captions" : "Style all captions";
  return (
    <div className="flex flex-wrap items-center gap-2 px-4 py-2 text-xs">
      <input
        ref={input}
        aria-label="Project caption file"
        hidden
        type="file"
        accept={CAPTION_FORMATS}
        onChange={event => importCaptionFile(event.currentTarget)}
      />
      <button
        type="button"
        title="Import SRT or VTT at project timecodes without binding to a clip"
        className="flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-fg hover:bg-hover"
        onClick={() => input.current?.click()}
      >
        <Captions size={14} aria-hidden />
        Import captions
      </button>
      {captions.some(track => !track.locked) && (
        <select
          aria-label={label}
          className="h-7 min-w-0 rounded-md border border-border bg-bg-1 px-1 text-fg-2"
          value=""
          onChange={event => void applyPreset(event.currentTarget.value)}
        >
          <option value="" disabled>{label}</option>
          <option value="classic">Classic</option>
          <option value="modern">Modern</option>
          <option value="cinematic">Cinematic</option>
          <option value="bold">Bold</option>
          <option value="minimal">Minimal</option>
        </select>
      )}
    </div>
  );
}
