import { createRoot } from "react-dom/client";
import { useSyncExternalStore } from "react";
import "@astryxdesign/core/reset.css";
import "@astryxdesign/core/astryx.css";
import "@astryxdesign/theme-neutral/theme.css";
import "../index.css";
import "../pi/pi-draft.css";
import "./style.css";
import { AstryxProvider } from "../components/astryx/AstryxProvider";
import { EditorInterface } from "../components/editor/EditorInterface";
import { useUIStore } from "../stores/ui-store";
import { ToastContainer } from "../components/Toast";
import { initCustomFonts } from "../components/editor/inspector/font-options";
import { usesChinesePiEditorCopy as zh } from "../pi/editor-copy-runtime";
import { createSession } from "./session";
import type { Session } from "./storage";
import type { Call } from "./review";

type Editor = Awaited<ReturnType<typeof createSession>>;

function Workbench({ editor }: { editor: Editor }) {
  const { dirty, busy, revision } = useSyncExternalStore(editor.subscribe, editor.getState);
  const exporting = useUIStore(state => state.exportState.isExporting);
  const label = dirty ? (zh() ? "未保存" : "Unsaved") : revision
    ? (zh() ? "已保存" : "Saved") : (zh() ? "新草稿" : "New draft");
  return <div className="pi-draft-app" data-pi-draft-revision={revision} data-pi-draft-dirty={dirty}>
    <header className="dsh-tools" aria-busy={busy || exporting}>
      <strong>OpenReel</strong>
      <span role="status">{label}{revision > 0 && " · v" + revision}</span>
      <button disabled={busy || exporting} onClick={editor.pickFiles}>{zh() ? "导入素材" : "Import media"}</button>
      <button disabled={busy || exporting || (!dirty && revision > 0)} onClick={editor.save}>{zh() ? "保存草稿" : "Save draft"}</button>
    </header>
    <main className="pi-draft-editor" inert={busy || undefined} aria-busy={busy}>
      <EditorInterface editingActive={!busy} />
    </main>
    <ToastContainer />
  </div>;
}

const root = createRoot(document.getElementById("root")!);
let active: Editor | undefined;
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
    root.render(<AstryxProvider><Workbench editor={editor} /></AstryxProvider>);
  },
  async execute(command: unknown, call: Call) {
    if (!active || closed) throw new Error("Open the video editing panel first.");
    return active.execute(command, call);
  },
  dispose() {
    if (closed) return;
    closed = true;
    active?.dispose();
    root.unmount();
    active = undefined;
  },
};
Object.defineProperty(window, "openReelDsh", { value: api });
window.addEventListener("pagehide", api.dispose, { once: true });
