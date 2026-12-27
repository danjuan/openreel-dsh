import type { Review } from "../../../../../src/edits/index.js";
import { usesChinesePiEditorCopy as zh } from "../pi/editor-copy-runtime";

export interface Call {
  signal: AbortSignal;
  deadline: number;
  isActive: () => Promise<boolean>;
}

// The model has no approval field or endpoint. Only a native click on this
// proposal can accept it. A new proposal always gets fresh DOM and listeners.
export function confirmRemoval(review: Review, call: Call): Promise<boolean> {
  return new Promise(resolve => {
    const dialog = document.createElement("dialog");
    dialog.className = "dsh-review";
    const text = (tag: string, value: string) => {
      const element = document.createElement(tag);
      element.textContent = value;
      dialog.append(element);
      return element;
    };
    const seconds = (t: number) => t.toFixed(2) + " s";
    text("h2", zh() ? "确认从时间线删除片段？" : "Remove clip from the timeline?").id = "review-title";
    dialog.setAttribute("aria-labelledby", "review-title");
    text("strong", review.name);
    text("p", [review.trackName, seconds(review.startTime) + " – " +
      seconds(review.startTime + review.duration)].join(" · "));
    for (const item of review.shifted) {
      text("p", item.name + "  " + seconds(item.from) + " → " + seconds(item.to));
    }
    text("small", zh() ? "原始素材会保留。" : "The source file will be kept.");
    const actions = text("footer", "");
    const cancel = document.createElement("button");
    cancel.textContent = zh() ? "取消" : "Cancel";
    const approve = document.createElement("button");
    approve.textContent = zh() ? "确认删除" : "Remove clip";
    actions.append(cancel, approve);
    const timer = window.setTimeout(() => finish(false), Math.max(0, call.deadline - Date.now()));
    function stop() { finish(false); }
    function finish(accepted: boolean) {
      clearTimeout(timer);
      call.signal.removeEventListener("abort", stop);
      dialog.close();
      dialog.remove();
      resolve(accepted);
    }
    cancel.onclick = stop;
    approve.onclick = event => { if (event.isTrusted && dialog.open) finish(true); };
    dialog.oncancel = stop;
    call.signal.addEventListener("abort", stop, { once: true });
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
    if (call.signal.aborted) stop();
  });
}
