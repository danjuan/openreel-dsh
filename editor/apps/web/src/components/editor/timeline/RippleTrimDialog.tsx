import { useEffect, useId, useRef, useState } from "react";
import type { Clip } from "@openreel/core";
import { serializeDraft } from "../../../dsh/draft";
import { applyRippleTrim, rippleTrimMinimum } from "../../../dsh/ripple-trim";
import { usePiEditorLocale } from "../../../pi/editor-copy";
import { useProjectStore } from "../../../stores/project-store";
import { useUIStore } from "../../../stores/ui-store";

const snapshot = () => serializeDraft(useProjectStore.getState().getFullProject());
const field = "mt-1 w-full rounded-md border border-border bg-bg px-2 py-1.5 text-fg";

function rejection(failure: unknown, zh: boolean) {
  const code = failure instanceof Error && "code" in failure && failure.code;
  if (code === "TRACK_LOCKED") return zh ? "请先解锁受影响的轨道。" : "Unlock the affected tracks first.";
  if (code === "CAPTION_OUT_OF_RANGE") return zh ? "关联字幕超出原片段范围，请先检查字幕位置和绑定。"
    : "A linked caption extends beyond its clip. Check its timing and source first.";
  if (code === "OVERLAP") return zh ? "请先处理轨道上的片段重叠。" : "Resolve overlapping clips first.";
  if (code === "TRANSITION_TOO_SHORT") return zh ? "保留原转场后已没有可裁时长。" : "No room to trim while keeping the transitions.";
  return zh ? "无法同步裁剪，请检查素材、转场、变速和关联片段。"
    : "Cannot ripple trim. Check the source, transitions, speed and linked clips.";
}

export function RippleTrimDialog({ clip, name, close }: { clip: Clip; name: string; close: () => void }) {
  const zh = usePiEditorLocale() === "zh-CN";
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [initial] = useState(snapshot);
  const [limit] = useState(() => {
    try { return { minimum: rippleTrimMinimum(clip.id) }; }
    catch (failure) { return { minimum: 0, failure }; }
  });
  const [edge, setEdge] = useState<"start" | "end">("start");
  const [value, setValue] = useState(() => clip.duration > 1 ? "1" : (clip.duration / 2).toFixed(3));
  const [error, setError] = useState("");
  const exporting = useUIStore(s => s.exportState.isExporting);
  const seconds = Number(value);
  const remaining = clip.duration - seconds;
  const enoughRoom = remaining + 1e-6 >= limit.minimum;
  const valid = !limit.failure && seconds >= 0.001 && seconds <= 86400 && remaining > 1e-6 && enoughRoom;

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function apply() {
    if (!valid || exporting) return;
    // A later clip, not just the clip being trimmed, may have changed.
    if (initial !== snapshot()) {
      setError(zh ? "草稿已更改，请取消后重新打开。" : "The draft changed. Cancel and reopen to edit.");
      return;
    }
    try {
      applyRippleTrim(clip.id, edge, seconds);
      close();
    } catch (failure) {
      setError(rejection(failure, zh));
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby={title} className="dsh-review w-96"
      onKeyDown={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
      onCancel={e => { e.preventDefault(); close(); }}>
      <h2 id={title}>{zh ? "裁短并接上" : "Ripple trim"}</h2>
      <div className="flex items-baseline gap-2">
        <span className="truncate font-medium" title={name}>{name}</span>
        <span className="shrink-0 text-xs text-fg-muted tabular-nums">{zh ? "起点" : "At"} {clip.startTime.toFixed(3)} s</span>
      </div>
      <p>{zh ? "同轨后续片段同步前移，保留原有间隙。" : "Later clips on this track move earlier. Existing gaps are kept."}</p>
      <form noValidate onSubmit={e => { e.preventDefault(); apply(); }} onChange={() => setError("")}>
        <div className="my-3 grid grid-cols-2 gap-3">
          <label>{zh ? "裁剪位置" : "Trim from"}
            <select name="edge" className={field} value={edge}
              onChange={e => setEdge(e.currentTarget.value === "end" ? "end" : "start")}>
              <option value="start">{zh ? "开头" : "Start"}</option>
              <option value="end">{zh ? "结尾" : "End"}</option>
            </select>
          </label>
          <label>{zh ? "裁掉秒数" : "Remove (s)"}
            <input name="seconds" type="number" min={0.001} step="any" required aria-invalid={!valid}
              className={field} value={value} onChange={e => setValue(e.currentTarget.value)} />
          </label>
        </div>
        {limit.minimum > 0 && <div role={enoughRoom ? "status" : "alert"}>
          {zh ? `保留原转场，片段至少需保留 ${Number(limit.minimum.toFixed(6))} 秒。`
            : `Keep at least ${Number(limit.minimum.toFixed(6))} s to preserve the original transitions.`}
        </div>}
        {limit.failure ? <div role="alert">{rejection(limit.failure, zh)}</div> :
          !valid && (enoughRoom || !limit.minimum) && <div role="alert">{zh ? "至少裁掉 0.001 秒，且须保留部分片段。"
            : "Remove at least 0.001 s and keep part of the clip."}</div>}
        {error && <div role="alert">{error}</div>}
        <div className="tabular-nums">
          {zh ? "片段时长" : "Clip duration"} · {clip.duration.toFixed(3)} s
          {valid && <> → {remaining.toFixed(3)} s</>}
        </div>
        <footer>
          <button type="button" onClick={close}>{zh ? "取消" : "Cancel"}</button>
          <button type="submit" className="dsh-save disabled:opacity-50" disabled={!valid || exporting}>
            {zh ? "应用" : "Apply"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
