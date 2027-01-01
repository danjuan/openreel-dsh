import "../../../test/install-local-storage-mock";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  getMotionShaderEffectDefs, getMotionShaderFillDefs, getMotionShaderTextDefs,
  PARTICLE_PRESETS, SPEED_CURVE_PRESETS,
} from "@openreel/core";
import { getTransitionBridge } from "../../../bridges/transition-bridge";
import { setPiEditorLocale } from "../../../pi/editor-copy-runtime";
import { appliedNoiseMessage, inspectorLabel, inspectorMessage, noiseProgressMessage, videoEffectLabel } from "../../../pi/inspector-copy";
import { ShaderPreviewBrowser } from "../../shaders/ShaderPreviewBrowser";
import { ParticleEffectsSection } from "./ParticleEffectsSection";
import { groupShaderDefsByCollection } from "./ShaderControls";
import { MotionTrackingSection } from "./MotionTrackingSection";
import { getMotionTrackingBridge } from "../../../bridges/motion-tracking-bridge";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setPiEditorLocale("zh-CN");
});

it("covers every built-in transition, particle, speed curve and material, including shader parameters", () => {
  const transitions = getTransitionBridge().getAvailableTransitionTypes();
  const shaders = [...getMotionShaderTextDefs(), ...getMotionShaderFillDefs(), ...getMotionShaderEffectDefs()];
  const labels = [
    ...transitions.flatMap(item => [item.name, item.description]),
    ...PARTICLE_PRESETS.flatMap(item => [item.name, item.type]),
    ...SPEED_CURVE_PRESETS.map(item => item.name),
    ...shaders.flatMap(item => [item.name, item.collection ?? "Built-in", item.category, ...item.params.map(param => param.label)]),
  ];
  expect(transitions).toHaveLength(24);
  expect(PARTICLE_PRESETS).toHaveLength(12);
  expect(SPEED_CURVE_PRESETS).toHaveLength(6);
  expect(shaders.length).toBeGreaterThan(30);
  expect([...new Set(labels.filter(value => !/\p{Script=Han}/u.test(inspectorLabel(value))))]).toEqual([]);
  expect(videoEffectLabel("chromatic-aberration")).toBe("色差");
  setPiEditorLocale("en");
  expect(labels.map(inspectorLabel)).toEqual(labels);
  expect(videoEffectLabel("chromatic-aberration")).toBe("Chromatic Aberration");
});

it("keeps a selected particle preset across a host language change and adds the original configuration", () => {
  const add = vi.fn();
  render(<ParticleEffectsSection clipId="particle" clipDuration={5} clipStartTime={2} effects={[]}
    onAddEffect={add} onUpdateEffect={vi.fn()} onRemoveEffect={vi.fn()} onToggleEffect={vi.fn()} onUpdateTiming={vi.fn()} />);
  for (const preset of PARTICLE_PRESETS) {
    const label = inspectorLabel(preset.name);
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.getByRole("option", { name: inspectorLabel(preset.type) + " / " + label })).toHaveValue(preset.id);
  }
  fireEvent.click(screen.getByText("庆祝彩纸"));
  act(() => setPiEditorLocale("en"));
  expect(screen.getByRole("button", { name: "Preview Celebration Confetti" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(add).toHaveBeenCalledWith(expect.objectContaining({
    type: "confetti", clipId: "particle", startTime: 2, duration: 5,
    config: expect.objectContaining({ particleCount: 200 }),
  }));
});

it("searches built-in materials by translated name, leaves custom names intact and sends the shader ID", () => {
  const builtin = getMotionShaderFillDefs().find(entry => entry.id === "paper-dot-grid")!;
  const custom = { ...builtin, id: "user-grid", name: "Liquid Metal", origin: "generated" as const };
  const defs = [builtin, custom];
  const select = vi.fn();
  render(<ShaderPreviewBrowser defs={defs} onSelect={select} />);
  expect(screen.getByText("Liquid Metal")).toBeInTheDocument();
  expect(groupShaderDefsByCollection(defs)[0]?.options).toEqual([
    { value: "paper-dot-grid", label: "点阵网格" },
    { value: "user-grid", label: "Liquid Metal (AI)" },
  ]);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "点阵" } });
  expect(screen.queryByText("Liquid Metal")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "预览并选择点阵网格" }));
  expect(select).toHaveBeenCalledWith("paper-dot-grid");
  act(() => setPiEditorLocale("en"));
  expect(screen.queryByText("点阵网格")).toBeNull();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "dot" } });
  expect(screen.getByText("Dot Grid")).toBeInTheDocument();
});

it("keeps algorithm IDs separate from the Chinese advanced tracking labels", () => {
  const bridge = getMotionTrackingBridge();
  const start = vi.spyOn(bridge, "startTracking").mockImplementation(async (clipId, region, options = {}) => ({
    id: "tracking", clipId, region, options, startTime: 0, status: "pending", progress: 0,
  }));
  render(<MotionTrackingSection clipId="sample" />);
  fireEvent.click(screen.getByRole("button", { name: "Advanced Options" }));
  fireEvent.click(screen.getByRole("button", { name: /光流法.*平滑运动/ }));
  fireEvent.click(screen.getByRole("button", { name: "Start Tracking" }));
  expect(start).toHaveBeenCalledWith("sample", expect.anything(), expect.objectContaining({ algorithm: "optical-flow" }));
});

it("keeps numeric constraints in warnings and does not leak unknown decoder errors into a Chinese panel", () => {
  expect(inspectorMessage("Transition duration exceeds clip length. Maximum duration is 2.50s", "失败"))
    .toBe("转场时长超过片段长度，转场最长可设为 2.50 秒。");
  expect(inspectorMessage("Invalid LUT data: expected 24 values, got 6", "失败")).toContain("24 个数值，实际有 6 个");
  expect(inspectorMessage("Unsupported file format. Please use .cube or .3dl files.", "失败")).toContain("不支持该格式");
  expect(inspectorMessage("No overlapping trigger clips were found for this clip.", "失败")).toContain("重叠");
  expect(inspectorMessage("Decoder crashed", "解码失败")).toBe("解码失败");
  expect(noiseProgressMessage("Sampling clip audio (1/4)")).toBe("正在采样片段音频（1/4）");
  expect(appliedNoiseMessage("白噪声", true)).toBe("已学习噪声特征，并将「白噪声」应用到此片段。");
  setPiEditorLocale("en");
  expect(inspectorMessage("Decoder crashed", "解码失败")).toBe("Decoder crashed");
  expect(noiseProgressMessage("Sampling clip audio (1/4)")).toBe("Sampling clip audio (1/4)");
});
