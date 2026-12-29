import {
  compressionPlanToExportSettings, computeCompressionPlan, DEFAULT_VIDEO_SETTINGS, exportSettingsRequireNativeEncoder,
  resolveWebCodecsExportLimits, type Project, type VideoExportSettings,
} from "@openreel/core";
import { assertPiVisualExportAvailable } from "../pi/pi-legacy-visuals";
import { usesChinesePiEditorCopy as zh } from "../pi/editor-copy-runtime";
import { deriveSourceExportMatch } from "../services/export-source-match";
import { exportPresetsManager } from "../services/export-presets";
import { exportSummary, quickExportPlans, type QuickVideoPreset } from "../services/quick-export";

export type ExportPreset = QuickVideoPreset | "wav" | "custom";
type Params = Record<string, unknown>;

function keys(value: unknown, permitted: string[]): asserts value is Params {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !permitted.includes(key))) {
    throw new Error("Unsupported export parameters. Use export plan for available settings.");
  }
}
function oneOf<T extends string | number>(value: unknown, fallback: T, ...options: T[]): T {
  if (value === undefined || value === fallback) return fallback;
  if (!options.includes(value as T)) throw new Error("Unsupported export option.");
  return value as T;
}
function range(value: unknown, fallback: number, min: number, max: number, integer = true): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max ||
      (integer && !Number.isInteger(value))) throw new Error("Invalid numeric export setting.");
  return value;
}

const customKeys = ["format", "codec", "width", "height", "frameRate", "bitrate", "bitrateMode", "encodeMode",
  "quality", "keyframeInterval", "audioSettings", "upscaling"];
export function exportOptions() {
  return {
    presets: ["mp4", "4k", "1080p-high", "1080p-60", "wav", "custom"],
    customParams: customKeys,
    videoPresetIds: exportPresetsManager.getAllPresets()
      .filter(entry => "codec" in entry.settings && !exportPresetsManager.isCustomPreset(entry.id)).map(entry => entry.id),
    alternatives: ["{presetId}", "{matchSource:true}", "{compression:light|balanced|strong}", "{targetBytes}"],
    containers: ["mp4", "mov", "webm"],
    codecs: ["h264", "h265", "vp9", "av1", "prores"],
    audioSettings: { format: ["aac", "mp3", "wav"], sampleRate: [44100, 48000, 96000], bitrate: [128, 192, 256, 320] },
    upscaling: { enabled: "boolean", quality: ["fast", "balanced", "quality"], sharpening: "0..1" },
    limits: "The browser selects available video and audio codecs. ProRes falls back to MP4 H.264. No alpha channel. Max 3840×2160, HD for VP9/AV1/H.265 or over 120 s. Over 120 s also max 30 fps. Bitrates in kbps.",
  };
}

// Construct settings from an allowlist. Neither unknown nested properties nor
// model-supplied output destinations can flow through to the browser encoder.
function customVideo(project: Project, params: Params): VideoExportSettings {
  const { width, height, frameRate } = project.settings;
  if (params.presetId !== undefined) {
    keys(params, ["presetId"]);
    const entry = typeof params.presetId === "string" && exportPresetsManager.getPreset(params.presetId);
    if (!entry || !("codec" in entry.settings) || exportPresetsManager.isCustomPreset(entry.id)) {
      throw new Error("Choose a listed video preset ID.");
    }
    return { ...entry.settings, encodeMode: "balanced" };
  }
  if (params.compression !== undefined || params.targetBytes !== undefined) {
    keys(params, params.compression !== undefined ? ["compression"] : ["targetBytes"]);
    const plan = computeCompressionPlan({ width, height, frameRate, durationSec: project.timeline.duration, hasAudio: true },
      params.targetBytes !== undefined
        ? { mode: "size", targetBytes: range(params.targetBytes, 0, 1, 10_000_000_000) }
        : { mode: "quality", quality: oneOf(params.compression, "balanced", "light", "strong") });
    if (plan.videoBitrateKbps > 150000) throw new Error("Choose a smaller compression target.");
    return compressionPlanToExportSettings(plan);
  }
  if (params.matchSource !== undefined) {
    keys(params, ["matchSource"]);
    const match = deriveSourceExportMatch(project);
    if (params.matchSource !== true || !match) throw new Error("No video source to match.");
    params = { width: match.width, height: match.height, frameRate: match.frameRate, bitrate: match.bitrate };
  }
  keys(params, customKeys);
  const audio = params.audioSettings === undefined ? {} : params.audioSettings;
  keys(audio, ["format", "sampleRate", "bitrate", "channels", "bitDepth"]);
  const up = params.upscaling === undefined ? {} : params.upscaling;
  keys(up, ["enabled", "quality", "sharpening"]);
  if (up.enabled !== undefined && typeof up.enabled !== "boolean") throw new Error("Use a boolean for upscaling.");
  const format = oneOf(params.format, "mp4", "mov", "webm");
  const codec = oneOf(params.codec, format === "webm" ? "vp9" : "h264", "h264", "h265", "vp9", "av1", "prores");
  if (format === "webm" && !["vp9", "av1"].includes(codec)) throw new Error("Choose VP9 or AV1 for WebM.");
  return {
    ...DEFAULT_VIDEO_SETTINGS, format, codec,
    width: range(params.width, width, 2, 16384), height: range(params.height, height, 2, 16384),
    frameRate: range(params.frameRate, frameRate, 1, 240, false),
    bitrate: range(params.bitrate, 15000, 1000, 150000),
    quality: range(params.quality, 90, 50, 100),
    keyframeInterval: range(params.keyframeInterval, 60, 1, 3600),
    bitrateMode: oneOf(params.bitrateMode, "vbr", "cbr"),
    encodeMode: oneOf(params.encodeMode, "balanced", "fast", "smallest"),
    audioSettings: {
      format: oneOf(audio.format, "aac", "mp3", "wav"), sampleRate: oneOf(audio.sampleRate, 48000, 44100, 96000),
      bitrate: oneOf(audio.bitrate, 256, 128, 192, 320), bitDepth: oneOf(audio.bitDepth, 16, 24, 32),
      channels: oneOf(audio.channels, 2, 1),
    },
    upscaling: { enabled: up.enabled === true, quality: oneOf(up.quality, "balanced", "fast", "quality"),
      sharpening: range(up.sharpening, 0.3, 0, 1, false) },
  };
}

export function planAgentExport(project: Project, preset: ExportPreset = "mp4", params?: Params) {
  if (preset !== "custom" && params !== undefined) throw new Error("Use preset custom with export parameters.");
  const duration = project.timeline.duration;
  if (preset === "wav") return {
    preset, duration, wasAdjusted: false, limitReason: undefined,
    settings: { format: "wav" as const, sampleRate: 48000, channels: 2, bitDepth: 24 },
  };
  assertPiVisualExportAvailable(project);
  const quick = quickExportPlans(project.settings, duration);
  if (preset !== "custom" && !Object.hasOwn(quick, preset)) throw new Error("Unknown export preset.");
  const requested = preset === "custom" ? customVideo(project, params ?? {}) : quick[preset].settings;
  const fallback = requested.codec === "prores";
  const result = preset !== "custom" ? quick[preset] : resolveWebCodecsExportLimits(
    fallback ? { ...requested, format: "mp4", codec: "h264", bitrate: 25000, quality: 95 } : requested, duration,
  );
  const { settings } = result;
  if (settings.width <= project.settings.width && settings.height <= project.settings.height) {
    settings.upscaling = undefined;
  }
  const native = exportSettingsRequireNativeEncoder(requested);
  return { preset, duration, settings, wasAdjusted: native || result.wasAdjusted,
    limitReason: fallback ? "prores_fallback" : native ? "no_alpha" : result.limitReason };
}

export type AgentExportPlan = ReturnType<typeof planAgentExport>;

export function confirmExportAdjustment(plan: AgentExportPlan, signal: AbortSignal): Promise<boolean> {
  const { settings } = plan;
  if (settings.format === "wav" || !plan.wasAdjusted) return Promise.resolve(true);
  signal.throwIfAborted();
  return new Promise(resolve => {
    const dialog = document.createElement("dialog");
    dialog.className = "dsh-review";
    const title = document.createElement("h2");
    title.textContent = zh() ? "按浏览器支持的设置导出？" : "Export with browser adjustments?";
    dialog.setAttribute("aria-label", title.textContent);
    const text = document.createElement("p");
    text.textContent = settings.format.toUpperCase() + " · " + settings.codec.toUpperCase() + " · " + exportSummary(settings);
    if (plan.limitReason === "prores_fallback" || plan.limitReason === "no_alpha") {
      text.textContent += zh() ? "。网页导出不支持 ProRes 或透明通道。" : ". Web export does not support ProRes or transparency.";
    }
    const footer = document.createElement("footer");
    const accept = document.createElement("button");
    accept.className = "dsh-save";
    accept.textContent = zh() ? "确认导出" : "Export";
    const cancel = document.createElement("button");
    cancel.textContent = zh() ? "取消" : "Cancel";
    const close = (accepted: boolean) => {
      signal.removeEventListener("abort", abort);
      dialog.close();
      dialog.remove();
      resolve(accepted);
    };
    const abort = () => close(false);
    cancel.onclick = abort;
    dialog.oncancel = abort;
    accept.onclick = event => { if (event.isTrusted && dialog.open) close(true); };
    footer.append(cancel, accept);
    dialog.append(title, text, footer);
    document.body.append(dialog);
    signal.addEventListener("abort", abort, { once: true });
    dialog.showModal();
    cancel.focus();
  });
}
