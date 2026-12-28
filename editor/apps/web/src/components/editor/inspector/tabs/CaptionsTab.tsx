import { useRef, type ChangeEventHandler } from "react";
import { Upload } from "@/icons/lucide-compat";
import { ToolcraftButton as Button } from "@openreel/ui";
import { CaptionEditorPanel } from "../CaptionEditorPanel";
import { InspectorSection } from "../shell/InspectorSection";

interface CaptionsTabProps {
  onImport: ChangeEventHandler<HTMLInputElement>;
  captionWordsPerLine: number;
  onCaptionWordsPerLineChange: (value: number) => void;
}

export function CaptionsTab({ onImport, captionWordsPerLine, onCaptionWordsPerLineChange }: CaptionsTabProps) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <InspectorSection title="Captions" sectionId="auto-captions">
        <input
          ref={input}
          hidden
          type="file"
          accept=".srt,.vtt,text/srt,text/vtt,text/plain"
          onChange={onImport}
        />
        <Button
          label="Import SRT / VTT as Text"
          onClick={() => input.current?.click()}
          variant="secondary"
          size="sm"
          icon={<Upload size={13} aria-hidden />}
          className="w-full justify-center"
        />
      </InspectorSection>
      <InspectorSection title="Editable Captions" sectionId="editable-captions">
        <CaptionEditorPanel
          maxWordsPerLine={captionWordsPerLine}
          onMaxWordsPerLineChange={onCaptionWordsPerLineChange}
        />
      </InspectorSection>
    </>
  );
}
