import { useState, type KeyboardEvent } from "react";
import { SlidersHorizontal, Repeat } from "@/icons/lucide-compat";
import { ToolcraftIconButton, ToolcraftPopover } from "@openreel/ui";
import { usePiEditorCopy } from "../../../pi/editor-copy";
import { useTimelineStore } from "../../../stores/timeline-store";
import { useUIStore } from "../../../stores/ui-store";
import { loopLimit, setTimelineLoop } from "./timeline-loop";

// Keep keyboard activation of the popover controls out of playback shortcuts.
function handleKey(event: KeyboardEvent) {
  if (event.key === " " || event.key === "Enter") event.stopPropagation();
}

function LoopEditor({ enabled, start, end, limit }: {
  enabled: boolean; start: number; end: number; limit: number;
}) {
  const t = usePiEditorCopy();
  const [error, setError] = useState<ReturnType<typeof setTimelineLoop>>();
  const inputClass = "w-full mt-1 rounded border border-border bg-bg-1 px-2 py-1.5 text-fg tabular-nums";
  return (
    <form className="grid gap-2 border-t border-border pt-2" noValidate
      onChange={() => setError(undefined)}
      onSubmit={event => {
        event.preventDefault();
        const fields = event.currentTarget.elements;
        const value = (name: string) => (fields.namedItem(name) as HTMLInputElement).valueAsNumber;
        setError(setTimelineLoop(true, value("start"), value("end")));
      }}>
      <div role="heading" aria-level={3} className="flex items-center gap-1.5 font-semibold text-fg">
        <Repeat size={14} aria-hidden className={enabled ? "text-accent" : "text-fg-muted"} />
        {t("Loop playback")}
      </div>
      {limit > 0 ? (
        <div className="grid grid-cols-2 gap-2">
          <label className="min-w-0 text-fg-muted">
            {t("Start (s)")}
            <input name="start" type="number" min={0} max={limit} step="any" required
              className={inputClass} defaultValue={start} aria-invalid={!!error} />
          </label>
          <label className="min-w-0 text-fg-muted">
            {t("End (s)")}
            <input name="end" type="number" min={0} max={limit} step="any" required
              className={inputClass} defaultValue={end || limit} aria-invalid={!!error} />
          </label>
        </div>
      ) : <div className="text-fg-muted">{t("Add a clip to set a loop.")}</div>}
      {error && <div role="alert" className="text-danger">
        {error === "order" ? t("The end must follow the start.") : t("Enter a start and end within the timeline.")}
      </div>}
      <div className="flex flex-wrap gap-2">
        {limit > 0 && (
          <button type="submit" className="flex-1 rounded bg-accent px-2 py-1.5 text-accent-fg font-medium">
            {enabled ? t("Update loop") : t("Enable loop")}
          </button>
        )}
        {enabled && (
          <button type="button" className="flex-1 rounded border border-border px-2 py-1.5 hover:bg-bg-2"
            onClick={() => setTimelineLoop(false, start, end)}>
            {t("Disable loop")}
          </button>
        )}
      </div>
    </form>
  );
}

function SettingsContent() {
  const t = usePiEditorCopy();
  const enabled = useTimelineStore(s => s.loopEnabled);
  const start = useTimelineStore(s => s.loopStart);
  const end = useTimelineStore(s => s.loopEnd);
  const limit = loopLimit();
  const ui = useUIStore();
  const toggles = [
    [t("Follow playhead"), ui.autoScroll, ui.setAutoScroll],
    [t("Show thumbnails"), ui.showThumbnails, ui.setShowThumbnails],
    [t("Show waveforms"), ui.showWaveforms, ui.setShowWaveforms],
  ] as const;
  return (
    <div className="grid gap-1.5 overflow-y-auto p-3 text-xs text-fg" onKeyDown={handleKey}
      style={{ width: "min(16rem, calc(100vw - 20px))",
        maxHeight: "min(calc(100vh - 20px), var(--radix-popover-content-available-height, 100vh))" }}>
      {toggles.map(([label, checked, set]) => (
        <label key={label} className="flex items-center justify-between gap-3 cursor-pointer py-1">
          {label}
          <input type="checkbox" checked={checked} className="accent-accent"
            onChange={event => set(event.currentTarget.checked)} />
        </label>
      ))}
      <LoopEditor key={[enabled, start, end, limit].join("-")} {...{ enabled, start, end, limit }} />
    </div>
  );
}

export function TimelineSettings() {
  const label = usePiEditorCopy()("Timeline settings");
  const looping = useTimelineStore(s => s.loopEnabled);
  return (
    <ToolcraftPopover label={label} placement="above" content={<SettingsContent />}>
      <ToolcraftIconButton label={label} icon={<SlidersHorizontal size={16} aria-hidden />}
        className={looping ? "text-accent bg-accent/10" : ""} onKeyDown={handleKey} />
    </ToolcraftPopover>
  );
}
