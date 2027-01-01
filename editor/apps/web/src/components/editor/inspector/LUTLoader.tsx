import { inspectorMessage } from "../../../pi/inspector-copy";
import { parseCubeLUT, parse3dlLUT } from "./lut-file";
import React, { useCallback, useRef, useState } from "react";
import { ToolcraftButton as Button } from "@openreel/ui";
import { ToolcraftCard as Card } from "@openreel/ui";
import { ToolcraftFileDropControl as FileInput } from "@openreel/ui";
import { ToolcraftIconButton as IconButton } from "@openreel/ui";
import { ToolcraftText as Text } from "@openreel/ui";
import { PropertySlider } from "./shell/PropertySlider";
import { Upload, X, AlertCircle } from "@/icons/lucide-compat";
import type { LUTData } from "@openreel/core";

interface LUTLoaderProps {
  lutData: LUTData | null;
  onChange: (lutData: LUTData | null) => void;
  onError?: (error: string) => void;
}

const IntensitySlider: React.FC<{
  value: number;
  onChange: (value: number) => void;
}> = ({ value, onChange }) => {
  const percentage = Math.round(value * 100);

  return (
    <PropertySlider
      label="Intensity"
      min={0}
      max={100}
      step={1}
      value={percentage}
      onChange={(nextValue: number) => onChange(nextValue / 100)}
      formatValue={(nextValue) => `${Math.round(nextValue)}%`}
    />
  );
};

/**
 * LUTLoader Component
 *
 * - 6.1: Open file picker for .cube or .3dl LUT files
 * - 6.2: Parse 3D LUT data and apply to clip
 * - 6.3: Adjust LUT intensity with slider (0-100%)
 * - 6.4: Display error message for invalid files
 */
export const LUTLoader: React.FC<LUTLoaderProps> = ({
  lutData,
  onChange,
  onError,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  /**
   * Handle file selection
   *
   * Open file picker for .cube or .3dl files
   */
  const handleFileSelect = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;

      setIsLoading(true);
      setError(null);

      try {
        const content = await file.text();
        const extension = file.name.toLowerCase().split(".").pop();

        let parsedLUT: LUTData;

        if (extension === "cube") {
          parsedLUT = parseCubeLUT(content);
        } else if (extension === "3dl") {
          parsedLUT = parse3dlLUT(content);
        } else {
          throw new Error(
            "Unsupported file format. Please use .cube or .3dl files.",
          );
        }

        setFileName(file.name);
        onChange(parsedLUT);
      } catch (err) {
        const errorMessage =
          err instanceof Error ? err.message : "Failed to parse LUT file";
        setError(errorMessage);
        onError?.(inspectorMessage(errorMessage, "无法读取颜色查找表，请检查文件格式和内容。"));
      } finally {
        setIsLoading(false);
        // Reset input so same file can be selected again
        if (fileInputRef.current) {
          fileInputRef.current.value = "";
        }
      }
    },
    [onChange, onError],
  );

  /**
   * Handle intensity change
   *
   * Blend between original and LUT-graded image
   */
  const handleIntensityChange = useCallback(
    (intensity: number) => {
      if (lutData) {
        onChange({
          ...lutData,
          intensity,
        });
      }
    },
    [lutData, onChange],
  );

  /**
   * Remove loaded LUT
   */
  const handleRemoveLUT = useCallback(() => {
    onChange(null);
    setFileName(null);
    setError(null);
  }, [onChange]);

  /**
   * Trigger file picker
   */
  const handleLoadClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  return (
    <div className="space-y-3">
      {/* Hidden file input */}
      <FileInput
        ref={fileInputRef}
        label="Load LUT file"
        isLabelHidden
        value={null}
        accept=".cube,.3dl"
        onChange={(files) => {
          const file = Array.isArray(files) ? files[0] : files;
          if (!file) return;
          const dataTransfer = new DataTransfer();
          dataTransfer.items.add(file);
          handleFileSelect({
            target: { files: dataTransfer.files },
          } as React.ChangeEvent<HTMLInputElement>);
        }}
        mode="input"
        className="hidden"
      />

      {/* Load button or loaded LUT info */}
      {!lutData ? (
        <Button
          label={isLoading ? "Loading..." : "Load LUT (.cube, .3dl)"}
          icon={
            isLoading ? (
              <div className="w-3 h-3 border border-text-muted border-t-transparent rounded-full animate-spin" />
            ) : (
              <Upload size={12} />
            )
          }
          variant="secondary"
          size="sm"
          onClick={handleLoadClick}
          isDisabled={isLoading}
          className="w-full py-2 bg-bg-2 border border-border rounded-lg text-[10px] text-fg-2 hover:text-fg hover:border-text-secondary transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
        />
      ) : (
        <div className="space-y-2">
          {/* Loaded LUT info */}
          <Card variant="muted" padding={2} className="flex items-center justify-between">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <Text type="supporting" color="primary" className="block truncate text-[10px]">
                {fileName || "LUT Loaded"}
              </Text>
              <Text type="supporting" color="secondary" className="text-[9px]">
                {lutData.size}x{lutData.size}x{lutData.size} LUT
              </Text>
            </div>
            <IconButton
              label="Remove LUT"
              icon={<X size={14} />}
              variant="ghost"
              size="sm"
              onClick={handleRemoveLUT}
              className="p-1 text-fg-3 hover:text-fg transition-colors"
            />
          </Card>

          {/* Intensity slider */}
          <IntensitySlider
            value={lutData.intensity}
            onChange={handleIntensityChange}
          />

          {/* Load different LUT button */}
          <Button
            label="Load Different LUT"
            variant="ghost"
            size="sm"
            onClick={handleLoadClick}
            isDisabled={isLoading}
            className="w-full py-1.5 text-[10px] text-fg-3 hover:text-fg-2 transition-colors"
          />
        </div>
      )}

      {/* Error message */}
      {error && (
        <Card variant="muted" padding={2} className="flex items-start gap-2 border border-red-500/20 bg-red-500/10">
          <AlertCircle
            size={14}
            className="text-red-500 flex-shrink-0 mt-0.5"
          />
          <Text type="supporting" className="text-[10px] text-red-400">
            {inspectorMessage(error, "无法读取颜色查找表，请检查文件格式和内容。")}
          </Text>
        </Card>
      )}
    </div>
  );
};
