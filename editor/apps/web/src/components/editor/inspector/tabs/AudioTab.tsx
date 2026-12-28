import React from "react";
import { ToolcraftButton as Button } from "@openreel/ui";
import { useProjectStore } from "../../../../stores/project-store";
import {
  NoiseReductionSection,
  AudioEffectsSection,
  AudioDuckingSection,
} from "../";
import { InspectorSection } from "../shell/InspectorSection";
import { PropertySlider } from "../shell/PropertySlider";

export interface AudioTabProps {
  clipId: string;
  onEnhanceAudio: () => void;
  enhancing: boolean;
  enhanced: boolean;
  applying: boolean;
  showAudioEffects: boolean;
  noiseReductionSectionTitle: string;
  selectedNoiseReductionEffect: unknown;
}

export const AudioTab: React.FC<AudioTabProps> = ({
  clipId,
  onEnhanceAudio,
  enhancing,
  enhanced,
  applying,
  showAudioEffects,
  noiseReductionSectionTitle,
  selectedNoiseReductionEffect,
}) => {
  const clip = useProjectStore((state) =>
    state.project.timeline.tracks
      .flatMap((track) => track.clips)
      .find((candidate) => candidate.id === clipId),
  );

  const updateAudio = React.useCallback(
    (type: "audio/setVolume" | "audio/setFade", params: Record<string, unknown>) => {
      void useProjectStore.getState().executeAction({
        type,
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        params: { clipId, ...params },
      });
    },
    [clipId],
  );

  return (
    <>
      {showAudioEffects && clip && (
        <InspectorSection title="Clip Audio" sectionId="clip-audio" defaultOpen>
          <div className="space-y-4">
            <PropertySlider
              label="Volume"
              value={clip.volume * 100}
              onChange={(value) => updateAudio("audio/setVolume", { volume: value / 100 })}
              min={0}
              max={400}
              step={1}
              formatValue={(value) => `${Math.round(value)}%`}
            />
            <PropertySlider
              label="Fade in"
              value={clip.fade?.fadeIn ?? 0}
              onChange={(fadeIn) => updateAudio("audio/setFade", { fadeIn })}
              min={0}
              max={Math.max(0, clip.duration / 2)}
              step={0.1}
              formatValue={(value) => `${value.toFixed(1)}s`}
            />
            <PropertySlider
              label="Fade out"
              value={clip.fade?.fadeOut ?? 0}
              onChange={(fadeOut) => updateAudio("audio/setFade", { fadeOut })}
              min={0}
              max={Math.max(0, clip.duration / 2)}
              step={0.1}
              formatValue={(value) => `${value.toFixed(1)}s`}
            />
          </div>
        </InspectorSection>
      )}
      {showAudioEffects && (
        <InspectorSection
          title={noiseReductionSectionTitle}
          sectionId="background-noise-removal"
          defaultOpen={Boolean(selectedNoiseReductionEffect)}
        >
          <Button
            label={enhancing ? "Cleaning up..." : enhanced ? "Noise Reduced" : "Quick Dialogue Cleanup"}
            onClick={onEnhanceAudio}
            isDisabled={enhancing || applying}
            variant="secondary"
            size="sm"
            className="w-full mb-3"
          />
          <NoiseReductionSection clipId={clipId} />
        </InspectorSection>
      )}
      {showAudioEffects && (
        <>
          <InspectorSection
            title="Audio Effects"
            sectionId="audio-effects"
            defaultOpen={false}
          >
            <AudioEffectsSection clipId={clipId} />
          </InspectorSection>
        </>
      )}
      {showAudioEffects && (
        <InspectorSection
          title="Audio Ducking"
          sectionId="audio-ducking"
          defaultOpen={false}
        >
          <AudioDuckingSection clipId={clipId} />
        </InspectorSection>
      )}
    </>
  );
};
