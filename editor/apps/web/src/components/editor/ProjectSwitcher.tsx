import { useState } from "react";
import {
  ToolcraftButton as Button,
  ToolcraftDialog as Dialog,
  ToolcraftDialogHeader as DialogHeader,
  ToolcraftDropdownMenu as DropdownMenu,
} from "@openreel/ui";
import { Pencil, RefreshCw } from "@/icons/lucide-compat";
import { useProjectStore } from "../../stores/project-store";
import { usesChinesePiEditorCopy as zh } from "../../pi/editor-copy-runtime";

interface DraftMenuProps {
  disabled: boolean;
  reload: () => void;
  saveLegacy?: () => void;
}

export function DraftMenu({ disabled, reload, saveLegacy }: DraftMenuProps) {
  const { project, renameProject } = useProjectStore();
  const [editName, setEditName] = useState<string | null>(null);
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
                setError(result.error?.message || "Failed to save");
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
