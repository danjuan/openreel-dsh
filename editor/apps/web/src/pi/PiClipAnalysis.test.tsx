import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PiClipAnalysis } from "./PiClipAnalysis";
import { registerPiDraftActions } from "./environment";

vi.mock("./environment", async (importOriginal) => ({
  ...await importOriginal<typeof import("./environment")>(),
  isPiEmbedded: true,
}));

const scope = { sessionId: "dialogue", projectPath: "/test-project" };

function enable(target: { invoke: (channel: string, payload?: Record<string, unknown>) => Promise<unknown> }) {
  const refresh = vi.fn(async () => undefined);
  const isCurrent = vi.fn(() => true);
  const unregister = registerPiDraftActions({
    pickFiles: async () => {},
    dropFiles: async () => [],
    replaceMedia: async () => {},
    save: async () => {},
    reload: async () => {},
    importFile: async (file, perform) => perform(file),
    captureTarget: () => null,
    separateAudio: async () => {},
    cancelAudioSeparation: async () => {},
    captureAnalysisTarget: () => ({ context: scope, revision: 3, bridge: target, isCurrent, refresh }),
  });
  return { unregister, refresh, isCurrent };
}

afterEach(cleanup);

it("detects candidates, previews only the selected interval and commits after explicit confirmation", async () => {
  const removed = { start: 3, end: 4 };
  const left = { start: 5, end: 5.5 };
  const invoke = vi.fn(async (channel: string, _payload?: Record<string, unknown>) => {
    if (channel === "openreel.analysis.run") return { revision: 3, result: { ranges: [removed, left] } };
    if (channel === "openreel.analysis.previewSilence") return {
      revision: 3, result: { ranges: [removed], removedDuration: 1, duration: 9, affectedTrackIds: ["dialogue", "title"] },
    };
    return { revision: 4, result: {} };
  });
  const { unregister, refresh } = enable({ invoke });
  try {
    render(<PiClipAnalysis clipId="clip-1" />);
    fireEvent.click(screen.getByRole("button", { name: "检测静音" }));
    const choices = await screen.findAllByRole("checkbox");
    fireEvent.click(choices[1]);
    fireEvent.click(screen.getByRole("button", { name: "预览时间线剪切" }));
    await screen.findByText(/受影响的轨道 2/);
    expect(invoke.mock.calls.map(([method]) => method)).not.toContain("openreel.analysis.applySilence");
    fireEvent.click(screen.getByRole("button", { name: "确认并保存剪切" }));
    await screen.findByText("已保存静音剪切。");
    const jobId = invoke.mock.calls[0][1]?.jobId;
    const expected = { ...scope, jobId, expectedRevision: 3, ranges: [removed] };
    expect(invoke).toHaveBeenCalledWith("openreel.analysis.previewSilence", expected);
    expect(invoke).toHaveBeenCalledWith("openreel.analysis.applySilence", expected);
    expect(refresh).toHaveBeenCalled();
  } finally {
    unregister();
  }
});
