import React from "react";
import { separatePiDraftAudio } from "../../../pi/environment";
import { piEditorError, piEditorLabel, usePiEditorCopy } from "../../../pi/editor-copy";
import { clipMenuTitle } from "../../../pi/timeline-copy";
import type { ToolcraftContextMenuOption as ContextMenuOption } from "@openreel/ui";
import {
  Copy,
  Layers,
  Trash2,
  Scissors,
  Music,
  Unlink,
  Sparkles,
  Volume2,
  Film,
  Image,
  ArrowLeftToLine,
  ListChecks,
} from "@/icons/lucide-compat";
import { getClipMediaCapabilities, hasAudioLink, trackEditRestriction, type Clip, type Track } from "@openreel/core";
import { toast } from "../../../stores/notification-store";
import { useProjectStore } from "../../../stores/project-store";
import { useTimelineStore } from "../../../stores/timeline-store";
import { useUIStore } from "../../../stores/ui-store";
import { getTimelineTrackSelection } from "../../../utils/timeline-item-actions";

interface ClipContextMenuProps {
  clip: Clip;
  track: Track;
  onClose?: () => void;
  onRippleTrim?: () => void;
}

export function useClipContextMenuItems({
  clip,
  track,
  onClose,
  onRippleTrim,
}: ClipContextMenuProps): ContextMenuOption[] {
  const t = usePiEditorCopy();
  const {
    copyClips,
    duplicateClip,
    removeClip,
    rippleDeleteClip,
    splitClip,
    unlinkAudio,
    getMediaItem,
    copyEffects,
    pasteEffects,
    copiedEffects,
    closeGapBeforeClip,
  } = useProjectStore();
  const selectMultiple = useUIStore((state) => state.selectMultiple);

  const isPlayheadOnClip = useTimelineStore(state =>
    state.playheadPosition > clip.startTime &&
    state.playheadPosition < clip.startTime + clip.duration,
  );

  const hasGapBeforeClip = React.useMemo(() => {
    const sorted = [...track.clips].sort((a, b) => a.startTime - b.startTime);
    const idx = sorted.findIndex((c) => c.id === clip.id);
    if (idx < 0) return false;
    const prev = idx > 0 ? sorted[idx - 1] : null;
    const target = prev ? prev.startTime + prev.duration : 0;
    return clip.startTime - target > 0.0001;
  }, [track.clips, clip.id, clip.startTime]);

  const mediaItem = getMediaItem(clip.mediaId);
  const clipMediaType = clip.metadata?.audioOnly || clip.metadata?.separatedFromClipId
    ? "audio" : mediaItem?.type ?? track.type;
  const isVideo = clipMediaType === "video";
  const isAudio = clipMediaType === "audio";
  const isImage = clipMediaType === "image";
  const isVideoWithAudio = isVideo && mediaItem?.type === "video" &&
    getClipMediaCapabilities(clip, mediaItem).audio;

  const hasEffects = clip.effects && clip.effects.length > 0;
  const hasCopiedEffects = copiedEffects && copiedEffects.length > 0;

  const handleCopy = () => {
    copyClips([clip.id]);
    onClose?.();
  };

  const handleDuplicate = async () => {
    await duplicateClip(clip.id);
    onClose?.();
  };

  const handleSelectTrackClips = () => {
    const project = useProjectStore.getState().getFullProject();
    selectMultiple(getTimelineTrackSelection(project, track.id));
    onClose?.();
  };

  const handleDelete = async () => {
    await removeClip(clip.id);
    onClose?.();
  };

  const handleRippleDelete = async () => {
    await rippleDeleteClip(clip.id);
    onClose?.();
  };

  const handleSplit = async () => {
    const { playheadPosition } = useTimelineStore.getState();
    if (playheadPosition > clip.startTime && playheadPosition < clip.startTime + clip.duration) {
      await splitClip(clip.id, playheadPosition);
    }
    onClose?.();
  };

  const handleCloseGap = async () => {
    await closeGapBeforeClip(clip.id);
    onClose?.();
  };

  const handleSeparateAudio = async () => {
    onClose?.();
    await separatePiDraftAudio(clip.id);
  };

  const handleCopyEffects = () => {
    copyEffects(clip.id);
    onClose?.();
  };

  const handlePasteEffects = async () => {
    await pasteEffects(clip.id);
    onClose?.();
  };

  const typeLabel = clipMenuTitle(isVideo ? "Video" : isAudio ? "Audio" : isImage ? "Image" : "");

  const getClipTypeIcon = () => {
    if (isVideo) return <Film size={14} className="text-primary" aria-hidden />;
    if (isAudio) return <Volume2 size={14} className="text-blue-400" aria-hidden />;
    if (isImage) return <Image size={14} className="text-primary" aria-hidden />;
    return null;
  };

  const items: ContextMenuOption[] = [
    {
      type: "section",
      title: typeLabel,
      items: [
        {
          label: typeLabel,
          icon: getClipTypeIcon() ?? undefined,
          isDisabled: true,
        },
      ],
    },
    { type: "divider" },
    {
      label: "Copy Clip",
      icon: <Copy size={14} aria-hidden />,
      onClick: handleCopy,
    },
    {
      label: "Duplicate",
      icon: <Layers size={14} aria-hidden />,
      onClick: handleDuplicate,
    },
    {
      label: "Select All Clips on Track",
      icon: <ListChecks size={14} aria-hidden />,
      onClick: handleSelectTrackClips,
    },
    { type: "divider" },
    {
      label: "Split at Playhead",
      icon: <Scissors size={14} aria-hidden />,
      isDisabled: !isPlayheadOnClip,
      onClick: handleSplit,
    },
    {
      label: "Close Gap to Previous",
      icon: <ArrowLeftToLine size={14} aria-hidden />,
      isDisabled: !hasGapBeforeClip,
      onClick: handleCloseGap,
    },
  ];

  if (onRippleTrim && (isVideo || isAudio)) {
    items.push({
      label: t("Ripple trim…"),
      icon: <Scissors size={14} aria-hidden />,
      isDisabled: track.locked || clip.duration <= 0.001 || hasAudioLink(clip),
      onClick: onRippleTrim,
    });
  }

  if (isVideo || isImage) {
    items.push({
      type: "section",
      title: "Effects",
      items: [
        {
          label: "Copy Effects",
          icon: <Sparkles size={14} aria-hidden />,
          isDisabled: !hasEffects,
          onClick: handleCopyEffects,
        },
        {
          label: "Paste Effects",
          icon: <Sparkles size={14} aria-hidden />,
          isDisabled: !hasCopiedEffects,
          onClick: handlePasteEffects,
        },
      ],
    });
  }

  if (hasAudioLink(clip)) {
    items.push({
      label: piEditorLabel("Unlink Audio and Video"),
      isDisabled: Boolean(trackEditRestriction(track)),
      icon: <Unlink size={14} aria-hidden />,
      onClick: async () => {
        onClose?.();
        const result = await unlinkAudio(clip.id);
        if (!result.success) toast.error(piEditorLabel("Could not unlink audio"),
          result.error && piEditorError(result.error.message, "请检查关联片段和轨道状态。"));
      },
    });
  }

  if (isVideoWithAudio) {
    items.push({
      label: piEditorLabel("Separate Audio"),
      isDisabled: Boolean(trackEditRestriction(track)),
      icon: <Music size={14} aria-hidden />,
      onClick: handleSeparateAudio,
    });
  }

  if (isAudio) {
    items.push({
      type: "section",
      title: "Audio",
      items: [
        {
          label: "Copy Audio Effects",
          icon: <Volume2 size={14} aria-hidden />,
          isDisabled: !hasEffects,
          onClick: handleCopyEffects,
        },
        {
          label: "Paste Audio Effects",
          icon: <Volume2 size={14} aria-hidden />,
          isDisabled: !hasCopiedEffects,
          onClick: handlePasteEffects,
        },
      ],
    });
  }

  items.push(
    { type: "divider" },
    {
      label: "Ripple Delete",
      icon: <Trash2 size={14} aria-hidden />,
      onClick: handleRippleDelete,
    },
    {
      label: "Delete",
      icon: <Trash2 size={14} aria-hidden />,
      onClick: handleDelete,
    },
  );

  return items;
}
