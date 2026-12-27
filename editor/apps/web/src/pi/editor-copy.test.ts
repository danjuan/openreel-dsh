import { afterEach, describe, expect, it, vi } from "vitest";
import {
  followPiEditorAppearance, piEditorLabel, setPiEditorLocale, subscribePiEditorLocale,
} from "./editor-copy-runtime";
import { piPanelErrorFrom, withOpenReelPanelResults } from "./pi-panel-copy";

vi.mock("./environment", () => ({ isPiEmbedded: true }));

afterEach(() => setPiEditorLocale("zh-CN"));

describe("embedded OpenReel localization", () => {
  it("follows the last host appearance message without reloading or replaying a stale initial locale", async () => {
    let onAppearance: (input: unknown) => void = () => {};
    let initialResponse: (input: unknown) => void = () => {};
    const unsubscribe = vi.fn();
    const listener = vi.fn();
    const stopListener = subscribePiEditorLocale(listener);
    const stop = followPiEditorAppearance({
      invoke: () => new Promise(resolve => { initialResponse = resolve; }),
      on: (_name, handler) => { onAppearance = handler; return unsubscribe; },
    });
    expect(piEditorLabel("Export")).toBe("导出");
    onAppearance({ locale: "en" });
    initialResponse({ locale: "zh-CN" });
    await Promise.resolve();
    expect(piEditorLabel("Export")).toBe("Export");
    onAppearance({ locale: "zh-Hans" });
    expect(piEditorLabel("Export")).toBe("导出");
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    stopListener();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("keeps a scoped error code until presentation and leaves general bridge calls on the existing API", async () => {
    const invokeOpenReel = vi.fn(async () => ({
      ok: false, error: { code: "REVISION_CONFLICT", message: "English host details" },
    }));
    const invoke = vi.fn(async () => ({ locale: "zh-CN" }));
    const bridge = withOpenReelPanelResults({ invokeOpenReel, invoke, on: () => () => {} });
    const error = await bridge.invoke("openreel.draft.save").catch((cause: unknown) => cause);
    expect(error).toMatchObject({ code: "REVISION_CONFLICT" });
    expect(piPanelErrorFrom(error, "OpenReel request failed.")).toBe("有更新的草稿，你的未保存修改仍保留。");
    expect(await bridge.invoke("app.getAppearance")).toEqual({ locale: "zh-CN" });
    expect(invokeOpenReel).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenCalledOnce();
  });
});
