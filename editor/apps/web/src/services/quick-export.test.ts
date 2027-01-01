import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_VIDEO_SETTINGS, resolveWebCodecsExportLimits } from "@openreel/core";
import { setPiEditorLocale } from "../pi/editor-copy-runtime";
import { exportLimitNote, exportSummary, exportTimeLabel, quickExportPlans } from "./quick-export";

describe("quick export preflight", () => {
  afterEach(() => setPiEditorLocale("zh-CN"));
  it("formats short, rounded and long export estimates without leaking English units", () => {
    const label = (seconds: number) => exportTimeLabel({ seconds, formatted: "~8 seconds" });
    expect(label(0.1)).toBe("不到 1 秒");
    expect(label(8)).toBe("8 秒");
    expect(label(59.8)).toBe("1 分钟");
    expect(label(3661)).toBe("1 小时 1 分钟 1 秒");
    setPiEditorLocale("en");
    expect(label(8)).toBe("~8 seconds");
  });
  it.each([
    [3840, 2160, 1920, 1080],
    [2160, 3840, 1080, 1920],
  ])("keeps %i×%i until the project exceeds 120 s", (width, height, hdWidth, hdHeight) => {
    const source = { width, height, frameRate: 60 };
    const hd = { width: hdWidth, height: hdHeight };
    const short = quickExportPlans(source, 120);
    expect(short.mp4.settings).toMatchObject(source);
    expect(short["4k"].settings).toMatchObject({ width, height, frameRate: 30 });
    expect(short["1080p-60"].settings).toMatchObject({ ...hd, frameRate: 60 });
    expect(short["1080p-high"].settings).toMatchObject({ ...hd, frameRate: 30 });
    for (const plan of Object.values(short)) expect(exportLimitNote(plan)).toBe("");

    const long = quickExportPlans(source, 121);
    for (const plan of Object.values(long)) {
      expect(exportSummary(plan.settings)).toEqual(`${hdWidth}×${hdHeight} · 30 帧/秒`);
      expect(resolveWebCodecsExportLimits(plan.settings, 121).wasAdjusted).toBe(false);
    }
    expect(long.mp4).toMatchObject({ resolutionAdjusted: true, frameRateAdjusted: true });
    expect(long["4k"]).toMatchObject({ resolutionAdjusted: true, frameRateAdjusted: false });
    expect(long["1080p-60"]).toMatchObject({ resolutionAdjusted: false, frameRateAdjusted: true });
    expect(exportLimitNote(long["1080p-60"])).toContain("120 秒");
    setPiEditorLocale("en");
    expect(exportLimitNote(long["1080p-60"])).toContain("120 s");
    for (const plan of Object.values(long)) {
      expect(exportSummary(plan.settings)).toEqual(`${hdWidth}×${hdHeight} · 30 fps`);
    }
    expect(exportLimitNote(long["1080p-high"])).toBe("");
  });

  it.each([
    [720, 1280, 1080, 1920],
    [800, 1000, 1080, 1350],
    [800, 800, 1080, 1080],
    [2560, 1080, 1920, 810],
  ])("scales %i×%i within both edge limits without stretching", (width, height, outW, outH) => {
    const source = { width, height, frameRate: 24 };
    const plans = quickExportPlans(source, 60);
    expect(plans.mp4.settings).toMatchObject(source);
    expect(plans["1080p-high"].settings).toMatchObject({ width: outW, height: outH, bitrate: 20000 });
    expect(plans["1080p-60"].settings).toMatchObject({ width: outW, height: outH, bitrate: 25000 });
    expect(plans["4k"].settings).toMatchObject({ width: 2 * outW, height: 2 * outH, bitrate: 50000 });
  });

  it("distinguishes codec and pixel alignment adjustments from the duration limit", () => {
    const odd = quickExportPlans({ width: 721, height: 1281, frameRate: 24 }, 121);
    expect(odd.mp4.limitReason).toBe("dimensions");
    const codec = resolveWebCodecsExportLimits({
      ...DEFAULT_VIDEO_SETTINGS, width: 2160, height: 3840, codec: "vp9",
    }, 60);
    expect(codec.limitReason).toBe("codec");
  });
});
