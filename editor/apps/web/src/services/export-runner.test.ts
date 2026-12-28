import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from "vitest";
import { renderHook, act } from "@testing-library/react";
import type { Project, VideoExportSettings, ExportResult } from "@openreel/core";
import { motionEngine } from "@openreel/core/motion/motion-engine";
import { setPiEditorLocale } from "../pi/editor-copy-runtime";
import { createEmptyProject } from "../stores/project/project-helpers";
import {
  useExportRunner,
  mimeForExt,
  extForFormat,
  exportFilename,
  sanitizeFilenameBase,
  writeBlobToWritable,
  progressPhaseLabel,
  createDownloadWritable,
} from "./export-runner";

const { mockEngine, getExportEngineMock } = vi.hoisted(() => {
  const engine = {
    initialize: vi.fn().mockResolvedValue(undefined),
    exportVideo: vi.fn(),
    cancel: vi.fn(),
  };
  return {
    mockEngine: engine,
    getExportEngineMock: vi.fn(() => engine),
  };
});

vi.mock("@openreel/core", () => ({
  getExportEngine: getExportEngineMock,
}));

beforeEach(() => setPiEditorLocale("en"));
afterEach(() => setPiEditorLocale("zh-CN"));

function fakeProject(): Project {
  return {
    name: "My Movie",
    settings: { width: 1920, height: 1080, frameRate: 30 },
    timeline: { duration: 10 },
  } as unknown as Project;
}

async function* successGenerator(): AsyncGenerator<
  { phase: ExportResult extends never ? never : "rendering" | "encoding" | "complete"; progress: number },
  ExportResult
> {
  yield { phase: "rendering", progress: 0.25 };
  yield { phase: "encoding", progress: 0.75 };
  yield { phase: "complete", progress: 1 };
  return { success: true } as ExportResult;
}

async function* failureGenerator(): AsyncGenerator<
  { phase: "rendering"; progress: number },
  ExportResult
> {
  yield { phase: "rendering", progress: 0.5 };
  return { success: false, error: { message: "boom" } } as unknown as ExportResult;
}

function fakeBlob(chunks: Uint8Array[]): Blob {
  return {
    stream() {
      let index = 0;
      return new ReadableStream<Uint8Array>({
        pull(controller) {
          if (index < chunks.length) {
            controller.enqueue(chunks[index]);
            index += 1;
          } else {
            controller.close();
          }
        },
      });
    },
  } as unknown as Blob;
}

function fakeStream(): FileSystemWritableFileStream {
  return {
    seek: vi.fn().mockResolvedValue(undefined),
    write: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    abort: vi.fn().mockResolvedValue(undefined),
    truncate: vi.fn().mockResolvedValue(undefined),
  } as unknown as FileSystemWritableFileStream;
}

describe("export-runner pure helpers", () => {
  it("maps extension to mime", () => {
    expect(mimeForExt("mp4")).toBe("video/mp4");
    expect(mimeForExt("mov")).toBe("video/quicktime");
    expect(mimeForExt("webm")).toBe("video/webm");
    expect(mimeForExt("wav")).toBe("audio/wav");
    expect(mimeForExt("xyz")).toBe("application/octet-stream");
  });

  it("resolves container ext from format", () => {
    expect(extForFormat("mov")).toBe("mov");
    expect(extForFormat("webm")).toBe("webm");
    expect(extForFormat("wav")).toBe("wav");
    expect(extForFormat("mp4")).toBe("mp4");
    expect(extForFormat("unknown")).toBe("mp4");
  });

  it("builds export filename with fallback", () => {
    expect(exportFilename("Vacation", "mp4")).toBe("Vacation.mp4");
    expect(exportFilename("", "mov")).toBe("export.mov");
    expect(exportFilename(undefined, "webm")).toBe("export.webm");
    expect(exportFilename("   ", "mp4")).toBe("export.mp4");
  });

  it("strips filesystem-illegal characters from the suggested filename", () => {
    expect(exportFilename("Vlog: Ep 1", "mp4")).toBe("Vlog Ep 1.mp4");
    expect(exportFilename("6/14/2026", "mov")).toBe("6 14 2026.mov");
    expect(exportFilename('a<b>c:"d"|e?f*g\\h', "webm")).toBe("a b c d e f g h.webm");
    expect(exportFilename("...hidden", "mp4")).toBe("hidden.mp4");
    expect(exportFilename("///", "mp4")).toBe("export.mp4");
  });

  it("keeps legal filename characters intact", () => {
    expect(exportFilename("My-Video_v2 (final)", "mp4")).toBe("My-Video_v2 (final).mp4");
    expect(sanitizeFilenameBase("café déjà-vu")).toBe("café déjà-vu");
  });

  it("follows locale changes for progress phases and unknown phases", () => {
    expect(progressPhaseLabel("rendering")).toBe("rendering...");
    expect(progressPhaseLabel("encoding")).toBe("encoding...");
    expect(progressPhaseLabel("complete")).toBe("Complete!");
    setPiEditorLocale("zh-CN");
    expect(progressPhaseLabel("rendering")).toBe("正在渲染…");
    expect(progressPhaseLabel("complete")).toBe("导出完成");
    expect(progressPhaseLabel("future-phase")).toBe("正在导出…");
  });
});

describe("extForFormat codec-awareness", () => {
  it("forces mov for prores regardless of format", () => {
    expect(extForFormat("mp4", "prores")).toBe("mov");
  });
  it("keeps format-based extension otherwise", () => {
    expect(extForFormat("mp4", "h264")).toBe("mp4");
    expect(extForFormat("mov")).toBe("mov");
  });
});

describe("useExportRunner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEngine.initialize.mockResolvedValue(undefined);
  });

  it("advances progress and completes on success", async () => {
    mockEngine.exportVideo.mockImplementation(() => successGenerator());
    const onExported = vi.fn();
    const { result } = renderHook(() =>
      useExportRunner({ project: fakeProject(), onExported }),
    );

    expect(result.current.state.isExporting).toBe(false);

    await act(async () => {
      result.current.beginExport();
    });
    expect(result.current.state.isExporting).toBe(true);
    expect(result.current.state.phase).toBe("Initializing...");

    const settings: Partial<VideoExportSettings> = { format: "mp4", codec: "h264" };
    await act(async () => {
      await result.current.runExport(settings, "mp4", fakeStream());
    });

    expect(mockEngine.initialize).toHaveBeenCalledTimes(1);
    expect(result.current.state.complete).toBe(true);
    expect(result.current.state.isExporting).toBe(false);
    expect(result.current.state.phase).toBe("Saved!");
    expect(result.current.state.progress).toBe(100);
    expect(onExported).toHaveBeenCalledWith(settings);
  });

  it("passes the saved motion composition and clip timing to the MP4 encoder", async () => {
    const scene = motionEngine.createStarterComposition({ duration: 5 });
    const instance = motionEngine.createInstance(scene, { startTime: 2, duration: 3 });
    const project = motionEngine.insertInstance({
      ...createEmptyProject("Opening"), motionCompositions: [scene],
    }, instance);
    mockEngine.exportVideo.mockImplementationOnce(() => successGenerator());
    const { result } = renderHook(() => useExportRunner({ project }));
    const settings = { format: "mp4", codec: "h264", width: 1920, height: 1080, frameRate: 30 } as const;
    await act(async () => {
      result.current.beginExport();
      await result.current.runExport(settings, "mp4", fakeStream());
    });

    const [encoded, options] = mockEngine.exportVideo.mock.calls[0];
    expect(options).toMatchObject(settings);
    expect(encoded.motionCompositions).toEqual([scene]);
    expect(encoded.motionInstances).toMatchObject([{ id: instance.id, compositionId: scene.id }]);
    expect(encoded.timeline.tracks[0].clips[0]).toMatchObject({
      startTime: 2, duration: 3, metadata: { motionInstanceId: instance.id },
    });
  });

  it("throws and surfaces error on failed result", async () => {
    mockEngine.exportVideo.mockImplementation(() => failureGenerator());
    const { result } = renderHook(() => useExportRunner({ project: fakeProject() }));

    await act(async () => {
      result.current.beginExport();
    });

    let caught: unknown;
    await act(async () => {
      try {
        await result.current.runExport({ format: "mp4" }, "mp4", fakeStream());
      } catch (error) {
        caught = error;
      }
    });

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe("boom");

    act(() => {
      result.current.failExport(caught);
    });
    expect(result.current.state.isExporting).toBe(false);
    expect(result.current.state.error).toBe("boom");
  });

  it("swallows AbortError without surfacing an error", () => {
    const { result } = renderHook(() => useExportRunner({ project: fakeProject() }));
    act(() => {
      result.current.beginExport();
    });
    const abort = new Error("User cancelled");
    abort.name = "AbortError";
    act(() => {
      result.current.failExport(abort);
    });
    expect(result.current.state.isExporting).toBe(false);
    expect(result.current.state.error).toBeNull();
  });

  it("cleans up cancellation without surfacing an export failure", async () => {
    const { result } = renderHook(() => useExportRunner({ project: fakeProject() }));
    const stream = fakeStream();
    mockEngine.exportVideo.mockImplementationOnce(async function* () {
      yield { phase: "rendering", progress: 0.03 };
      result.current.cancel();
      return { success: false, error: { code: "CANCELLED", message: "Export cancelled by user" } };
    });
    await act(async () => {
      result.current.beginExport();
      await result.current.runExport({}, "mp4", stream).catch(result.current.failExport);
    });
    expect(mockEngine.cancel).toHaveBeenCalledTimes(1);
    expect(stream.abort).toHaveBeenCalledOnce();
    expect(stream.close).not.toHaveBeenCalled();
    expect(result.current.state).toMatchObject({ isExporting: false, progress: 0, complete: false, error: null });
  });

  it("keeps the first queued write error, discards partial data and permits a retry", async () => {
    const { result } = renderHook(() => useExportRunner({ project: fakeProject() }));
    const stream = fakeStream();
    vi.mocked(stream.write).mockRejectedValueOnce(new Error("disk full"));
    mockEngine.exportVideo.mockImplementationOnce(async function* (_project, _settings, output) {
      yield { phase: "rendering", progress: 0.5 };
      await output.write(new Uint8Array([1]));
      await output.write(new Uint8Array([2]));
      await output.abort();
      return { success: false, error: { code: "CANCELLED" } };
    });
    await act(async () => {
      result.current.beginExport();
      await result.current.runExport({}, "mp4", stream).catch(result.current.failExport);
    });
    expect(mockEngine.cancel).toHaveBeenCalledOnce();
    expect(stream.write).toHaveBeenCalledOnce();
    expect(stream.abort).toHaveBeenCalledOnce();
    expect(stream.close).not.toHaveBeenCalled();
    expect(result.current.state.error).toBe("disk full");
    mockEngine.exportVideo.mockImplementationOnce(() => successGenerator());
    await act(async () => {
      result.current.resetError();
      result.current.beginExport();
      await result.current.runExport({}, "mp4", fakeStream());
    });
    expect(result.current.state).toMatchObject({ complete: true, error: null });
  });
});

describe("writeBlobToWritable", () => {
  it("stops a cancelled WAV download before closing the stream", async () => {
    const stream = fakeStream();
    const controller = new AbortController();
    vi.mocked(stream.write).mockImplementationOnce(async () => controller.abort());
    const blob = fakeBlob([new Uint8Array([1]), new Uint8Array([2])]);
    await expect(writeBlobToWritable(blob, stream, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(stream.write).toHaveBeenCalledOnce();
    expect(stream.abort).toHaveBeenCalledOnce();
    expect(stream.close).not.toHaveBeenCalled();
  });

  it("streams blob bytes into a plain-object writable and closes it", async () => {
    const chunks: number[] = [];
    let closed = false;
    const writable = {
      seek: vi.fn().mockResolvedValue(undefined),
      write: vi.fn(async (data: ArrayBufferView) => {
        chunks.push(data.byteLength);
      }),
      close: vi.fn(async () => {
        closed = true;
      }),
      abort: vi.fn().mockResolvedValue(undefined),
      truncate: vi.fn().mockResolvedValue(undefined),
    } as unknown as FileSystemWritableFileStream;

    const blob = fakeBlob([new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])]);
    await writeBlobToWritable(blob, writable);

    expect(closed).toBe(true);
    expect(chunks.reduce((sum, n) => sum + n, 0)).toBe(5);
  });

  it("aborts and rethrows when a write fails", async () => {
    const writable = {
      seek: vi.fn().mockResolvedValue(undefined),
      write: vi.fn(async () => {
        throw new Error("disk full");
      }),
      close: vi.fn().mockResolvedValue(undefined),
      abort: vi.fn().mockResolvedValue(undefined),
      truncate: vi.fn().mockResolvedValue(undefined),
    } as unknown as FileSystemWritableFileStream;

    const blob = fakeBlob([new Uint8Array([1, 2, 3])]);
    await expect(writeBlobToWritable(blob, writable)).rejects.toThrow("disk full");
    expect(writable.abort).toHaveBeenCalledTimes(1);
    expect(writable.close).not.toHaveBeenCalled();
  });
});

describe("embedded export download", () => {
  const win = window as unknown as Record<string, unknown>;
  const urlApi = URL as unknown as {
    createObjectURL?: unknown;
    revokeObjectURL?: unknown;
  };
  const hadPicker = "showSaveFilePicker" in window;
  const originalPicker = win.showSaveFilePicker;
  const originalCreate = urlApi.createObjectURL;
  const originalRevoke = urlApi.revokeObjectURL;
  const originalStorage = Object.getOwnPropertyDescriptor(navigator, "storage");

  let createObjectURL: ReturnType<typeof vi.fn>;
  let click: MockInstance;

  const setOpfs = (value: unknown) => {
    Object.defineProperty(navigator, "storage", {
      configurable: true,
      value,
    });
  };

  beforeEach(() => {
    createObjectURL = vi.fn().mockReturnValue("blob:fake");
    urlApi.createObjectURL = createObjectURL;
    urlApi.revokeObjectURL = vi.fn();
    click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    setOpfs(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    urlApi.createObjectURL = originalCreate;
    urlApi.revokeObjectURL = originalRevoke;
    if (originalStorage) {
      Object.defineProperty(navigator, "storage", originalStorage);
    } else {
      delete (navigator as unknown as Record<string, unknown>).storage;
    }
    if (hadPicker) {
      win.showSaveFilePicker = originalPicker;
    } else {
      delete win.showSaveFilePicker;
    }
  });

  it("downloads in Pi Desktop without opening the unavailable native write destination", async () => {
    const createWritable = vi.fn().mockRejectedValue(
      new DOMException("File handle writes are blocked in the guest", "NotAllowedError"),
    );
    const picker = vi.fn().mockResolvedValue({ createWritable });
    win.showSaveFilePicker = picker;
    const { result } = renderHook(() => useExportRunner({ project: fakeProject() }));
    const blob = fakeBlob([new Uint8Array([1, 2, 3, 4])]);

    await writeBlobToWritable(blob, await result.current.showSavePicker("Clip.mp4", "mp4"));
    await writeBlobToWritable(blob, await createDownloadWritable("Motion Scene.mp4", "video/mp4"));

    expect(picker).not.toHaveBeenCalled();
    expect(createWritable).not.toHaveBeenCalled();
    expect(createObjectURL).toHaveBeenCalledTimes(2);
    expect(click).toHaveBeenCalledTimes(2);
  });

  it("falls back to an in-memory download when OPFS is unavailable", async () => {
    const { result } = renderHook(() => useExportRunner({ project: fakeProject() }));

    const writable = await result.current.showSavePicker("My Movie.mp4", "mp4");
    await writeBlobToWritable(fakeBlob([new Uint8Array([1, 2, 3, 4])]), writable);

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("streams to an OPFS temporary file when available", async () => {
    const opfsWrites: number[] = [];
    let opfsClosed = false;
    const opfsWritable = {
      seek: vi.fn().mockResolvedValue(undefined),
      write: vi.fn(async (chunk: ArrayBufferView) => {
        opfsWrites.push(chunk.byteLength);
      }),
      truncate: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(async () => {
        opfsClosed = true;
      }),
      abort: vi.fn().mockResolvedValue(undefined),
    };
    const fileHandle = {
      createWritable: vi.fn().mockResolvedValue(opfsWritable),
      getFile: vi.fn().mockResolvedValue(new Blob([new Uint8Array([9, 9, 9])])),
    };
    const getFileHandle = vi.fn().mockResolvedValue(fileHandle);
    async function* noKeys(): AsyncGenerator<string> {}
    const getDirectory = vi.fn().mockResolvedValue({
      getFileHandle,
      removeEntry: vi.fn().mockResolvedValue(undefined),
      keys: noKeys,
    });
    setOpfs({ getDirectory });

    const { result } = renderHook(() => useExportRunner({ project: fakeProject() }));
    const writable = await result.current.showSavePicker("Clip.mp4", "mp4");

    expect(getDirectory).toHaveBeenCalledTimes(1);
    expect(fileHandle.createWritable).toHaveBeenCalledTimes(1);

    await writeBlobToWritable(fakeBlob([new Uint8Array([1, 2, 3, 4, 5])]), writable);

    expect(opfsWrites.reduce((sum, n) => sum + n, 0)).toBe(5);
    expect(opfsClosed).toBe(true);
    expect(fileHandle.getFile).toHaveBeenCalledTimes(1);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
  });
});
