import { useState } from "react";
import {
  ToolcraftButton as Button,
  ToolcraftDialog as Dialog,
  ToolcraftDialogHeader as DialogHeader,
  ToolcraftDropdownMenu as DropdownMenu,
} from "@openreel/ui";
import { Palette, Pencil, RefreshCw } from "@/icons/lucide-compat";
import { useProjectStore } from "../../stores/project-store";
import { usesChinesePiEditorCopy as zh } from "../../pi/editor-copy-runtime";
import { piEditorError } from "../../pi/editor-copy";
import { validCanvasColor } from "../../services/draft-fields";
import { DraftPropertyDialog } from "./dialogs/DraftPropertyDialog";

interface DraftMenuProps {
  disabled: boolean;
  reload: () => void;
  saveLegacy?: () => void;
}

function CanvasBackgroundDialog({ disabled, close }: { disabled: boolean; close: () => void }) {
  const { project, setCanvasBackground } = useProjectStore();
  const { backgroundFillMode, layoutBackgroundColor } = project.timeline;
  const [initial] = useState({ id: project.id, mode: backgroundFillMode, color: layoutBackgroundColor });
  const [mode, setMode] = useState<"none" | "color" | "blur">(backgroundFillMode ?? "none");
  const [color, setColor] = useState(layoutBackgroundColor ?? "#000000");
  const fill = mode === "none" ? undefined : mode;
  const value = mode === "color" ? color : undefined;
  const invalid = mode === "color" && !validCanvasColor(color);
  const field = "min-w-0 w-full rounded-md border border-border bg-bg px-2 py-1.5 text-fg";
  return (
    <DraftPropertyDialog title={zh() ? "画布背景" : "Canvas background"}
      confirm={zh() ? "应用背景" : "Apply background"} close={close}
      stale={project.id !== initial.id || backgroundFillMode !== initial.mode || layoutBackgroundColor !== initial.color}
      disabled={disabled || invalid || (initial.mode === fill && initial.color === value)}
      submit={() => setCanvasBackground(fill, value)}>
      <p>{zh() ? "设置画面未覆盖区域的填充方式。" : "Choose how to fill the space around your footage."}</p>
      <label className="block">{zh() ? "填充方式" : "Fill mode"}
        <select className={field} value={mode} onChange={event => setMode(event.target.value as typeof mode)}>
          <option value="none">{zh() ? "默认" : "Default"}</option>
          <option value="blur">{zh() ? "模糊画面" : "Blurred footage"}</option>
          <option value="color">{zh() ? "纯色" : "Solid color"}</option>
        </select>
      </label>
      {mode === "color" && <>
        <div className="flex items-center gap-2">
          <input type="color" className="h-9 w-10 shrink-0" aria-label={zh() ? "选择背景颜色" : "Pick background color"}
            value={invalid ? "#000000" : color} onChange={event => setColor(event.target.value)} />
          <input aria-label={zh() ? "背景色值" : "Background hex color"} aria-invalid={invalid}
            className={field} value={color} onChange={event => setColor(event.target.value)} />
        </div>
        {invalid && <p role="alert">{zh() ? "请输入六位十六进制颜色值，如 #123456。" : "Enter a six-digit hex color such as #123456."}</p>}
      </>}
    </DraftPropertyDialog>
  );
}

export function DraftMenu({ disabled, reload, saveLegacy }: DraftMenuProps) {
  const { project, renameProject } = useProjectStore();
  const [editName, setEditName] = useState<string | null>(null);
  const [backgroundOpen, setBackgroundOpen] = useState(false);
  const [error, setError] = useState("");

  return (
    <>
      <DropdownMenu
        alignment="start"
        hasChevron
        button={{
          label: project.name,
          title: project.name,
          variant: "ghost",
          size: "sm",
          className: "dsh-draft-name",
          isDisabled: disabled,
        }}
        items={[
          {
            label: "Rename project",
            icon: <Pencil size={14} aria-hidden />,
            isDisabled: disabled,
            onClick: () => {
              setError("");
              setEditName(project.name);
            },
          },
          {
            label: zh() ? "画布背景" : "Canvas background",
            icon: <Palette size={14} aria-hidden />,
            isDisabled: disabled,
            onClick: () => setBackgroundOpen(true),
          },
          {
            label: "Reload saved draft",
            icon: <RefreshCw size={14} aria-hidden />,
            isDisabled: disabled,
            onClick: reload,
          },
          ...(saveLegacy ? [{
            label: zh() ? "保存为旧版草稿格式" : "Save in previous draft format",
            isDisabled: disabled,
            onClick: saveLegacy,
          }] : []),
        ]}
      />
      {backgroundOpen && <CanvasBackgroundDialog disabled={disabled} close={() => setBackgroundOpen(false)} />}
      <Dialog isOpen={editName !== null} onOpenChange={() => setEditName(null)} width={360}>
        <DialogHeader title="Rename project" subtitle={<span className="block truncate">{project.name}</span>} />
        <form
          className="flex flex-col gap-3 p-4"
          onSubmit={async (event) => {
            event.preventDefault();
            const name = editName?.trim();
            if (!name || disabled) return;
            if (name !== project.name) {
              const result = await renameProject(name);
              if (!result.success) {
                setError(piEditorError(result.error?.message || "Failed to save", "无法保存草稿名称，请重试。"));
                return;
              }
            }
            setEditName(null);
          }}
        >
          <input
            aria-label="Project name"
            className="w-full min-w-0 rounded-md border border-border bg-bg px-3 py-2 text-sm text-fg focus:border-accent"
            value={editName ?? ""}
            onChange={event => setEditName(event.target.value)}
            onFocus={event => event.target.select()}
            disabled={disabled}
          />
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" label="Cancel" onClick={() => setEditName(null)} />
            <Button type="submit" label="Save project name" variant="primary" isDisabled={disabled || !editName?.trim()} />
          </div>
        </form>
      </Dialog>
    </>
  );
}
