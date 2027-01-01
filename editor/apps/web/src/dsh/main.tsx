import { createRoot } from "react-dom/client";
import { useEffect, useRef, useSyncExternalStore } from "react";
import "@astryxdesign/core/reset.css";
import "@astryxdesign/core/astryx.css";
import "@astryxdesign/theme-neutral/theme.css";
import "../index.css";
import "../pi/pi-draft.css";
import "./style.css";
import { AstryxProvider } from "../components/astryx/AstryxProvider";
import { EditorInterface } from "../components/editor/EditorInterface";
import { ToastContainer } from "../components/Toast";
import { initCustomFonts } from "../components/editor/inspector/font-options";
import { usesChinesePiEditorCopy as zh } from "../pi/editor-copy-runtime";
import { createSession } from "./session";
import { createAgentEditor } from "./agent-editor";
import type { Session } from "./storage";
import type { Call } from "./review";
import { CloudCaptions } from "./CloudCaptions";
import type { CaptionBridge } from "./caption-batches";
import type { McpBridge } from "./mcp";

type Editor = Awaited<ReturnType<typeof createSession>>;

function Workbench({ editor }: { editor: Editor }) {
  const { dirty, busy, revision, recoveryDetails, captionReview, captionProgress } = useSyncExternalStore(editor.subscribe, editor.getState);
  const recovery = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!recoveryDetails || !recovery.current) return;
    recovery.current.showModal();
    recovery.current.querySelector<HTMLButtonElement>(".dsh-save")?.focus();
  }, [recoveryDetails]);
  return <div className="pi-draft-app" data-pi-draft-revision={revision} data-pi-draft-dirty={dirty}>
    <main className="pi-draft-editor" inert={busy || undefined} aria-busy={busy}>
      <EditorInterface draft={{ dirty, busy, revision, mcp: editor.mcp, pickFiles: editor.pickFiles, save: editor.save, saveLegacy: editor.saveLegacy, reload: editor.reload }} />
    </main>
    {captionProgress && <div className="dsh-caption-progress" role="status">
      <span>{captionProgress.saving
        ? (zh() ? "正在添加字幕…" : "Adding captions…")
        : (zh() ? "正在识别字幕" : "Transcribing")} · {captionProgress.completedClips}/{captionProgress.totalClips}
        {captionProgress.totalBatches > captionProgress.totalClips &&
          ` · ${captionProgress.completedBatches}/${captionProgress.totalBatches} ${zh() ? "分段" : "parts"}`}</span>
      {!captionProgress.saving && <button onClick={captionProgress.cancel}>{zh() ? "取消" : "Cancel"}</button>}
    </div>}
    {captionReview && <CloudCaptions key={captionReview.jobId ?? captionReview.clip.id} review={captionReview} dirty={dirty} />}
    {recoveryDetails && <dialog ref={recovery} className="dsh-review" aria-labelledby="recovery-title"
      onCancel={event => event.preventDefault()}>
      <h2 id="recovery-title">{zh() ? "发现未保存的修改" : "Unsaved edits found"}</h2>
      <p style={{ whiteSpace: "pre-line", overflowWrap: "anywhere" }}>{recoveryDetails}</p>
      <small>{zh() ? "恢复后仍需手动保存。放弃将删除此恢复副本。" :
        "Restoring keeps the saved draft intact until you save. Discarding deletes the local copy."}</small>
      <footer>
        <button disabled={busy} onClick={() => editor.resolveRecovery(false)}>
          {zh() ? "放弃恢复副本" : "Discard local copy"}
        </button>
        <button className="dsh-save" disabled={busy} onClick={() => editor.resolveRecovery(true)}>
          {zh() ? "恢复未保存的修改" : "Restore unsaved edits"}
        </button>
      </footer>
    </dialog>}
    <ToastContainer />
  </div>;
}

const root = createRoot(document.getElementById("root")!);
let active: Editor | undefined;
let agent: ReturnType<typeof createAgentEditor> | undefined;
let started = false;
let closed = false;
const api = {
  async init(scope: Session) {
    if (started || closed) throw new Error("This workbench already has a session.");
    started = true;
    void initCustomFonts();
    const editor = await createSession(scope);
    if (closed) return editor.dispose();
    active = editor;
    agent = createAgentEditor(editor);
    root.render(<AstryxProvider><Workbench editor={editor} /></AstryxProvider>);
  },
  setCaptionBridge(bridge: CaptionBridge) {
    active?.setCaptionBridge(bridge);
  },
  setMcpBridge(bridge: McpBridge) {
    active?.mcp.attach(bridge);
  },
  async execute(command: unknown, call: Call) {
    if (!agent || closed) throw new Error("Open the video editing panel first.");
    return agent.execute(command, call);
  },
  dispose() {
    if (closed) return;
    closed = true;
    agent?.dispose();
    agent = undefined;
    active?.dispose();
    root.unmount();
    active = undefined;
  },
};
Object.defineProperty(window, "openReelDsh", { value: api });
window.addEventListener("pagehide", api.dispose, { once: true });
