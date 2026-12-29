import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { usesChinesePiEditorCopy as zh } from "../../../pi/editor-copy-runtime";
import { useUIStore } from "../../../stores/ui-store";

type Props = {
  title: string;
  confirm: string;
  children: ReactNode;
  disabled: boolean;
  stale: boolean;
  submit: () => Promise<{ success: boolean }>;
  close: () => void;
};

/** Hold form changes locally until confirmation, even when the editor auto-saves. */
export function DraftPropertyDialog({ title, confirm, children, disabled, stale, submit, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const exporting = useUIStore(s => s.exportState.isExporting);
  const blocked = saving || disabled || stale || exporting;
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  return (
    <dialog ref={dialog} className="dsh-review w-96" aria-labelledby={heading}
      onKeyDown={event => event.stopPropagation()}
      onCancel={event => { event.preventDefault(); if (!saving) close(); }}>
      <h2 id={heading}>{title}</h2>
      <form onSubmit={async event => {
        event.preventDefault();
        if (blocked) return;
        setSaving(true);
        try {
          if ((await submit()).success) {
            close();
            return;
          }
        } catch {
          // Keep the user's entry available for another attempt.
        }
        setFailed(true);
        setSaving(false);
      }}>
        <fieldset disabled={saving || stale || exporting} className="min-w-0 space-y-2">
          {children}
        </fieldset>
        {stale ? <p role="alert">{zh() ? "草稿内容已更改，请取消后重新打开。" : "The draft changed. Cancel and reopen to edit."}</p>
          : failed && <p role="alert">{zh() ? "修改失败，请重试。" : "Could not apply changes. Try again."}</p>}
        <footer className="flex-wrap">
          <button type="button" disabled={saving} onClick={close}>{zh() ? "取消" : "Cancel"}</button>
          <button className="dsh-save disabled:opacity-50" type="submit" disabled={blocked}>{confirm}</button>
        </footer>
      </form>
    </dialog>
  );
}
