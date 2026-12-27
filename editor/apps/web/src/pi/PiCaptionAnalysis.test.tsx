import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PiCaptionAnalysis } from "./PiCaptionAnalysis";
import { PiCaptionDraftContext } from "./pi-caption-draft";
import type { DraftState } from "./pi-draft";
import { registerPiDraftActions } from "./environment";

const context = { sessionId: "dialogue", projectPath: "/test-project" };
const draft: DraftState = { context, revision: 17, ready: true, dirty: false, busy: false, error: null, retained: 0, newerRevision: null };
const cloudOrigin = "http://127.0.0.1:8000";
const suggestedEndpoint = "http://127.0.0.1:8001";

function setup(configured: boolean) {
  const invoke = vi.fn(async (channel: string, payload?: Record<string, unknown>) => {
    switch (channel) {
      case "openreel.analysis.captionSettings": return { endpoint: configured ? cloudOrigin : null, suggestedEndpoint };
      case "openreel.analysis.configureCaptions": return { endpoint: payload?.endpoint };
      case "openreel.analysis.run": return { revision: 17, result: {
        cues: [{ startTime: 11.6, endTime: 12.4, text: "对白" }], replaceCount: 1, unknownOverlapCount: 1,
      } };
      case "openreel.analysis.saveSrt": return { revision: 17, result: { saved: false } };
      case "openreel.analysis.applyCaption": return { revision: 18, result: {} };
      default: return { ok: true };
    }
  });
  const refresh = vi.fn(async () => undefined);
  const current = vi.fn(() => true);
  const bridge = { invoke, on: () => () => {} };
  vi.stubGlobal("pluginBridge", bridge);
  const unregister = registerPiDraftActions({
    pickFiles: async () => {}, dropFiles: async () => [], replaceMedia: async () => {}, save: async () => {}, reload: async () => {},
    importFile: async (file, perform) => perform(file), captureTarget: () => null, separateAudio: async () => {},
    cancelAudioSeparation: async () => {},
    captureAnalysisTarget: () => ({ context, revision: 17, bridge, isCurrent: current, refresh }),
  });
  const view = (state = draft) => <PiCaptionDraftContext.Provider value={state}><PiCaptionAnalysis clipId="clip-1" /></PiCaptionDraftContext.Provider>;
  return { invoke, current, refresh, view, unregister };
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("prefills an editable address, enables without uploading and keeps SRT export separate from confirmation", async () => {
  const { invoke, refresh, view, unregister } = setup(false);
  try {
    render(view());
    const address = await screen.findByRole("textbox", { name: "字幕服务地址" });
    expect(address).toHaveValue(suggestedEndpoint);
    expect(screen.queryByRole("button", { name: "生成云端字幕" })).not.toBeInTheDocument();
    expect(invoke.mock.calls.map(([channel]) => channel)).toEqual(["openreel.analysis.captionSettings"]);
    fireEvent.change(address, { target: { value: cloudOrigin } });
    fireEvent.click(screen.getByRole("button", { name: "保存并启用字幕服务" }));
    const generate = await screen.findByRole("button", { name: "生成云端字幕" });
    expect(invoke).toHaveBeenCalledWith("openreel.analysis.configureCaptions", { ...context, endpoint: cloudOrigin });
    expect(invoke.mock.calls.map(([channel]) => channel)).not.toContain("openreel.analysis.run");
    fireEvent.change(screen.getByRole("combobox", { name: "对白语种" }), { target: { value: "zh" } });
    fireEvent.click(generate);
    const replace = await screen.findByRole("button", { name: "确认替换 1 条自动字幕" });
    expect(screen.getByText(/11\.600.*12\.400/)).toBeInTheDocument();
    expect(screen.getByText("将保留 1 条来源不明的重叠字幕。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "另存片段 SRT" }));
    await screen.findByRole("button", { name: "确认替换 1 条自动字幕" });
    expect(invoke.mock.calls.map(([channel]) => channel)).not.toContain("openreel.analysis.applyCaption");
    expect(invoke).toHaveBeenCalledWith("openreel.analysis.run", expect.objectContaining({ kind: "caption", clipId: "clip-1", language: "zh" }));
    await vi.waitFor(() => expect(replace).toBeEnabled());
    fireEvent.click(replace);
    await screen.findByText("字幕已保存，可在项目历史中恢复上一版草稿。");
    expect(invoke).toHaveBeenCalledWith("openreel.analysis.applyCaption", expect.objectContaining({ expectedRevision: 17, confirm: true }));
    expect(refresh).toHaveBeenCalledTimes(1);
  } finally { unregister(); }
});

it("discards an old preview after the saved draft changes", async () => {
  const { invoke, current, view, unregister } = setup(true);
  try {
    const page = render(view());
    await screen.findByRole("button", { name: "生成云端字幕" });
    fireEvent.click(screen.getByRole("button", { name: "字幕服务设置" }));
    expect(screen.getByRole("textbox", { name: "字幕服务地址" })).toHaveValue(cloudOrigin);
    fireEvent.click(screen.getByRole("button", { name: "字幕服务设置" }));
    fireEvent.click(screen.getByRole("button", { name: "生成云端字幕" }));
    await screen.findByRole("list", { name: "字幕预览" });
    current.mockReturnValue(false);
    page.rerender(view({ ...draft, revision: 18 }));
    await screen.findByText("草稿已变化，请重新生成字幕预览。");
    expect(screen.queryByRole("list", { name: "字幕预览" })).not.toBeInTheDocument();
    expect(invoke.mock.calls.map(([channel]) => channel)).not.toContain("openreel.analysis.applyCaption");
  } finally { unregister(); }
});
