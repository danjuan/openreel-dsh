import {
  DEFAULT_VIDEO_SETTINGS,
  resolveWebCodecsExportLimits,
  type VideoExportSettings,
  type WebCodecsExportAdjustment,
} from "@openreel/core";
import { usesChinesePiEditorCopy as zh } from "../pi/editor-copy-runtime";

type VideoSize = Pick<VideoExportSettings, "width" | "height" | "frameRate">;

export function quickExportPlans({ width, height, frameRate }: VideoSize, duration: number) {
  // Keep the canvas aspect ratio, including 4:5, square and ultrawide projects.
  const fit = (long: number, short: number) => {
    const scale = Math.min(long / Math.max(width, height), short / Math.min(width, height));
    const even = (size: number) => Math.max(2, Math.round(size * scale / 2) * 2);
    return { width: even(width), height: even(height) };
  };
  const plan = (size: VideoSize, bitrate: number, quality: number) =>
    resolveWebCodecsExportLimits({
      ...DEFAULT_VIDEO_SETTINGS, ...size, format: "mp4", codec: "h264", bitrate, quality,
    }, duration);
  const hd = fit(1920, 1080);
  return {
    mp4: plan({ width, height, frameRate }, 12000, 85),
    "4k": plan({ ...fit(3840, 2160), frameRate: 30 }, 50000, 90),
    "1080p-high": plan({ ...hd, frameRate: 30 }, 20000, 95),
    "1080p-60": plan({ ...hd, frameRate: 60 }, 25000, 95),
  };
}

export type QuickVideoPreset = keyof ReturnType<typeof quickExportPlans>;

export function exportSummary({ width, height, frameRate }: VideoSize) {
  return `${width}×${height} · ${frameRate} fps`;
}

export function exportLimitNote(plan: WebCodecsExportAdjustment) {
  if (!plan.wasAdjusted) return "";
  if (plan.limitReason === "duration") {
    return zh() ? "超过 120 秒，浏览器限制输出" : "Browser limit for videos over 120 s";
  }
  if (plan.limitReason === "codec") {
    return zh() ? "浏览器限制此编码的分辨率" : "Browser resolution limit for this codec";
  }
  return zh() ? "已适配浏览器支持的尺寸" : "Adjusted to supported frame dimensions";
}
