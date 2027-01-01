import { assertPiVisualExportAvailable } from "../../pi/pi-legacy-visuals";
import { withoutAudioPreview } from "../../dsh/draft";
import React, { useCallback, useState, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
  X,
  Settings,
  MoreHorizontal,
  Upload,
  Save,
} from "@/icons/lucide-compat";
import { useProjectStore } from "../../stores/project-store";
import { useUIStore } from "../../stores/ui-store";
import { usesChinesePiEditorCopy as zh } from "../../pi/editor-copy-runtime";
import {
  getExportEngine,
  getDeviceProfile,
  estimateExportTime,
  resolveWebCodecsExportLimits,
  type VideoExportSettings,
  type AudioExportSettings,
  type ExportResult,
  type DeviceProfile,
  type TimeEstimate,
} from "@openreel/core";
import { ExportDialog } from "./ExportDialog";
import { exportLimitNote, exportSummary, exportTimeLabel, quickExportPlans, type QuickVideoPreset } from "../../services/quick-export";
import { deriveSourceExportMatch } from "../../services/export-source-match";
import { useExportRunner, extForFormat, exportFilename, writeBlobToWritable,
  registerExporter, type ExportOutcome } from "../../services/export-runner";
import { HistoryPanel } from "./inspector/HistoryPanel";
import { DraftMenu } from "./ProjectSwitcher";
import { McpPanel } from "../../dsh/McpPanel";
import type { McpController } from "../../dsh/mcp";
import { Icon } from "@/icons/Icon";
import {
  ToolcraftDropdownMenu as DropdownMenu,
  ToolcraftDropdownMenuItem as DropdownMenuItem,
  ToolcraftIconButton,
  ToolcraftText as Text,
} from "@openreel/ui";

type ExportType = QuickVideoPreset | "wav";

export interface DraftControls {
  mcp?: McpController;
  dirty: boolean;
  busy: boolean;
  revision: number;
  pickFiles: () => void;
  save: () => void;
  saveLegacy?: () => void;
  reload: () => void;
}

export const Toolbar: React.FC<{ draft: DraftControls }> = ({ draft }) => {
  const { project } = useProjectStore();
  const outputProject = useMemo(() => withoutAudioPreview(project), [project]);
  const { dirty, busy, revision } = draft;
  const status = dirty ? (zh() ? "未保存" : "Unsaved") : revision
    ? (zh() ? "已保存" : "Saved") : (zh() ? "新草稿" : "New draft");
  const {
    setExportState: setGlobalExportState,
    activeModal,
    closeModal,
  } = useUIStore();
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [isExportDialogOpen, setIsExportDialogOpen] = useState(false);

  const {
    state: exportState,
    runExport,
    showSavePicker,
    reportProgress,
    markComplete,
    beginExport,
    finishExportSoon,
    failExport,
    cancel: handleCancelExport,
    resetError,
  } = useExportRunner({ project: outputProject });

  const locked = busy || exportState.isExporting;
  const [deviceProfile, setDeviceProfile] = useState<DeviceProfile | null>(null);
  const duration = project.timeline.duration;
  const plans = useMemo(
    () => quickExportPlans(project.settings, duration),
    [project.settings, duration],
  );

  useEffect(() => {
    setGlobalExportState({
      isExporting: exportState.isExporting,
      progress: exportState.progress,
      phase: exportState.phase,
    });
  }, [exportState.isExporting, exportState.progress, exportState.phase, setGlobalExportState]);

  useEffect(() => {
    if (isExportOpen && !deviceProfile) {
      getDeviceProfile().then(setDeviceProfile);
    }
  }, [isExportOpen, deviceProfile]);

  const exportEstimates = useMemo(() => {
    const estimates = new Map<string, TimeEstimate>();
    if (isExportOpen && deviceProfile && duration > 0) {
      for (const [type, { settings }] of Object.entries(plans)) {
        const { width, height, frameRate } = settings;
        estimates.set(type, estimateExportTime(deviceProfile, {
          width, height, frameRate, duration, codec: "h264",
        }));
      }
    }
    return estimates;
  }, [isExportOpen, deviceProfile, plans, duration]);

  const running = useRef(false);
  const handleExport = useCallback(
    async (type: ExportType | VideoExportSettings, external?: AbortSignal): Promise<ExportOutcome> => {
      if (locked || running.current || useUIStore.getState().exportState.isExporting) throw new Error("Export is busy.");
      if (external?.aborted) return "cancelled";
      running.current = true;
      setIsExportOpen(false);
      setIsExportDialogOpen(false);
      try {
        if (type !== "wav") assertPiVisualExportAvailable(project);
        const signal = beginExport();
        external?.addEventListener("abort", handleCancelExport, { once: true });
        if (type === "wav") {
          const engine = getExportEngine();
          await engine.initialize();
          signal.throwIfAborted();

          const audioSettings: Partial<AudioExportSettings> = {
            format: "wav",
            sampleRate: 48000,
            channels: 2,
            bitDepth: 24,
          };

          const generator = engine.exportAudio(outputProject, audioSettings);
          let finalResult: ExportResult | undefined;

          while (true) {
            const { value, done } = await generator.next();
            if (done) {
              finalResult = value;
              break;
            }
            if (!signal.aborted) reportProgress(value.progress, value.phase);
          }

          signal.throwIfAborted();
          if (finalResult?.success && finalResult.blob) {
            const writable = await showSavePicker(exportFilename(project.name, "wav"), "wav");
            await writeBlobToWritable(finalResult.blob, writable, signal);
            markComplete();
          } else {
            throw new Error(finalResult?.error?.message || "Export failed");
          }
        } else {
          const settings = typeof type === "string" ? plans[type].settings
            : resolveWebCodecsExportLimits(type, duration).settings;
          const ext = extForFormat(settings.format);
          const writable = await showSavePicker(exportFilename(project.name, ext), ext);
          const needsUpscaling = settings.width > project.settings.width || settings.height > project.settings.height;
          await runExport({
            ...settings, upscaling: settings.upscaling?.enabled && needsUpscaling ? settings.upscaling : undefined,
          }, ext, writable);
        }

        finishExportSoon();
        return "download_started";
      } catch (error) {
        failExport(error);
        return external?.aborted || (error instanceof Error || error instanceof DOMException) &&
          error.name === "AbortError" ? "cancelled" : "failed";
      } finally {
        external?.removeEventListener("abort", handleCancelExport);
        running.current = false;
      }
    },
    [locked, project, outputProject, plans, duration, runExport, showSavePicker, beginExport, reportProgress, markComplete,
      finishExportSoon, failExport, handleCancelExport],
  );

  useLayoutEffect(() => registerExporter(project, handleExport), [project, handleExport]);


  const mainSummary = [exportSummary(plans.mp4.settings), exportLimitNote(plans.mp4)]
    .filter(Boolean).join(" · ");
  const exportOptions: Array<{ label: string; iconName: string; type: ExportType }> = [
    { label: "MP4 Standard", iconName: "bolt", type: "mp4" },
    { label: "4K Standard", iconName: "film", type: "4k" },
    { label: "1080p High Quality", iconName: "film", type: "1080p-high" },
    { label: "1080p 60fps", iconName: "film", type: "1080p-60" },
    { label: "Audio Only (WAV)", iconName: "music.note", type: "wav" },
  ];

  return (
    <header className="dsh-tools relative z-30" aria-busy={locked}>
      <DraftMenu disabled={locked} reload={draft.reload} saveLegacy={!dirty && revision ? draft.saveLegacy : undefined} />
      <span role="status" className="dsh-draft-status">
        {status}
        {revision > 0 && <span> · v{revision}</span>}
      </span>
      {draft.mcp && <McpPanel mcp={draft.mcp} />}
      <button type="button" className="dsh-action" aria-label="Import media" title="Import media" disabled={locked} onClick={draft.pickFiles}>
        <Upload size={15} aria-hidden />
        <span>Import media</span>
      </button>
      <button type="button" className="dsh-action" aria-label="Save draft" title="Save draft" disabled={locked || (!dirty && revision > 0)} onClick={draft.save}>
        <Save size={15} aria-hidden />
        <span>Save draft</span>
      </button>
      <div className="pi-editor-export flex items-center shrink-0">
        {exportState.isExporting ? (
          <button
            type="button"
            aria-label="Cancel export"
            title="Cancel export"
            onClick={handleCancelExport}
            className="flex items-center gap-1.5 rounded-[8px] bg-bg-3 px-3 py-2 text-[13px] font-semibold text-fg-2"
          >
            <Icon name="square.and.arrow.up" size={13} ariaHidden />
            {`${Math.round(exportState.progress)}%`}
            <Icon name="xmark" size={11} ariaHidden />
          </button>
        ) : exportState.error ? (
          <button
            type="button"
            onClick={resetError}
            title={exportState.error}
            className="flex max-w-[min(26vw,180px)] items-center gap-1.5 truncate rounded-[8px] bg-destructive px-3 py-2 text-[13px] font-semibold text-destructive-foreground"
          >
            <span className="truncate">{exportState.error}</span>
            <Icon name="xmark" size={11} ariaHidden />
          </button>
        ) : exportState.complete ? (
          <button
            type="button"
            disabled
            className="flex items-center gap-1.5 rounded-[8px] bg-bg-3 px-3 py-2 text-[13px] font-semibold text-fg-2"
          >
            <Icon name="checkmark" size={13} ariaHidden />
            Saved!
          </button>
        ) : (
          <div className="flex items-stretch">
            <button
              type="button"
              disabled={busy}
              title={mainSummary}
              aria-description={mainSummary}
              aria-haspopup={plans.mp4.wasAdjusted ? "menu" : undefined}
              onClick={() => plans.mp4.wasAdjusted ? setIsExportOpen(true) : handleExport("mp4")}
              className="rounded-l-[8px] rounded-r-none bg-accent px-3 py-2 text-[13px] font-semibold text-white"
            >
              Export
            </button>
            <DropdownMenu
              isMenuOpen={!busy && isExportOpen}
              onOpenChange={setIsExportOpen}
              hasChevron={false}
              button={{
                label: "Export options",
                isDisabled: busy,
                variant: "primary",
                size: "sm",
                isIconOnly: true,
                icon: (
                  <svg
                    width="11"
                    height="11"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="#fff"
                    strokeWidth="2.4"
                    aria-hidden
                  >
                    <path d="M6 9l6 6 6-6" />
                  </svg>
                ),
                className:
                  "rounded-l-none rounded-r-[8px] border-l border-white/25",
                style: {
                  background: "var(--accent)",
                  width: "auto",
                  height: "auto",
                  padding: "7px",
                  borderRadius: "0 8px 8px 0",
                },
              }}
              menuWidth={288}
            >
              <div className="space-y-1 max-h-[400px] overflow-y-auto">
                {exportOptions.map((option) => {
                  const plan = option.type === "wav" ? undefined : plans[option.type];
                  const estimate = exportEstimates.get(option.type);
                  const recommended = option.type === "mp4" && !plan?.wasAdjusted;
                  return (
                    <DropdownMenuItem
                      key={option.type}
                      icon={<Icon name={option.iconName} size={18} ariaHidden />}
                      label={
                        <div className="flex items-center gap-2">
                          <Text type="label" weight="bold" className={recommended ? "text-accent" : "text-fg"}>
                            {option.label}
                          </Text>
                          {recommended && (
                            <Text type="supporting" className="rounded bg-accent-soft px-1.5 py-0.5 text-[10px] text-accent">
                              Best match
                            </Text>
                          )}
                        </div>
                      }
                      description={
                        <div>
                          <Text type="supporting" color="secondary" display="block">
                            {plan ? exportSummary(plan.settings) : "Uncompressed audio"}
                          </Text>
                          {plan?.wasAdjusted && (
                            <Text type="supporting" display="block" className="whitespace-normal text-status-warning">
                              {exportLimitNote(plan)}
                            </Text>
                          )}
                          {estimate && (
                            <Text type="supporting" color="secondary" display="block" className="text-[10px]">
                              Est. {exportTimeLabel(estimate)}
                            </Text>
                          )}
                        </div>
                      }
                      className={recommended ? "bg-accent-soft" : undefined}
                      onClick={() => handleExport(option.type)}
                    />
                  );
                })}

                <div className="my-1 border-t border-border" />
                <DropdownMenuItem
                  icon={<Settings size={18} aria-hidden />}
                  label="Custom export..."
                  description="Full settings with AI upscaling"
                  endContent={<MoreHorizontal size={14} className="text-fg-muted" aria-hidden />}
                  onClick={() => setIsExportDialogOpen(true)}
                />
              </div>
              <Text type="supporting" color="secondary" display="block" className="border-t border-border bg-bg-2 px-3 py-2.5 text-center text-xs">
                {zh() ? "项目" : "Project"} · {exportSummary(project.settings)}
              </Text>
            </DropdownMenu>
          </div>
        )}
      </div>

      {/* ─── Auxiliary popups & dialogs ───────────────────────── */}
      <ExportDialog
        isOpen={!busy && isExportDialogOpen}
        onClose={() => setIsExportDialogOpen(false)}
        onExport={handleExport}
        duration={duration}
        projectWidth={project.settings?.width ?? 1920}
        projectHeight={project.settings?.height ?? 1080}
        frameRate={project.settings?.frameRate ?? 30}
        sourceMatch={deriveSourceExportMatch(project)}
      />

      {activeModal === "history" && (
        <>
          <div
            className="fixed inset-0 bg-black/20 z-40"
            onClick={closeModal}
          />
          <div className="fixed top-topbar right-0 bottom-0 w-80 bg-bg-1 border-l border-border z-50 shadow-lg animate-in slide-in-from-right duration-200">
            <div className="flex items-center justify-between p-3 border-b border-border">
              <Text type="body" weight="bold" className="text-sm text-fg">
                Action history
              </Text>
              <ToolcraftIconButton
                label="Close action history"
                icon={<X size={14} aria-hidden />}
                size="sm"
                variant="ghost"
                onClick={closeModal}
                className="p-1.5 rounded hover:bg-hover text-fg-3 hover:text-fg transition-colors"
              />
            </div>
            <div className="h-[calc(100%-49px)]">
              <HistoryPanel />
            </div>
          </div>
        </>
      )}
    </header>
  );
};
