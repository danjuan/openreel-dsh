import {
  DEFAULT_VIDEO_SETTINGS,
  resolveWebCodecsExportLimits,
  type TimeEstimate,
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
  return `${width}×${height} · ${frameRate} ${zh() ? "帧/秒" : "fps"}`;
}

export function exportTimeLabel(estimate: Pick<TimeEstimate, "seconds" | "formatted">) {
  if (!zh()) return estimate.formatted;
  const total = Math.round(estimate.seconds);
  if (total < 1) return "不到 1 秒";
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const seconds = total % 60;
  return [hours && `${hours} 小时`, minutes && `${minutes} 分钟`, seconds && `${seconds} 秒`]
    .filter(Boolean).join(" ");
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
