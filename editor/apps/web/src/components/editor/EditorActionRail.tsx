import React from "react";
import {
  ToolcraftIconButton as IconButton,
  ToolcraftTooltip as Tooltip,
} from "@openreel/ui";
import { Icon } from "@/icons/Icon";
import { CircleHelp } from "lucide-react";
import { Sun, Moon, SunMoon } from "@/icons/lucide-compat";
import { useProjectStore } from "../../stores/project-store";
import { useUIStore } from "../../stores/ui-store";
import { useThemeStore } from "../../stores/theme-store";
import { piEditorLabel, usesChinesePiEditorCopy as zh } from "../../pi/editor-copy";
import { startTour } from "./tour";

const RailButton: React.FC<{
  label: string;
  icon: string;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
}> = ({ label, icon, onClick, disabled, active = false }) => (
  <Tooltip content={label} placement="end">
    <IconButton
      label={label}
      icon={<Icon name={icon} size={16} ariaHidden />}
      size="sm"
      variant={active ? "secondary" : "ghost"}
      disabled={disabled}
      onClick={onClick}
    />
  </Tooltip>
);

export const EditorActionRail: React.FC = () => {
  const { undo, redo, canUndo, canRedo } = useProjectStore();
  const { openModal, toggleKeyframeEditor, keyframeEditorOpen, activeModal } = useUIStore();
  const { mode: themeMode, toggleTheme } = useThemeStore();

  const themeLabel =
    themeMode === "auto"
      ? "System"
      : themeMode.charAt(0).toUpperCase() + themeMode.slice(1);
  const nextThemeLabel =
    themeMode === "light" ? "Dark" : themeMode === "dark" ? "System" : "Light";
  const themeIcon =
    themeMode === "light" ? (
      <Sun size={16} aria-hidden />
    ) : themeMode === "dark" ? (
      <Moon size={16} aria-hidden />
    ) : (
      <SunMoon size={16} aria-hidden />
    );
  const themeActionLabel = zh()
    ? `当前主题为${piEditorLabel(themeLabel)}，切换到${piEditorLabel(nextThemeLabel)}`
    : `Theme: ${themeLabel}. Switch to ${nextThemeLabel}`;
  const tourLabel = piEditorLabel("Editor tour");

  return (
    <nav
      data-tour="toolbar"
      aria-label="Editor tools"
      className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-border bg-bg-1 py-3"
    >
      <RailButton
        label="Undo"
        disabled={!canUndo()}
        icon="arrow.uturn.backward"
        onClick={() => void undo()}
      />
      <RailButton
        label="Redo"
        disabled={!canRedo()}
        icon="arrow.uturn.forward"
        onClick={() => void redo()}
      />

      <div className="my-1.5 h-px w-6 bg-border" />

      <RailButton
        label="Action history"
        icon="clock"
        onClick={() => openModal("history")}
        active={activeModal === "history"}
      />
      <RailButton
        label="Keyframe editor"
        icon="diamond"
        onClick={toggleKeyframeEditor}
        active={keyframeEditorOpen}
      />
      <div className="flex-1" />

      <Tooltip content={themeActionLabel} placement="end">
        <IconButton
          label={themeActionLabel}
          icon={themeIcon}
          size="sm"
          variant="secondary"
          onClick={toggleTheme}
        />
      </Tooltip>

      <Tooltip content={tourLabel} placement="end">
        <IconButton
          label={tourLabel}
          icon={<CircleHelp size={16} aria-hidden />}
          size="sm"
          variant="ghost"
          onClick={startTour}
        />
      </Tooltip>
    </nav>
  );
};
