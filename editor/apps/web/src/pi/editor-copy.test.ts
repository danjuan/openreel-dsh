import { afterEach, describe, expect, it, vi } from "vitest";
import { piEditorError } from "./editor-copy";
import { piEditorLabel, setPiEditorLocale, subscribePiEditorLocale } from "./editor-copy-runtime";

afterEach(() => setPiEditorLocale("zh-CN"));

describe("DSH editor localization", () => {
  it("keeps subtitle line numbers and useful errors without disclosing parser input", () => {
    const message = 'Line 2: Invalid timestamp format: "not-a-time"';
    expect(piEditorError(message, "导入失败")).toBe("第 2 行：时间码格式无效");
    expect(piEditorError("Line 7: unknown parser error", "导入失败")).toBe("第 7 行：请检查字幕格式和时间码。");
    expect(piEditorError("Unknown decoder exception", "无法解码视频")).toBe("无法解码视频");
    expect(piEditorError("样例.mp4 · 素材时长不足", "导入失败")).toBe("样例.mp4 · 素材时长不足");
    setPiEditorLocale("en");
    expect(piEditorError(message, "Import failed")).toBe(message);
  });

  it("uses the session language and notifies mounted controls only on changes", () => {
    const listener = vi.fn();
    const unsubscribe = subscribePiEditorLocale(listener);
    expect(piEditorLabel("Export")).toBe("导出");
    setPiEditorLocale("en-US");
    setPiEditorLocale("en");
    expect(piEditorLabel("Export")).toBe("Export");
    setPiEditorLocale("zh-Hans");
    expect(piEditorLabel("Export")).toBe("导出");
    unsubscribe();
    setPiEditorLocale("en");
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
