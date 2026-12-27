import { Blob as NodeBlob } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import { createExportWritable, runPiExportJob, wavDuration } from "./pi-export-job";

const stores = vi.hoisted(() => ({
  exportVideo: vi.fn(),
  loadProject: vi.fn(),
  getFullProject: vi.fn(),
}));
vi.mock("../stores/engine-store", () => ({
  useEngineStore: { getState: () => ({
    initialize: async () => undefined,
    getExportEngine: () => ({ exportVideo: stores.exportVideo }),
  }) },
}));
vi.mock("../stores/project-store", () => ({
  useProjectStore: { getState: () => ({
    loadProject: stores.loadProject,
    getFullProject: stores.getFullProject,
  }) },
}));

describe("OpenReel export renderer stream", () => {
  it("sends bounded binary chunks in order and never publishes on close", async () => {
    const invoke = vi.fn(async (_channel: string, _args?: Record<string, unknown>) => undefined);
    const output = createExportWritable({ invoke });
    const maxChunk = 512 * 1024;
    const bytes = new Uint8Array(maxChunk + 4);
    bytes.set([7, 8, 9, 10], maxChunk);
    await output.seek(12);
    await output.write(bytes);
    await output.truncate(bytes.length + 12);
    await output.close();
    expect(invoke.mock.calls).toEqual([
      ["openreel.export.output.seek", { position: 12 }],
      ["openreel.export.output.write", { bytes: bytes.slice(0, maxChunk) }],
      ["openreel.export.output.write", { bytes: new Uint8Array([7, 8, 9, 10]) }],
      ["openreel.export.output.truncate", { size: bytes.length + 12 }],
    ]);
    await expect(output.write(bytes)).rejects.toThrow(/closed/);
  });

  it("uses standard AAC input settings without changing the saved 22.05 kHz mono project", async () => {
    const project = {
      id: "job-a", name: "Voice cut",
      settings: { width: 160, height: 90, frameRate: 30, sampleRate: 22050, channels: 1 },
      timeline: { duration: 300, tracks: [] }, mediaLibrary: { items: [] },
    };
    const invoke = vi.fn(async (channel: string, _payload?: Record<string, unknown>) =>
      channel === "openreel.export.claim"
        ? { record: { formatVersion: 2, revision: 3, project, mediaPaths: {} }, format: "mp4" }
        : undefined
    );
    stores.getFullProject.mockReturnValue(project);
    stores.exportVideo.mockImplementation(async function* () {
      yield { phase: "rendering", progress: 0.2, currentFrame: 1800, totalFrames: 9000 };
      return { success: true, stats: { framesRendered: 9000 } };
    });
    await runPiExportJob({ invoke, on: () => () => undefined });
    expect(stores.exportVideo).toHaveBeenCalledWith(
      expect.objectContaining({ settings: expect.objectContaining({ sampleRate: 48000, channels: 2 }) }),
      expect.objectContaining({ audioSettings: expect.objectContaining({ sampleRate: 48000, channels: 2, format: "aac" }) }),
      expect.objectContaining({ write: expect.any(Function) }),
    );
    expect(project.settings).toMatchObject({ sampleRate: 22050, channels: 1 });
    expect(invoke).toHaveBeenCalledWith("openreel.export.output.finish", expect.objectContaining({
      revision: 3, format: "mp4", duration: 300,
    }));
  });

  it("reports unsupported legacy masks before reading media or opening a video stream", async () => {
    const record = {
      formatVersion: 2, revision: 3, mediaPaths: {},
      project: {
        id: "legacy", name: "Old draft",
        settings: { width: 160, height: 90, frameRate: 30, sampleRate: 48000, channels: 2 },
        timeline: { duration: 1, tracks: [] }, mediaLibrary: { items: [] },
        textClips: [{ id: "text-1", behindSubject: true }],
      },
    };
    const invoke = vi.fn(async (channel: string, _payload?: Record<string, unknown>) =>
      channel === "openreel.export.claim" ? { record, format: "mp4" } : undefined,
    );
    await runPiExportJob({ invoke, on: () => () => undefined });
    expect(invoke.mock.calls).toEqual([
      ["openreel.export.claim"],
      ["openreel.export.fail", { message: "Remove legacy text behind subject before exporting video." }],
    ]);
    expect(record.project.textClips[0].behindSubject).toBe(true);
  });

  it("measures WAV duration from the encoded sample extent", async () => {
    const sampleBytes = 192_000;
    const buffer = new ArrayBuffer(44 + sampleBytes);
    const header = new DataView(buffer);
    header.setUint32(0, 0x52494646); // RIFF
    header.setUint32(8, 0x57415645); // WAVE
    header.setUint32(28, sampleBytes, true);
    header.setUint32(36, 0x64617461); // data
    header.setUint32(40, sampleBytes, true);
    // jsdom's Blob does not implement the browser arrayBuffer API.
    vi.stubGlobal("Blob", NodeBlob);
    try {
      await expect(wavDuration(new Blob([buffer]))).resolves.toBe(1);
      await expect(wavDuration(new Blob([buffer.slice(0, 45)]))).rejects.toThrow(/incomplete/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("opens a saved large video as a job-scoped source without loading its bytes", async () => {
    const size = 4 * 1024 ** 3;
    const project = {
      id: "job-large", name: "Large source",
      settings: { width: 160, height: 90, frameRate: 30, sampleRate: 48000, channels: 2 },
      timeline: { duration: 1, tracks: [] },
      mediaLibrary: { items: [{ id: "video", type: "video", metadata: { duration: 1, fileSize: size } }] },
    };
    const url = "openreel-media://asset/export-token";
    const invoke = vi.fn(async (channel: string, _payload?: Record<string, unknown>) => {
      if (channel === "openreel.export.claim") {
        return { record: { formatVersion: 2, revision: 3, project, mediaPaths: { video: "large.mp4" } }, format: "mp4" };
      }
      if (channel === "openreel.export.media.source") return { url, size, mtimeMs: 10 };
      return undefined;
    });
    stores.getFullProject.mockImplementation(() => stores.loadProject.mock.lastCall?.[0]);
    stores.exportVideo.mockImplementation(async function* () {
      yield { phase: "rendering", progress: 0.2, currentFrame: 6, totalFrames: 30 };
      return { success: true, stats: { framesRendered: 30 } };
    });
    await runPiExportJob({ invoke, on: () => () => undefined });
    expect(invoke).toHaveBeenCalledWith("openreel.export.media.source", { path: "large.mp4" });
    expect(invoke.mock.calls.map(([channel]) => channel)).not.toContain("openreel.export.media.read");
    expect(stores.exportVideo).toHaveBeenLastCalledWith(expect.objectContaining({
      mediaLibrary: { items: [expect.objectContaining({ blob: null, openReelMediaUrl: url })] },
    }), expect.anything(), expect.anything());
  });
});
