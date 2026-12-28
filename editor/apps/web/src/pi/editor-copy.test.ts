import { afterEach, describe, expect, it, vi } from "vitest";
import { piEditorLabel, setPiEditorLocale, subscribePiEditorLocale } from "./editor-copy-runtime";

afterEach(() => setPiEditorLocale("zh-CN"));

describe("DSH editor localization", () => {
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
