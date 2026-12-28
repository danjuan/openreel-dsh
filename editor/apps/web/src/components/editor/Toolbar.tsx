import { assertPiVisualExportAvailable } from "../../pi/pi-legacy-visuals";
import React, { useCallback, useState, useEffect } from "react";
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
  type VideoExportSettings,
  type AudioExportSettings,
  type ExportResult,
  type DeviceProfile,
  type TimeEstimate,
} from "@openreel/core";
import { ExportDialog } from "./ExportDialog";
import { deriveSourceExportMatch } from "../../services/export-source-match";
import { useExportRunner, extForFormat, exportFilename, writeBlobToWritable } from "../../services/export-runner";
import { HistoryPanel } from "./inspector/HistoryPanel";
import { DraftMenu } from "./ProjectSwitcher";
import { Icon } from "@/icons/Icon";
import {
  ToolcraftDropdownMenu as DropdownMenu,
  ToolcraftDropdownMenuItem as DropdownMenuItem,
  ToolcraftIconButton,
  ToolcraftText as Text,
} from "@openreel/ui";

type ExportType = "mp4" | "wav" | "4k" | "1080p-high" | "1080p-60";

export interface DraftControls {
  dirty: boolean;
  busy: boolean;
  revision: number;
  pickFiles: () => void;
  save: () => void;
  reload: () => void;
}

export const Toolbar: React.FC<{ draft: DraftControls }> = ({ draft }) => {
  const { project } = useProjectStore();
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
  } = useExportRunner({ project });

  const locked = busy || exportState.isExporting;
  const [deviceProfile, setDeviceProfile] = useState<DeviceProfile | null>(null);
  const [exportEstimates, setExportEstimates] = useState<Map<string, TimeEstimate>>(new Map());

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

  useEffect(() => {
    if (!deviceProfile || !project.timeline?.duration) {
      return;
    }

    const duration = project.timeline.duration;
    const estimates = new Map<string, TimeEstimate>();

    const configs: Array<{ key: string; width: number; height: number; frameRate: number; codec: "h264" | "h265" | "vp9" | "av1" }> = [
      { key: "mp4", width: project.settings.width, height: project.settings.height, frameRate: 30, codec: "h264" },
      { key: "4k", width: 3840, height: 2160, frameRate: 30, codec: "h264" },
      { key: "1080p-high", width: 1920, height: 1080, frameRate: 30, codec: "h264" },
      { key: "1080p-60", width: 1920, height: 1080, frameRate: 60, codec: "h264" },
    ];

    for (const config of configs) {
      const estimate = estimateExportTime(deviceProfile, {
        width: config.width,
        height: config.height,
        frameRate: config.frameRate,
        duration,
        codec: config.codec,
      });
      estimates.set(config.key, estimate);
    }

    setExportEstimates(estimates);
  }, [deviceProfile, project.timeline?.duration, project.settings.width, project.settings.height]);

  const handleExport = useCallback(
    async (type: ExportType) => {
      setIsExportOpen(false);

      try {
        if (type !== "wav") assertPiVisualExportAvailable(project);
        const signal = beginExport();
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

          const generator = engine.exportAudio(project, audioSettings);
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
          const base = {
            width: project.settings.width,
            height: project.settings.height,
            frameRate: project.settings.frameRate,
          };

          const presets: Record<string, { settings: Partial<VideoExportSettings>; ext: string }> = {
            mp4: { settings: { ...base, format: "mp4", codec: "h264", bitrate: 12000, quality: 85 }, ext: "mp4" },
            "4k": { settings: { ...base, width: 3840, height: 2160, frameRate: 30, format: "mp4", codec: "h264", bitrate: 50000, quality: 90 }, ext: "mp4" },
            "1080p-60": { settings: { ...base, width: 1920, height: 1080, frameRate: 60, format: "mp4", codec: "h264", bitrate: 25000, quality: 95 }, ext: "mp4" },
            "1080p-high": { settings: { ...base, width: 1920, height: 1080, frameRate: 30, format: "mp4", codec: "h264", bitrate: 20000, quality: 95 }, ext: "mp4" },
          };

          const preset = presets[type] ?? presets.mp4;
          const writable = await showSavePicker(exportFilename(project.name, preset.ext), preset.ext);

          await runExport(preset.settings, preset.ext, writable);
        }

        finishExportSoon();
      } catch (error) {
        failExport(error);
      }
    },
    [project, runExport, showSavePicker, beginExport, reportProgress, markComplete, finishExportSoon, failExport],
  );

  const handleCustomExport = useCallback(
    async (settings: VideoExportSettings) => {
      setIsExportDialogOpen(false);

      try {
        assertPiVisualExportAvailable(project);
        const ext = extForFormat(settings.format);
        beginExport();
        const writable = await showSavePicker(exportFilename(project.name, ext), ext);

        const needsUpscaling =
          settings.width > project.settings.width ||
          settings.height > project.settings.height;

        const exportSettings: Partial<VideoExportSettings> = {
          ...settings,
          upscaling:
            settings.upscaling?.enabled && needsUpscaling
              ? settings.upscaling
              : undefined,
        };

        await runExport(exportSettings, ext, writable);

        finishExportSoon();
      } catch (error) {
        failExport(error);
      }
    },
    [project, runExport, showSavePicker, beginExport, finishExportSoon, failExport],
  );


  const projectRes = `${project.settings.width}×${project.settings.height}`;
  const aspectRatio = project.settings.width / project.settings.height;
  const isVertical = aspectRatio < 0.9;

  const exportOptions: Array<{
    label: string;
    iconName: string;
    desc: string;
    type: ExportType;
    recommended?: boolean;
    separator?: boolean;
  }> = [
    {
      label: "MP4 Standard",
      iconName: "bolt",
      desc: `${projectRes} H.264 - Web & social`,
      type: "mp4",
      recommended: true,
    },
    {
      label: "",
      iconName: "film",
      desc: "",
      type: "mp4",
      separator: true,
    },
    ...(isVertical
      ? []
      : [
          {
            label: "4K Standard",
            iconName: "film",
            desc: "3840×2160 - YouTube 4K",
            type: "4k" as ExportType,
          },
        ]),
    {
      label: "1080p High Quality",
      iconName: "film",
      desc: "1920×1080 30fps - High bitrate",
      type: "1080p-high",
    },
    {
      label: "1080p 60fps",
      iconName: "film",
      desc: "1920×1080 - Smooth playback",
      type: "1080p-60",
    },
    {
      label: "Audio Only (WAV)",
      iconName: "music.note",
      desc: "Uncompressed audio",
      type: "wav",
    },
  ];

  return (
    <header className="dsh-tools relative z-30" aria-busy={locked}>
      <DraftMenu disabled={locked} reload={draft.reload} />
      <span role="status" className="dsh-draft-status">
        {status}
        {revision > 0 && <span> · v{revision}</span>}
      </span>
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
              onClick={() => handleExport("mp4")}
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
                {exportOptions.map((option, index) =>
                  option.separator ? (
                    <div key={`sep-${index}`} className="my-1 border-t border-border" />
                  ) : (
                    <DropdownMenuItem
                      key={option.type + index}
                      icon={<Icon name={option.iconName} size={18} ariaHidden />}
                      label={
                        <div className="flex items-center gap-2">
                          <Text
                            type="label"
                            weight="bold"
                            className={option.recommended ? "text-accent" : "text-fg"}
                          >
                            {option.label}
                          </Text>
                          {option.recommended && (
                            <Text type="supporting" className="rounded bg-accent-soft px-1.5 py-0.5 text-[10px] text-accent">
                              Best match
                            </Text>
                          )}
                        </div>
                      }
                      description={
                        <div>
                          <Text type="supporting" color="secondary" display="block">
                            {option.desc}
                          </Text>
                          {exportEstimates.get(option.type) && (
                            <Text type="supporting" color="secondary" display="block" className="text-[10px]">
                              Est. {exportEstimates.get(option.type)?.formatted}
                            </Text>
                          )}
                        </div>
                      }
                      className={option.recommended ? "bg-accent-soft" : undefined}
                      onClick={() => handleExport(option.type)}
                    />
                  ),
                )}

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
                {project.settings.width}×{project.settings.height} •{" "}
                {project.settings.frameRate}fps
              </Text>
            </DropdownMenu>
          </div>
        )}
      </div>

      {/* ─── Auxiliary popups & dialogs ───────────────────────── */}
      <ExportDialog
        isOpen={!busy && isExportDialogOpen}
        onClose={() => setIsExportDialogOpen(false)}
        onExport={handleCustomExport}
        duration={project.timeline?.duration ?? 0}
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
