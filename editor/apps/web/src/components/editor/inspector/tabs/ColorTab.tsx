import { ToolcraftButton as Button } from "@openreel/ui";
import { ColorGradingSection } from "../";
import { InspectorSection } from "../shell/InspectorSection";

interface ColorTabProps {
  clipId: string;
  onAutoColor: () => void;
  applying: boolean;
}

export function ColorTab({ clipId, onAutoColor, applying }: ColorTabProps) {
  return (
    <InspectorSection title="Color Grading" sectionId="color-grading">
      <Button
        label={applying ? "Applying..." : "Auto-Color"}
        onClick={onAutoColor}
        isDisabled={applying}
        variant="secondary"
        size="sm"
        className="w-full mb-3"
      />
      <ColorGradingSection clipId={clipId} />
    </InspectorSection>
  );
}
