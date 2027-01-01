import { usesChinesePiEditorCopy as zh } from "../../../pi/editor-copy-runtime";
import { inspectorLabel } from "../../../pi/inspector-copy";
import React, {
  useState,
  useCallback,
  useMemo,
  useEffect,
  useRef,
} from "react";
import { ToolcraftButton as Button } from "@openreel/ui";
import { ToolcraftCard as Card } from "@openreel/ui";
import { ToolcraftClickableCard as ClickableCard } from "@openreel/ui";
import { ToolcraftSliderControl } from "@openreel/ui";
import { ToolcraftText as Text } from "@openreel/ui";
import {
  Play,
  ArrowRight,
  ArrowLeft,
  Zap,
  RefreshCw,
  Check,
} from "@/icons/lucide-compat";
import { useProjectStore } from "../../../stores/project-store";
import { useUIStore } from "../../../stores/ui-store";
import { toast } from "../../../stores/notification-store";
import { usePiEditorCopy, type PiEditorTranslator } from "../../../pi/editor-copy";
import {
  getPresetLibrary,
  motionPresetKeyframes,
  isBuiltInMotionPreset,
  type MotionPreset,
  type PresetCategory,
} from "../../../services/motion-presets";
import type {
  Keyframe,
  Transform,
} from "@openreel/core";

const CATEGORY_CONFIG: {
  id: PresetCategory;
  name: string;
  icon: React.ElementType;
}[] = [
  { id: "entrance", name: "In", icon: ArrowRight },
  { id: "exit", name: "Out", icon: ArrowLeft },
  { id: "emphasis", name: "Emphasis", icon: Zap },
  { id: "transition", name: "Transition", icon: RefreshCw },
];

function motionPresetName(preset: MotionPreset, translate: PiEditorTranslator): string {
  if (!isBuiltInMotionPreset(preset.id)) return preset.name;
  if (preset.id === "pop") {
    const entrance = translate("Pop In");
    return entrance === "Pop In" ? preset.name : entrance;
  }
  return translate(preset.name);
}

function buildPreviewCSSKeyframes(preset: MotionPreset): globalThis.Keyframe[] {
  const keyframes: globalThis.Keyframe[] = [];
  const steps = 10;

  for (let i = 0; i <= steps; i++) {
    const progress = i / steps;
    const time = progress * preset.duration;

    let opacity = 1;
    let translateX = 0;
    let translateY = 0;
    let scaleX = 1;
    let scaleY = 1;
    let rotation = 0;

    for (const track of preset.tracks) {
      let value = 0;
      const keyframesBefore = track.keyframes.filter((kf) => kf.time <= time);
      const keyframesAfter = track.keyframes.filter((kf) => kf.time > time);

      if (keyframesBefore.length > 0 && keyframesAfter.length > 0) {
        const before = keyframesBefore[keyframesBefore.length - 1];
        const after = keyframesAfter[0];
        const localProgress = (time - before.time) / (after.time - before.time);
        value = before.value + (after.value - before.value) * localProgress;
      } else if (keyframesBefore.length > 0) {
        value = keyframesBefore[keyframesBefore.length - 1].value;
      } else if (keyframesAfter.length > 0) {
        value = keyframesAfter[0].value;
      }

      switch (track.property) {
        case "opacity":
          opacity = value;
          break;
        case "position.x":
          translateX = value * 0.3;
          break;
        case "position.y":
          translateY = value * 0.3;
          break;
        case "scale":
        case "scale.x":
          scaleX = value;
          break;
        case "scale.y":
          scaleY = value;
          break;
        case "rotation":
          rotation = value;
          break;
      }
    }

    keyframes.push({
      opacity,
      transform: `translate(${translateX}px, ${translateY}px) scale(${scaleX}, ${scaleY}) rotate(${rotation}deg)`,
      offset: progress,
    });
  }

  return keyframes;
}

interface PresetCardProps {
  preset: MotionPreset;
  duration: number;
  isApplied: boolean;
  onApply: () => void;
}

const PresetCard: React.FC<PresetCardProps> = ({
  preset,
  duration,
  isApplied,
  onApply,
}) => {
  const t = usePiEditorCopy();
  const name = motionPresetName(preset, t);
  const [isHovered, setIsHovered] = useState(false);
  const previewRef = useRef<HTMLDivElement>(null);
  const animationRef = useRef<Animation | null>(null);

  useEffect(() => {
    if (!isHovered || !previewRef.current) {
      if (animationRef.current) {
        animationRef.current.cancel();
        animationRef.current = null;
      }
      return;
    }

    const element = previewRef.current;
    const keyframes = buildPreviewCSSKeyframes(preset);

    animationRef.current = element.animate(keyframes, {
      duration: duration * 1000,
      iterations: Infinity,
      easing: "ease-in-out",
    });

    return () => {
      animationRef.current?.cancel();
    };
  }, [duration, isHovered, preset]);

  return (
    <ClickableCard
      label={`Apply ${name}`}
      onClick={onApply}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      className={`relative w-full rounded-lg border transition-all overflow-hidden ${
        isApplied
          ? "border-primary bg-primary/10"
          : "border-border bg-bg-2 hover:border-primary/50"
      }`}
    >
      <div className="relative h-20 bg-gradient-to-br from-background-secondary to-background-tertiary flex items-center justify-center overflow-hidden">
        <div
          ref={previewRef}
          className="w-10 h-10 rounded bg-primary/80 flex items-center justify-center"
        >
          <Play size={16} className="text-white" />
        </div>
        {isApplied && (
          <div className="absolute top-2 right-2">
            <Check size={14} className="text-primary" />
          </div>
        )}
        {isHovered && !isApplied && (
          <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
            <Text type="supporting" className="text-[10px] text-white font-medium px-2 py-1 bg-primary rounded">
              Apply
            </Text>
          </div>
        )}
      </div>
      <div className="p-2 text-left">
        <Text type="supporting" color="primary" className="block truncate text-[10px] font-medium">
          {name}
        </Text>
        <Text type="supporting" color="secondary" className="text-[8px]">
          {duration}s
        </Text>
      </div>
    </ClickableCard>
  );
};

interface ClipLike {
  id: string;
  duration: number;
  transform: Transform;
  keyframes?: Keyframe[];
}

interface MotionPresetsPanelProps {
  clipId?: string;
}

export const MotionPresetsPanel: React.FC<MotionPresetsPanelProps> = ({
  clipId,
}) => {
  const t = usePiEditorCopy();
  const selectedClipIds = useUIStore((state) => state.getSelectedClipIds());
  const project = useProjectStore((state) => state.project);
  const updateClipKeyframes = useProjectStore(
    (state) => state.updateClipKeyframes,
  );
  const updateTextClipKeyframes = useProjectStore(
    (state) => state.updateTextClipKeyframes,
  );
  const getTextClip = useProjectStore((state) => state.getTextClip);
  const getShapeClip = useProjectStore((state) => state.getShapeClip);
  const getSVGClip = useProjectStore((state) => state.getSVGClip);
  const getStickerClip = useProjectStore((state) => state.getStickerClip);
  const updateOverlayClipTiming = useProjectStore((state) => state.updateOverlayClipTiming);

  const [selectedCategory, setSelectedCategory] =
    useState<PresetCategory>("entrance");
  const [customDurations, setCustomDurations] = useState<
    Partial<Record<PresetCategory, number>>
  >({});
  const [lastAppliedPresetId, setLastAppliedPresetId] = useState<string | null>(
    null,
  );
  const durationApplyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );

  const targetClipId = clipId || selectedClipIds[0];
  const presetLibrary = useMemo(() => getPresetLibrary(), []);
  const presets = useMemo(
    () => presetLibrary[selectedCategory] ?? [],
    [presetLibrary, selectedCategory],
  );

  useEffect(
    () => () => {
      if (durationApplyTimerRef.current) {
        clearTimeout(durationApplyTimerRef.current);
      }
    },
    [],
  );

  const clip = useMemo((): { type: string; data: ClipLike } | null => {
    if (!targetClipId) return null;

    const regularClip = project.timeline.tracks
      .flatMap((t) => t.clips)
      .find((c) => c.id === targetClipId);
    if (regularClip) return { type: "regular", data: regularClip as ClipLike };

    const textClip =
      project.textClips?.find((candidate) => candidate.id === targetClipId) ??
      getTextClip(targetClipId);
    if (textClip) return { type: "text", data: textClip as ClipLike };

    const shapeClip =
      project.shapeClips?.find((candidate) => candidate.id === targetClipId) ??
      getShapeClip(targetClipId);
    if (shapeClip) return { type: "shape", data: shapeClip as ClipLike };

    const svgClip =
      project.svgClips?.find((candidate) => candidate.id === targetClipId) ??
      getSVGClip(targetClipId);
    if (svgClip) return { type: "svg", data: svgClip as ClipLike };

    const stickerClip =
      project.stickerClips?.find(
        (candidate) => candidate.id === targetClipId,
      ) ?? getStickerClip(targetClipId);
    if (stickerClip) return { type: "sticker", data: stickerClip as ClipLike };

    return null;
  }, [
    targetClipId,
    project.timeline.tracks,
    project.textClips,
    project.shapeClips,
    project.svgClips,
    project.stickerClips,
    getTextClip,
    getShapeClip,
    getSVGClip,
    getStickerClip,
  ]);

  const detectAppliedPresets = useCallback(() => {
    if (!clip) return { entrance: null, exit: null, emphasis: null };

    const keyframes = clip.data.keyframes || [];
    const hasIn = keyframes.some((kf) => kf.id.startsWith("motion-in-"));
    const hasOut = keyframes.some((kf) => kf.id.startsWith("motion-out-"));
    const hasEmphasis = keyframes.some((kf) =>
      kf.id.startsWith("motion-emphasis-"),
    );

    return {
      entrance: hasIn ? "applied" : null,
      exit: hasOut ? "applied" : null,
      emphasis: hasEmphasis ? "applied" : null,
    };
  }, [clip]);

  const appliedState = detectAppliedPresets();

  const handleApplyPreset = useCallback(
    (preset: MotionPreset, durationOverride?: number) => {
      if (!clip || !targetClipId) return;

      const keyframes = motionPresetKeyframes(
        clip.data,
        preset.category,
        preset,
        durationOverride ?? customDurations[preset.category],
        project.settings,
      );
      if (clip.type === "regular") updateClipKeyframes(targetClipId, keyframes);
      else if (clip.type === "text") updateTextClipKeyframes(targetClipId, keyframes);
      else updateOverlayClipTiming(targetClipId, { keyframes });

      toast.success(t("Motion Preset Applied"), t("{#0} added to clip").replace("{#0}", () => motionPresetName(preset, t)));
    },
    [
      clip,
      targetClipId,
      customDurations,
      updateClipKeyframes,
      updateTextClipKeyframes,
      updateOverlayClipTiming,
      project.settings,
      t,
    ],
  );

  const handlePresetClick = useCallback(
    (preset: MotionPreset) => {
      setLastAppliedPresetId(preset.id);
      handleApplyPreset(preset);
    },
    [handleApplyPreset],
  );

  const handleDurationChange = useCallback(
    (duration: number) => {
      setCustomDurations((current) => ({
        ...current,
        [selectedCategory]: duration,
      }));

      const appliedPreset = presets.find(
        (preset) => preset.id === lastAppliedPresetId,
      );
      if (!appliedPreset) return;

      if (durationApplyTimerRef.current) {
        clearTimeout(durationApplyTimerRef.current);
      }
      durationApplyTimerRef.current = setTimeout(() => {
        durationApplyTimerRef.current = null;
        handleApplyPreset(appliedPreset, duration);
      }, 160);
    },
    [handleApplyPreset, lastAppliedPresetId, presets, selectedCategory],
  );

  const handleRemovePresets = useCallback(
    (category: PresetCategory) => {
      if (!clip || !targetClipId) return;

      if (durationApplyTimerRef.current) {
        clearTimeout(durationApplyTimerRef.current);
        durationApplyTimerRef.current = null;
      }
      setLastAppliedPresetId((current) =>
        current &&
        (presetLibrary[category] ?? []).some((preset) => preset.id === current)
          ? null
          : current,
      );

      const keyframes = motionPresetKeyframes(clip.data, category);
      if (clip.type === "regular") updateClipKeyframes(targetClipId, keyframes);
      else if (clip.type === "text") updateTextClipKeyframes(targetClipId, keyframes);
      else updateOverlayClipTiming(targetClipId, { keyframes });

      toast.info("Preset Removed");
    },
    [
      clip,
      targetClipId,
      updateClipKeyframes,
      updateTextClipKeyframes,
      updateOverlayClipTiming,
      presetLibrary,
    ],
  );

  if (!targetClipId) {
    return (
      <div className="p-4 text-center">
        <Zap size={24} className="mx-auto mb-2 text-fg-3" />
        <Text type="supporting" color="secondary" className="text-[10px]">
          Select a clip to apply motion presets
        </Text>
      </div>
    );
  }

  if (!clip) {
    return (
      <div className="p-4 text-center">
        <Zap size={24} className="mx-auto mb-2 text-fg-3" />
        <Text type="supporting" color="secondary" className="text-[10px]">
          Clip not found
        </Text>
      </div>
    );
  }

  const maxPresetDuration = Math.max(0.05, clip.data.duration);
  const defaultCategoryDuration = Math.min(
    maxPresetDuration,
    presets[0]?.duration ?? 0.5,
  );
  const selectedDuration = Math.min(
    maxPresetDuration,
    customDurations[selectedCategory] ?? defaultCategoryDuration,
  );

  return (
    <div className="space-y-4">
      {(appliedState.entrance ||
        appliedState.exit ||
        appliedState.emphasis) && (
        <Card variant="muted" padding={2} className="space-y-1 border border-border">
          <Text type="supporting" color="secondary" className="text-[10px] font-medium">
            Applied Animations
          </Text>
          <div className="flex flex-wrap gap-1 mt-1">
            {appliedState.entrance && (
              <Button
                label="Entry x"
                icon={<ArrowRight size={10} />}
                variant="ghost"
                size="sm"
                onClick={() => handleRemovePresets("entrance")}
                className="flex items-center gap-1 px-2 py-1 bg-green-500/20 text-green-400 rounded text-[9px] hover:bg-green-500/30"
              />
            )}
            {appliedState.exit && (
              <Button
                label="Exit x"
                icon={<ArrowLeft size={10} />}
                variant="ghost"
                size="sm"
                onClick={() => handleRemovePresets("exit")}
                className="flex items-center gap-1 px-2 py-1 bg-red-500/20 text-red-400 rounded text-[9px] hover:bg-red-500/30"
              />
            )}
            {appliedState.emphasis && (
              <Button
                label="Emphasis x"
                icon={<Zap size={10} />}
                variant="ghost"
                size="sm"
                onClick={() => handleRemovePresets("emphasis")}
                className="flex items-center gap-1 px-2 py-1 bg-yellow-500/20 text-yellow-400 rounded text-[9px] hover:bg-yellow-500/30"
              />
            )}
          </div>
        </Card>
      )}

      <div className="flex gap-1">
        {CATEGORY_CONFIG.map((category) => {
          const Icon = category.icon;
          const isApplied =
            (category.id === "entrance" && appliedState.entrance) ||
            (category.id === "exit" && appliedState.exit) ||
            (category.id === "emphasis" && appliedState.emphasis) ||
            (category.id === "transition" && appliedState.emphasis);

          return (
            <Button
              key={category.id}
              label={inspectorLabel(category.name)}
              icon={<Icon size={12} />}
              variant={selectedCategory === category.id ? "primary" : "secondary"}
              size="sm"
              onClick={() => setSelectedCategory(category.id)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[10px] whitespace-nowrap transition-colors relative ${
                selectedCategory === category.id
                  ? "bg-primary text-white font-medium"
                  : "bg-bg-2 text-fg-2 hover:text-fg"
              }`}
            >
              {isApplied && (
                <div className="absolute -top-1 -right-1 w-2 h-2 bg-green-500 rounded-full" />
              )}
            </Button>
          );
        })}
      </div>

      <Card variant="muted" padding={2} className="space-y-2 border border-border">
        <ToolcraftSliderControl
          ariaLabel="Motion preset duration"
          label="Duration"
          value={selectedDuration}
          min={0.05}
          max={maxPresetDuration}
          step={0.05}
          unit="s"
          defaultValue={defaultCategoryDuration}
          onChange={handleDurationChange}
        />
        <Text type="supporting" color="secondary" className="text-[9px]">
          {zh()
            ? `设置${inspectorLabel(selectedCategory)}预设的时长。松开滑块后会更新最近应用的预设。`
            : `Sets how long ${selectedCategory} presets run. The last applied preset updates after you stop dragging.`}
        </Text>
      </Card>

      <div className="grid grid-cols-3 gap-2 max-h-72 overflow-y-auto">
        {presets.map((preset) => {
          const categoryKey =
            preset.category === "entrance"
              ? "entrance"
              : preset.category === "exit"
                ? "exit"
                : "emphasis";

          return (
            <PresetCard
              key={preset.id}
              preset={preset}
              duration={
                customDurations[preset.category] ?? preset.duration
              }
              isApplied={!!appliedState[categoryKey]}
              onApply={() => handlePresetClick(preset)}
            />
          );
        })}
      </div>

      <Text type="supporting" color="secondary" className="text-center text-[9px]">
        {zh() ? `${inspectorLabel(selectedCategory)}预设共 ${presets.length} 款` : `${presets.length} presets in ${selectedCategory}`}
      </Text>
    </div>
  );
};
