import React, { useCallback, useState } from "react";
import {
  Image as ImageIcon, Film, Music, Plus, Upload, Trash2,
  Square, Circle, Triangle, Star, ArrowRight, Hexagon, FileCode, AlertTriangle,
  RefreshCw, Palette, Pencil,
} from "@/icons/lucide-compat";
import {
  BACKGROUND_PRESETS,
  generateBackgroundBlob,
  type BackgroundPreset,
} from "../../services/background-generator";
import type { ShapeType, TextStyle } from "@openreel/core";
import { useProjectStore } from "../../stores/project-store";
import { useUIStore } from "../../stores/ui-store";
import { useTimelineStore } from "../../stores/timeline-store";
import { mediaReferences, type MediaItem, type MediaReference, type Project } from "@openreel/core";
import { usesChinesePiEditorCopy as zh } from "../../pi/editor-copy-runtime";
import { assetLabel } from "../../pi/asset-copy";
import { AspectRatioMatchDialog } from "./dialogs/AspectRatioMatchDialog";
import { DraftPropertyDialog } from "./dialogs/DraftPropertyDialog";
import { validMediaLabel } from "../../services/draft-fields";
import { ProjectCaptionControls } from "./ProjectCaptionControls";
import { RecipesTab } from "./panels/RecipesTab";
import {
  EffectsPanel,
  TransitionsPanel,
} from "./panels/EffectsTransitionsPanel";
import { toast } from "../../stores/notification-store";
import { dropPiDraftMedia, replacePiDraftMedia } from "../../pi/environment";
import { PiAssetsNavigation, type AssetsTab } from "../../pi/PiAssetsNavigation";
import { saveFileHandle, saveDirectoryHandle } from "../../services/media-storage";
import { ToolcraftIconButton as IconButton } from "@openreel/ui";
import { ToolcraftSelectableCard as SelectableCard } from "@openreel/ui";
import { ToolcraftText as Text } from "@openreel/ui";
import { StickerPickerPanel } from "./inspector/StickerPickerPanel";
import { insertTimelineOverlay } from "../../stores/project/insert-timeline-overlay";

const formatDuration = (seconds: number): string => {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins.toString().padStart(2, "0")}:${secs
    .toString()
    .padStart(2, "0")}`;
};

const ASSETS_TABS: ReadonlyArray<{ value: AssetsTab; label: string }> = [
  { value: "media", label: "Media" },
  { value: "text", label: "Text" },
  { value: "graphics", label: "Graphics" },
  { value: "effects", label: "Effects" },
  { value: "transitions", label: "Transitions" },
  { value: "recipes", label: "Recipes" },
];

export const DEFAULT_TITLE_STYLE: Partial<TextStyle> = {
  fontSize: 96,
  fontWeight: 800,
  letterSpacing: -1,
};

export const TEXT_STYLE_PRESETS: ReadonlyArray<{
  name: string;
  text: string;
  style: Partial<TextStyle>;
}> = [
  { name: "Heading", text: "Heading", style: { fontSize: 72, fontWeight: 700 } },
  { name: "Subtitle", text: "Subtitle text", style: { fontSize: 36, fontWeight: 400 } },
  {
    name: "Lower Third",
    text: "Name Here",
    style: {
      fontSize: 32,
      fontWeight: 600,
      textAlign: "left",
      verticalAlign: "bottom",
      backgroundColor: "rgba(0, 0, 0, 0.7)",
    },
  },
  {
    name: "Caption",
    text: "Caption text here",
    style: {
      fontSize: 24,
      fontWeight: 400,
      verticalAlign: "bottom",
      shadowColor: "rgba(0, 0, 0, 0.8)",
      shadowBlur: 4,
      shadowOffsetX: 1,
      shadowOffsetY: 1,
    },
  },
  {
    name: "Hero",
    text: "MAKE IT MOVE",
    style: {
      fontSize: 112,
      fontWeight: 900,
      letterSpacing: -2,
      lineHeight: 0.95,
      strokeWidth: 3,
    },
  },
  {
    name: "Quote",
    text: "“Tell a better story.”",
    style: {
      fontSize: 54,
      fontWeight: 600,
      fontStyle: "italic",
      lineHeight: 1.25,
      shadowColor: "rgba(0, 0, 0, 0.65)",
      shadowBlur: 10,
      shadowOffsetY: 4,
    },
  },
  {
    name: "Outline",
    text: "OUTLINE",
    style: {
      fontSize: 80,
      fontWeight: 900,
      letterSpacing: 2,
      strokeColor: "#111827",
      strokeWidth: 5,
    },
  },
  {
    name: "Badge",
    text: "NEW RELEASE",
    style: {
      fontSize: 28,
      fontWeight: 800,
      letterSpacing: 3,
      backgroundColor: "rgba(17, 24, 39, 0.88)",
    },
  },
];

const PanelIconButton: React.FC<{
  label: string;
  icon: React.ComponentProps<typeof IconButton>["icon"];
  onClick: (event: React.MouseEvent) => void;
  className?: string;
}> = ({ label, icon, onClick, className }) => (
  <IconButton
    label={label}
    icon={icon}
    variant="ghost"
    size="sm"
    onClick={onClick}
    className={className}
  />
);

const PanelButton: React.FC<{
  label: string;
  onClick: (event: React.MouseEvent) => void;
  className?: string;
  isDisabled?: boolean;
  children?: React.ReactNode;
}> = ({ label, onClick, className, isDisabled, children }) => (
  <button
    type="button"
    aria-label={label}
    onClick={onClick}
    disabled={isDisabled}
    className={className}
  >
    {children ?? label}
  </button>
);






const MediaThumbnail: React.FC<{
  item: MediaItem;
  isSelected: boolean;
  onSelect: () => void;
  onDelete: () => void;
  onRename: () => void;
  renameDisabled: boolean;
  onReplace?: () => void;
  onDragStart: (e: React.DragEvent) => void;
  onAddToTimeline: () => void;
}> = ({
  item,
  isSelected,
  onSelect,
  onDelete,
  onRename,
  renameDisabled,
  onReplace,
  onDragStart,
  onAddToTimeline,
}) => {
  const [isHovered, setIsHovered] = useState(false);

  const getIcon = () => {
    switch (item.type) {
      case "video":
        return Film;
      case "audio":
        return Music;
      case "image":
        return ImageIcon;
      default:
        return Film;
    }
  };

  const Icon = getIcon();

  const iconColor = item.type === "audio"
    ? "text-primary/50"
    : item.type === "image"
      ? "text-primary/50"
      : "text-status-info/50";

  const borderClass = item.isPlaceholder
      ? "border-yellow-500 ring-1 ring-yellow-500/50 shadow-[0_0_10px_rgba(234,179,8,0.3)]"
      : isSelected
        ? "border-accent ring-1 ring-accent/40 shadow-sm"
        : "border-border hover:border-border-strong";

  const hoverOverlay = (
    <div className="absolute inset-0 bg-black/40 backdrop-blur-[1px] flex items-center justify-center gap-2 animate-in fade-in duration-200">
      {item.isPlaceholder ? (
        <>
          {onReplace && (
            <PanelIconButton
              label="Replace asset"
              icon={<RefreshCw size={14} className="text-yellow-500" />}
              onClick={(e) => { e.stopPropagation(); onReplace?.(); }}
              className="p-2 bg-yellow-500/20 rounded-full hover:bg-yellow-500/40 backdrop-blur-sm transition-colors"
            />
          )}
          <PanelIconButton
            label="Delete"
            icon={<Trash2 size={14} className="text-red-400" />}
            onClick={(e) => { e.stopPropagation(); onDelete(); }}
            className="p-2 bg-red-500/20 rounded-full hover:bg-red-500/40 backdrop-blur-sm transition-colors"
          />
        </>
      ) : (
        <>
          <PanelIconButton
            label="Add to timeline"
            icon={<Plus size={14} className="text-primary" />}
            onClick={(e) => { e.stopPropagation(); onAddToTimeline(); }}
            className="p-2 bg-primary/20 rounded-full hover:bg-primary/40 backdrop-blur-sm transition-colors"
          />
          <PanelIconButton
            label="Delete"
            icon={<Trash2 size={14} className="text-red-400" />}
            onClick={(e) => { e.stopPropagation(); onDelete(); }}
            className="p-2 bg-red-500/20 rounded-full hover:bg-red-500/40 backdrop-blur-sm transition-colors"
          />
        </>
      )}
    </div>
  );

  return (
    <div className="flex min-w-0 flex-col" data-pi-media-id={item.id}>
      {/* Thumbnail container */}
      <div
        draggable={!item.isPlaceholder}
        onDragStart={onDragStart}
        onClick={onSelect}
        onDoubleClick={(e) => {
          e.stopPropagation();
          if (item.isPlaceholder) onReplace?.();
          else onAddToTimeline();
        }}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        className={`h-[78px] bg-bg-2 rounded-lg border relative group cursor-pointer transition-all overflow-hidden ${borderClass}`}
      >
        {/* Thumbnail or placeholder */}
        {item.thumbnailUrl ? (
          <img
            src={item.thumbnailUrl}
            alt={item.name}
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center bg-bg-2">
            <Icon size={24} className={iconColor} />
          </div>
        )}

        {/* Audio waveform placeholder */}
        {item.type === "audio" && (
          <div className="absolute top-1/2 left-0 right-0 h-4 flex items-center gap-px px-2 -translate-y-1/2">
            {[...Array(10)].map((_, i) => (
              <div
                key={i}
                className="flex-1 bg-primary/30 rounded-full"
                style={{ height: `${Math.random() * 100}%` }}
              />
            ))}
          </div>
        )}

        {/* Missing Asset Badge */}
        {item.isPlaceholder && (
          <div className="absolute top-1 left-1 px-1.5 py-0.5 bg-yellow-500 rounded text-[8px] text-black font-bold flex items-center gap-1">
            <AlertTriangle size={10} />
            Missing
          </div>
        )}

        {/* Duration badge on thumbnail */}
        {item.metadata?.duration && (
          <div className="absolute bottom-1.5 right-1.5 px-[5px] py-[2px] bg-black/60 rounded text-[10px] font-semibold text-white tabular-nums">
            {formatDuration(item.metadata.duration)}
          </div>
        )}

        {/* Warning icon overlay for placeholders */}
        {item.isPlaceholder && !isHovered && (
          <div className="absolute inset-0 flex items-center justify-center bg-yellow-500/10">
            <AlertTriangle size={32} className="text-yellow-500/50" />
          </div>
        )}

        {/* Hover overlay with actions */}
        {isHovered && hoverOverlay}

        {/* Selection indicator */}
        {isSelected && (
          <div className="absolute top-1 right-1 w-2 h-2 bg-accent rounded-full shadow-sm" />
        )}
      </div>

      {/* Filename below thumbnail */}
      <div
        className="mt-1.5 flex min-w-0 items-center gap-1 text-[12px] font-medium text-fg-2"
        title={item.name}
      >
        <span className="min-w-0 flex-1 truncate">{item.name}</span>
        <IconButton
          label={zh() ? `重命名素材 ${item.name}` : `Rename media ${item.name}`}
          icon={<Pencil size={12} aria-hidden />}
          size="sm" variant="ghost" className="shrink-0"
          isDisabled={renameDisabled}
          onClick={onRename}
        />
        {!item.isPlaceholder && onReplace && (
          <PanelIconButton
            label="Replace asset"
            icon={<RefreshCw size={12} aria-hidden />}
            onClick={onReplace}
          />
        )}
      </div>
    </div>
  );
};

type MediaRemoval = { item: MediaItem; refs: MediaReference[]; project: Project };

function MediaNameDialog({ item, close }: { item: MediaItem; close: () => void }) {
  const { project, renameMedia } = useProjectStore();
  const [initial] = useState({ id: project.id, label: item.name });
  const [name, setName] = useState(initial.label);
  const valid = validMediaLabel(name);
  return (
    <DraftPropertyDialog title={zh() ? "重命名素材" : "Rename media"}
      confirm={zh() ? "保存名称" : "Save name"} close={close}
      stale={initial.id !== project.id || !project.mediaLibrary.items.some(current =>
        current.id === item.id && current.name === initial.label && current.blob === item.blob)}
      disabled={!valid || name.trim() === initial.label}
      submit={() => renameMedia(item.id, name.trim())}>
      <p>{zh() ? "仅修改草稿中的显示名称，原文件名保持不变。" : "Only the draft label changes. The original file keeps its name."}</p>
      <label className="block">{zh() ? "素材名称" : "Media name"}
        <input className="w-full min-w-0 rounded-md border border-border bg-bg px-2 py-1.5 text-fg"
          value={name} onFocus={event => event.target.select()} aria-invalid={!valid}
          onChange={event => setName(event.target.value)} />
      </label>
      {!valid && <p role="alert">{zh() ? "请输入有效的素材名称。" : "Enter a valid media name."}</p>}
    </DraftPropertyDialog>
  );
}

function MediaRemovalDialog({ review, close, remove }: {
  review: MediaRemoval; close: () => void; remove: () => void;
}) {
  const dialog = React.useRef<HTMLDialogElement>(null);
  React.useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const { refs, item } = review;
  const blocked = refs.some(ref => ref.protected);
  return (
    <dialog className="dsh-review" ref={dialog} aria-labelledby="source-removal-title" onCancel={close}>
      <h2 id="source-removal-title">
        {zh() ? `素材有 ${refs.length} 处引用` : `Source used in ${refs.length} places`}
      </h2>
      <strong>{item.name}</strong>
      <ol className="my-2 max-h-[35vh] overflow-auto">
        {refs.map((ref, index) => (
          <li key={index}>
            {ref.name}{ref.startTime !== undefined && ` · ${ref.startTime.toFixed(2)} ${zh() ? "秒" : "s"}`}
            {ref.protected && (zh() ? " · 受保护" : " · protected")}
          </li>
        ))}
      </ol>
      <p>
        {blocked
          ? (zh() ? "请先在时间线或合成中处理锁定、分组或关联的内容。" : "Resolve locked, grouped or linked items in the timeline or composition first.")
          : (zh() ? "将从素材库和时间线同时移除。原始文件会保留。" : "Remove the source and the listed clips together. The original file will be kept.")}
      </p>
      <footer className="flex-wrap">
        <button type="button" onClick={close}>{zh() ? "取消" : "Cancel"}</button>
        <button type="button" onClick={() => { close(); void replacePiDraftMedia(item.id); }}>
          {zh() ? "替换素材" : "Replace asset"}
        </button>
        {!blocked && (
          <button type="button" onClick={remove}>
            {zh() ? `删除素材及 ${refs.length} 个片段` : `Remove source and ${refs.length} clip(s)`}
          </button>
        )}
      </footer>
    </dialog>
  );
}

const EmptyState: React.FC = () => (
  <div className="flex flex-col items-center gap-2 px-4 py-6 text-center">
    <Upload size={22} className="text-fg-muted" aria-hidden />
    <Text type="body" color="secondary" weight="bold" display="block" className="text-sm text-fg">
      No media imported
    </Text>
    <Text type="supporting" color="secondary" display="block" className="text-xs text-fg-3">
      Drag files here or use Import media in the top bar.
    </Text>
  </div>
);

const LoadingIndicator: React.FC<{ message: string }> = ({ message }) => (
  <div className="absolute inset-0 bg-bg-1/90 backdrop-blur-sm flex flex-col items-center justify-center z-50">
    <div className="w-10 h-10 border-2 border-accent border-t-transparent rounded-full animate-spin mb-3" />
    <Text type="body" color="secondary" display="block" className="text-sm text-fg-2">{message}</Text>
  </div>
);

export const AssetsPanel: React.FC = () => {
  const [activeTab, setActiveTab] = useState<AssetsTab>("media");

  const [isDragOver, setIsDragOver] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [importProgress, setImportProgress] = useState("");
  const [showOnlyMissing, setShowOnlyMissing] = useState(false);
  const [removal, setRemoval] = useState<MediaRemoval | null>(null);
  const [renaming, setRenaming] = useState<MediaItem | null>(null);
  const exporting = useUIStore(s => s.exportState.isExporting);
  const [showAspectRatioDialog, setShowAspectRatioDialog] = useState(false);
  const [aspectRatioDialogData, setAspectRatioDialogData] = useState<{
    videoWidth: number;
    videoHeight: number;
    itemToAdd: MediaItem;
  } | null>(null);
  const [sortOrder, setSortOrder] = useState<"none" | "asc" | "desc">("none");
  const [generatingBackground, setGeneratingBackground] = useState<
    string | null
  >(null);
  const [backgroundCategory, setBackgroundCategory] = useState<
    "all" | "solid" | "gradient" | "pattern" | "mesh"
  >("all");

  // Project store
  const {
    project,
    importMedia,
    deleteMedia,
    replaceMediaAsset,
    updateSettings,
  } = useProjectStore();
  const mediaItems = project.mediaLibrary.items;

  // UI store
  const { select, isSelected, startDrag } = useUIStore();

  // Count missing assets
  const missingAssetsCount = mediaItems.filter(
    (item) => item.isPlaceholder,
  ).length;

  // Filter media items by the missing-assets toggle, then optional sort
  const baseFilteredItems = mediaItems.filter((item) =>
    showOnlyMissing && missingAssetsCount ? item.isPlaceholder : true,
  );
  const filteredItems =
    sortOrder === "none"
      ? baseFilteredItems
      : [...baseFilteredItems].sort((a, b) => {
          const comparison = a.name.localeCompare(b.name);
          return sortOrder === "desc" ? -comparison : comparison;
        });

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length) void dropPiDraftMedia(files);
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(true);
  }, []);

  const handleDragLeave = useCallback(() => {
    setIsDragOver(false);
  }, []);

  // Handle media item selection
  const handleSelectItem = useCallback(
    (itemId: string) => {
      select({ type: "clip", id: itemId });
    },
    [select],
  );

  async function removeSource(review: MediaRemoval) {
    setRemoval(null);
    if (review.project === useProjectStore.getState().project) {
      const result = await deleteMedia(review.item.id, review.refs.map(ref => ref.id));
      if (result.success) return;
    }
    toast.error(zh() ? "草稿已更改，请重新检查素材引用。" : "The draft changed. Review the source again.");
  }

  function handleDeleteItem(item: MediaItem) {
    const refs = mediaReferences(project).filter(ref => ref.mediaId === item.id);
    const review = { item, refs, project };
    if (refs.length) setRemoval(review);
    else void removeSource(review);
  }

  const handleRelinkFromFolder = useCallback(async () => {
    if (!("showDirectoryPicker" in window)) {
      toast.error("Folder picker not supported", "Please relink assets individually using the refresh button on each missing asset.");
      return;
    }
    let dirHandle: FileSystemDirectoryHandle;
    try {
      dirHandle = await (window as unknown as { showDirectoryPicker: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker();
    } catch {
      return; // user cancelled
    }

    const { project } = useProjectStore.getState();
    const placeholders = project.mediaLibrary.items.filter((item) => item.isPlaceholder);
    if (placeholders.length === 0) return;

    // Persist the directory handle for future auto-restore
    try { await saveDirectoryHandle(project.id, dirHandle); } catch { /* best-effort */ }

    // Build a name:size → {File, handle} map for reliable matching
    const fileMap = new Map<string, { file: File; handle: FileSystemFileHandle }>();
    const entries = (dirHandle as unknown as { entries: () => AsyncIterableIterator<[string, FileSystemHandle]> }).entries();
    for await (const [, fh] of entries) {
      if ((fh as FileSystemHandle).kind === "file") {
        const fileHandle = fh as FileSystemFileHandle;
        const file = await fileHandle.getFile();
        fileMap.set(`${file.name.toLowerCase()}:${file.size}`, { file, handle: fileHandle });
      }
    }

    setIsImporting(true);
    let linked = 0;
    for (const item of placeholders) {
      // Match on original source file name + size (same strategy as auto-restore)
      const key = item.sourceFile
        ? `${item.sourceFile.name.toLowerCase()}:${item.sourceFile.size}`
        : null;
      const entry = key ? fileMap.get(key) : null;
      if (entry) {
        setImportProgress(zh() ? `正在重新链接 ${item.name}…` : `Relinking ${item.name}…`);
        try {
          const result = await replaceMediaAsset(item.id, entry.file, dirHandle.name);
          if (!result.success) continue;
          // Only remember files that passed source validation.
          try { await saveFileHandle(entry.file.name, entry.file.size, entry.handle); } catch { /* best-effort */ }
          linked++;
        } catch (err) {
          console.error(`[AssetsPanel] Failed to relink ${item.name}:`, err);
        }
      }
    }
    setIsImporting(false);
    setImportProgress("");

    if (linked > 0) {
      toast.success(`Relinked ${linked} of ${placeholders.length} asset${placeholders.length !== 1 ? "s" : ""}`);
    } else {
      toast.error("No matches found", "None of the files in the selected folder matched the missing assets by filename.");
    }
  }, [replaceMediaAsset]);

  // Handle drag start for timeline placement
  const handleItemDragStart = useCallback(
    (e: React.DragEvent, item: MediaItem) => {
      e.dataTransfer.setData(
        "application/json",
        JSON.stringify({ mediaId: item.id }),
      );
      e.dataTransfer.effectAllowed = "copy";
      startDrag("media", { mediaId: item.id, mediaType: item.type });
    },
    [startDrag],
  );

  const addMediaToTimeline = useCallback(async (item: MediaItem) => {
    const { addClipToNewTrack } = useProjectStore.getState();
    await addClipToNewTrack(item.id, useTimelineStore.getState().playheadPosition);
  }, []);

  const handleConfirmAspectRatioMatch = useCallback(async () => {
    if (!aspectRatioDialogData) return;

    await updateSettings({
      width: aspectRatioDialogData.videoWidth,
      height: aspectRatioDialogData.videoHeight,
    });

    const itemToAdd = aspectRatioDialogData.itemToAdd;
    setShowAspectRatioDialog(false);
    setAspectRatioDialogData(null);

    await addMediaToTimeline(itemToAdd);
  }, [aspectRatioDialogData, updateSettings, addMediaToTimeline]);

  const handleCancelAspectRatioMatch = useCallback(async () => {
    if (!aspectRatioDialogData) return;

    const itemToAdd = aspectRatioDialogData.itemToAdd;
    setShowAspectRatioDialog(false);
    setAspectRatioDialogData(null);

    await addMediaToTimeline(itemToAdd);
  }, [aspectRatioDialogData, addMediaToTimeline]);

  const handleAddToTimeline = useCallback(
    async (item: MediaItem) => {
      const { project: currentProject } = useProjectStore.getState();
      const tracks = currentProject.timeline.tracks;
      const hasClips = tracks.some((track) => track.clips.length > 0);

      if (
        !hasClips &&
        item.type === "video" &&
        item.metadata?.width &&
        item.metadata?.height
      ) {
        const videoWidth = item.metadata.width;
        const videoHeight = item.metadata.height;
        const projectWidth = currentProject.settings.width;
        const projectHeight = currentProject.settings.height;

        if (videoWidth !== projectWidth || videoHeight !== projectHeight) {
          setAspectRatioDialogData({ videoWidth, videoHeight, itemToAdd: item });
          setShowAspectRatioDialog(true);
          return;
        }
      }

      await addMediaToTimeline(item);
    },
    [addMediaToTimeline],
  );

  const handleImportBackground = useCallback(
    async (preset: BackgroundPreset) => {
      setGeneratingBackground(preset.id);
      try {
        const { width, height } = project.settings;
        const blob = await generateBackgroundBlob(preset, width, height);
        const file = new File([blob], `${assetLabel(preset.name)}_${width}x${height}.png`, {
          type: "image/png",
        });
        const result = await importMedia(file);
        if (result.success && result.actionId) {
          const { addClipToNewTrack } = useProjectStore.getState();
          await addClipToNewTrack(result.actionId);
        }
      } catch (error) {
        console.error("Failed to generate background:", error);
      } finally {
        setGeneratingBackground(null);
      }
    },
    [importMedia, project.settings],
  );

  const filteredBackgrounds = BACKGROUND_PRESETS.filter(
    (preset) =>
      backgroundCategory === "all" || preset.category === backgroundCategory,
  );

  const renderSectionContent = (tab: AssetsTab): React.ReactNode => {
    switch (tab) {
      case "media":
        return (
          <div className="flex min-h-0 flex-1 flex-col">
            <ProjectCaptionControls />
            {filteredItems.length > 0 && (
              <div className="flex items-center gap-2 shrink-0 px-4 py-2">
                <span className="text-[13px] font-semibold text-fg-2">Project Media</span>
                <span className="mr-auto text-xs text-fg-muted">{filteredItems.length}</span>
                <button
                  type="button"
                  aria-label="Sort media"
                  onClick={() =>
                    setSortOrder((prev) =>
                      prev === "none" ? "asc" : prev === "asc" ? "desc" : "none",
                    )
                  }
                  className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-hover"
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="var(--fg-3)"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                  >
                    <path d="M3 7h13M3 7l3-3M3 7l3 3M21 17H8M21 17l-3-3M21 17l-3 3" />
                  </svg>
                </button>
              </div>
            )}

            {missingAssetsCount > 0 && (
              <div className="px-4 pb-3 space-y-2">
                <PanelButton
                  label="Show Only Missing Assets"
                  onClick={() => setShowOnlyMissing(!showOnlyMissing)}
                  className={`w-full px-3 py-2 rounded-lg border text-xs font-medium transition-all flex items-center justify-between ${
                    showOnlyMissing
                      ? "bg-yellow-500/10 border-yellow-500 text-yellow-500"
                      : "bg-background-tertiary border-border text-text-secondary hover:border-yellow-500/50"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <AlertTriangle size={14} />
                    <span>Show Only Missing Assets</span>
                  </div>
                  <div className="px-2 py-0.5 rounded-full bg-yellow-500 text-black text-[10px] font-bold">
                    {missingAssetsCount}
                  </div>
                </PanelButton>
                <PanelButton
                  label="Relink from Folder"
                  onClick={handleRelinkFromFolder}
                  className="w-full px-3 py-2 rounded-lg border border-yellow-500/40 bg-yellow-500/5 text-yellow-500 text-xs font-medium transition-all hover:bg-yellow-500/15 flex items-center gap-2"
                >
                  <RefreshCw size={14} />
                  <span>Relink from Folder…</span>
                </PanelButton>
              </div>
            )}

            <div
              className={`min-h-0 flex-1 overflow-y-auto overscroll-contain custom-scrollbar ${isDragOver ? "bg-accent-soft" : ""}`}
              data-pi-media-dropzone=""
              onDrop={handleDrop}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
            >
              <div className="px-4 pb-[18px] relative">
                {filteredItems.length === 0 ? (
                  <EmptyState />
                ) : (
                  <div className="grid grid-cols-2 gap-3">
                    {filteredItems.map((item) => (
                      <MediaThumbnail
                        key={item.id}
                        item={item}
                        isSelected={isSelected(item.id)}
                        onSelect={() => handleSelectItem(item.id)}
                        onDelete={() => handleDeleteItem(item)}
                        onRename={() => setRenaming(item)}
                        renameDisabled={exporting || isImporting}
                        onReplace={() => void replacePiDraftMedia(item.id)}
                        onDragStart={(e) => handleItemDragStart(e, item)}
                        onAddToTimeline={() => handleAddToTimeline(item)}
                      />
                    ))}
                  </div>
                )}

                {isDragOver && (
                  <div className="absolute inset-4 border-2 border-dashed border-accent rounded-xl flex items-center justify-center bg-accent-soft pointer-events-none z-50 backdrop-blur-sm">
                    <div className="text-accent text-sm font-bold bg-bg-1 px-4 py-2 rounded-full shadow-lg">
                      Drop files to import
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      case "graphics":
        return (
          <div className="flex min-h-0 flex-1 flex-col border-t border-border/70">
            <div className="min-h-0 flex-1 overflow-auto">
              <div className="px-4 py-4">
                <div className="mb-6">
                  <div className="flex items-center justify-between mb-3">
                    <Text type="label" color="secondary" weight="bold" display="block" className="flex items-center gap-1.5 text-xs">
                      <Palette size={12} />
                      Backgrounds
                    </Text>
                  </div>
                  <div className="flex gap-1.5 mb-3 flex-wrap">
                    {(["all", "solid", "gradient", "mesh", "pattern"] as const).map(
                      (cat) => (
                        <SelectableCard
                          key={cat}
                          label={assetLabel(cat.charAt(0).toUpperCase() + cat.slice(1))}
                          isSelected={backgroundCategory === cat}
                          onChange={() => setBackgroundCategory(cat)}
                          onClick={() => setBackgroundCategory(cat)}
                          padding={1}
                          variant={backgroundCategory === cat ? "green" : "muted"}
                          className={`px-2.5 py-1 text-[10px] rounded-md transition-all ${
                            backgroundCategory === cat
                              ? "bg-primary text-white"
                              : "bg-background-tertiary text-text-muted hover:text-text-secondary"
                          }`}
                        >
                          {assetLabel(cat.charAt(0).toUpperCase() + cat.slice(1))}
                        </SelectableCard>
                      ),
                    )}
                  </div>
                  <div className="grid grid-cols-4 gap-2">
                    {filteredBackgrounds.map((preset) => (
                      <PanelButton
                        key={preset.id}
                        label={assetLabel(preset.name)}
                        onClick={() => handleImportBackground(preset)}
                        isDisabled={generatingBackground !== null}
                        className="aspect-square rounded-lg border border-border hover:border-primary/50 transition-all overflow-hidden relative group disabled:opacity-50"
                      >
                        <span className="absolute inset-0" style={{ background: preset.thumbnail }} />
                        {generatingBackground === preset.id && (
                          <div className="absolute inset-0 bg-black/50 flex items-center justify-center">
                            <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                          </div>
                        )}
                        <div className="absolute inset-0 bg-black/0 group-hover:bg-black/30 transition-all flex items-center justify-center opacity-0 group-hover:opacity-100">
                          <Plus size={16} className="text-white" />
                        </div>
                        <span className="absolute bottom-0 left-0 right-0 text-[8px] text-white bg-black/60 py-0.5 px-1 truncate opacity-0 group-hover:opacity-100 transition-opacity">
                          {assetLabel(preset.name)}
                        </span>
                      </PanelButton>
                    ))}
                  </div>
                </div>

                <div className="mb-6">
                  <Text type="label" color="secondary" weight="bold" display="block" className="mb-3 text-xs">
                    Shapes
                  </Text>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      {
                        type: "rectangle" as ShapeType,
                        icon: Square,
                        label: "Rectangle",
                      },
                      { type: "circle" as ShapeType, icon: Circle, label: "Circle" },
                      {
                        type: "triangle" as ShapeType,
                        icon: Triangle,
                        label: "Triangle",
                      },
                      { type: "star" as ShapeType, icon: Star, label: "Star" },
                      {
                        type: "arrow" as ShapeType,
                        icon: ArrowRight,
                        label: "Arrow",
                      },
                      {
                        type: "polygon" as ShapeType,
                        icon: Hexagon,
                        label: "Polygon",
                      },
                    ].map((shape) => (
                      <PanelButton
                        key={shape.type}
                        label={shape.label}
                        onClick={async () => {
                          const { playheadPosition } = useTimelineStore.getState();
                          const created = await insertTimelineOverlay(
                            playheadPosition,
                            5,
                            (trackId) =>
                              useProjectStore
                                .getState()
                                .createShapeClip(
                                  trackId,
                                  playheadPosition,
                                  shape.type,
                                ),
                          );
                          if (created) {
                            select({
                              type: "shape-clip",
                              id: created.id,
                              trackId: created.trackId,
                            });
                          }
                        }}
                        className="aspect-square bg-background-tertiary rounded-lg border border-border hover:border-primary/50 hover:bg-primary/5 transition-all flex flex-col items-center justify-center gap-1 group"
                      >
                        <shape.icon
                          size={20}
                          className="text-text-secondary group-hover:text-primary transition-colors"
                        />
                        <span className="text-[9px] text-text-muted group-hover:text-text-secondary">
                          {shape.label}
                        </span>
                      </PanelButton>
                    ))}
                  </div>
                </div>

                <div className="mb-6">
                  <Text type="label" color="secondary" weight="bold" display="block" className="mb-3 text-xs">
                    SVG Import
                  </Text>
                  <PanelButton
                    label="Import SVG File"
                    onClick={() => {
                      const input = document.createElement("input");
                      input.type = "file";
                      input.accept = ".svg";
                      input.onchange = async (e) => {
                        const file = (e.target as HTMLInputElement).files?.[0];
                        if (file) {
                          const { playheadPosition } = useTimelineStore.getState();
                          const content = await file.text();
                          const created = await insertTimelineOverlay(
                            playheadPosition,
                            5,
                            (trackId) =>
                              useProjectStore
                                .getState()
                                .importSVG(content, trackId, playheadPosition),
                          );
                          if (created) {
                            select({
                              type: "shape-clip",
                              id: created.id,
                              trackId: created.trackId,
                            });
                          }
                        }
                      };
                      input.click();
                    }}
                    className="w-full py-3 bg-background-tertiary rounded-lg border border-border hover:border-primary/50 hover:bg-primary/5 transition-all flex items-center justify-center gap-2 group"
                  >
                    <FileCode
                      size={16}
                      className="text-text-secondary group-hover:text-primary transition-colors"
                    />
                    <span className="text-xs text-text-secondary group-hover:text-text-primary">
                      Import SVG File
                    </span>
                  </PanelButton>
                </div>

                <div className="mb-6">
                  <StickerPickerPanel />
                </div>
              </div>
            </div>
          </div>
        );
      case "text":
        return (
          <div className="flex min-h-0 flex-1 flex-col border-t border-border/70">
            <div className="min-h-0 flex-1 overflow-auto">
              <div className="min-w-0 px-4 py-4 space-y-3">
                <PanelButton
                  label="Add Title"
                  onClick={async () => {
                    const { playheadPosition } = useTimelineStore.getState();
                    const created = await insertTimelineOverlay(
                      playheadPosition,
                      5,
                      (trackId) =>
                        useProjectStore
                          .getState()
                          .createTextClip(
                            trackId,
                            playheadPosition,
                            assetLabel("New Title"),
                            5,
                            DEFAULT_TITLE_STYLE,
                          ),
                    );
                    if (created) {
                      select({
                        type: "text-clip",
                        id: created.id,
                        trackId: created.trackId,
                      });
                    }
                  }}
                  className="flex min-h-[72px] w-full min-w-0 flex-col items-center justify-center rounded-lg border border-border bg-background-tertiary px-3 py-3 text-center transition-all hover:border-primary/50 hover:bg-primary/5"
                >
                  <span className="block max-w-full truncate text-base font-bold leading-tight text-text-primary">
                    Add Title
                  </span>
                  <Text
                    type="supporting"
                    color="secondary"
                    display="block"
                    maxLines={1}
                    className="mt-1 max-w-full text-[11px] leading-tight"
                  >
                    Click to add text to timeline
                  </Text>
                </PanelButton>
                <div className="grid min-w-0 grid-cols-2 gap-2">
                  {TEXT_STYLE_PRESETS.map((preset) => (
                    <PanelButton
                      key={preset.name}
                      label={assetLabel(preset.name)}
                      onClick={async () => {
                        const { playheadPosition } = useTimelineStore.getState();
                        const created = await insertTimelineOverlay(
                          playheadPosition,
                          5,
                          (trackId) =>
                            useProjectStore
                              .getState()
                              .createTextClip(
                                trackId,
                                playheadPosition,
                                assetLabel(preset.text),
                                5,
                                preset.style,
                              ),
                        );
                        if (created) {
                          select({
                            type: "text-clip",
                            id: created.id,
                            trackId: created.trackId,
                          });
                        }
                      }}
                      className="flex min-h-[44px] min-w-0 items-center justify-center rounded-lg border border-border bg-background-tertiary px-2 py-2 text-center text-xs font-medium leading-tight text-text-secondary transition-all hover:border-primary/50 hover:bg-primary/5 hover:text-text-primary"
                    >
                      <span className="block max-w-full truncate">
                        {assetLabel(preset.name)}
                      </span>
                    </PanelButton>
                  ))}
                </div>
              </div>
            </div>
          </div>
        );
      case "effects":
        return (
          <div className="flex min-h-0 flex-1 flex-col border-t border-border/70 bg-bg-1">
            <EffectsPanel />
          </div>
        );
      case "transitions":
        return (
          <div className="flex min-h-0 flex-1 flex-col border-t border-border/70 bg-bg-1">
            <TransitionsPanel />
          </div>
        );
      case "recipes":
        return (
          <div className="flex min-h-0 flex-1 flex-col border-t border-border/70 bg-background-secondary content-area-fix">
            <RecipesTab />
          </div>
        );
      default:
        return null;
    }
  };

  return (
    <div
      data-tour="assets"
      className="w-full h-full min-h-0 bg-bg-1 overflow-hidden flex flex-col relative"
    >
      <PiAssetsNavigation tabs={ASSETS_TABS} activeTab={activeTab} onSelect={setActiveTab} />

      {/* ── Body: section content fills the remaining space ──── */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0 h-full bg-bg-1 relative">
        {isImporting && (
          <LoadingIndicator message={importProgress || "Importing media..."} />
        )}

        {/* Dynamic Section Content */}
        <div className="flex-1 min-h-0 relative flex flex-col overflow-hidden">
          {activeTab !== "media" && (
            <div
              data-pi-asset-section-heading=""
              className="min-w-0 px-4 pt-[18px] pb-0 shrink-0"
            >
              <div
                className="truncate font-bold text-[18px] text-fg"
                title={ASSETS_TABS.find((t) => t.value === activeTab)?.label}
              >
                {ASSETS_TABS.find((t) => t.value === activeTab)?.label}
              </div>
            </div>
          )}
          {renderSectionContent(activeTab)}
        </div>
      </div>

      {renaming && <MediaNameDialog item={renaming} close={() => setRenaming(null)} />}
      {removal && (
        <MediaRemovalDialog
          review={removal}
          close={() => setRemoval(null)}
          remove={() => void removeSource(removal)}
        />
      )}

      {aspectRatioDialogData && (
        <AspectRatioMatchDialog
          isOpen={showAspectRatioDialog}
          videoWidth={aspectRatioDialogData.videoWidth}
          videoHeight={aspectRatioDialogData.videoHeight}
          currentWidth={project.settings.width}
          currentHeight={project.settings.height}
          onConfirm={handleConfirmAspectRatioMatch}
          onCancel={handleCancelAspectRatioMatch}
        />
      )}

    </div>
  );
};
