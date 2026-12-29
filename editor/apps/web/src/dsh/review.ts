import type { Review } from "../../../../../src/edits/index.js";
import { usesChinesePiEditorCopy as zh } from "../pi/editor-copy-runtime";

export interface Call {
  // Derived from the current owner message by the host, never from tool input.
  captionIntent?: string;
  signal: AbortSignal;
  deadline: number;
  isActive: () => Promise<boolean>;
}

// The model has no approval field or endpoint. Only a native click on this
// proposal can accept it. A new proposal always gets fresh DOM and listeners.
export function confirmRemoval(review: Review, call: Call): Promise<boolean> {
  return confirmProposal(call, zh() ? "确认从时间线删除片段？" : "Remove clip from the timeline?",
    zh() ? "确认删除" : "Remove clip", text => {
    const seconds = (t: number) => t.toFixed(2) + " s";
    text("strong", review.name);
    text("p", [review.trackName, seconds(review.startTime) + " – " +
      seconds(review.startTime + review.duration)].join(" · "));
    for (const item of review.shifted) {
      text("p", item.name + "  " + seconds(item.from) + " → " + seconds(item.to));
    }
    if (review.removedCaptions) {
      text("p", zh() ? `同时删除 ${review.removedCaptions} 条绑定字幕。` : `Remove ${review.removedCaptions} linked captions.`);
    }
    if (review.shiftedCaptions) {
      text("p", zh() ? `同时移动 ${review.shiftedCaptions} 条绑定字幕。` : `Move ${review.shiftedCaptions} linked captions.`);
    }
    text("small", zh() ? "原始素材会保留。" : "The source file will be kept.");
  });
}

export function confirmSaveForRead(name: string, call: Call): Promise<boolean> {
  return confirmProposal(call, zh() ? "保存后继续读取草稿？" : "Save before sharing the draft?",
    zh() ? "保存并继续" : "Save and continue", text => {
      text("strong", name);
      text("p", zh() ? "保存本地修改，并允许本次对话读取最新时间线和素材信息。不会发送媒体文件。"
        : "Save local edits and let this request read timeline and media details. Media files stay here.");
    }, false);
}

function confirmProposal(call: Call, title: string, label: string,
  details: (text: (tag: string, value: string) => HTMLElement) => void, destructive = true): Promise<boolean> {
  return new Promise(resolve => {
    const dialog = document.createElement("dialog");
    dialog.className = "dsh-review";
    const text = (tag: string, value: string) => {
      const element = document.createElement(tag);
      element.textContent = value;
      dialog.append(element);
      return element;
    };
    text("h2", title).id = "review-title";
    dialog.setAttribute("aria-labelledby", "review-title");
    details(text);
    const actions = text("footer", "");
    const cancel = document.createElement("button");
    cancel.textContent = zh() ? "取消" : "Cancel";
    const approve = document.createElement("button");
    approve.textContent = label;
    if (!destructive) approve.className = "dsh-save";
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
