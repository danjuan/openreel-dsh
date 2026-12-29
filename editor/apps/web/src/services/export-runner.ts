import { useCallback, useRef, useState } from "react";
import {
  getExportEngine,
  type VideoExportSettings,
  type ExportResult,
  type Project,
} from "@openreel/core";
import { usesChinesePiEditorCopy } from "../pi/editor-copy-runtime";
import { piEditorError } from "../pi/editor-copy";

export interface ExportRunnerState {
  isExporting: boolean;
  progress: number;
  phase: string;
  error: string | null;
  complete: boolean;
}

export type ExportContainer = "mp4" | "webm" | "mov" | "wav";
export type ExportOutcome = "download_started" | "cancelled" | "failed";

// Each editor is in its own iframe. Bind the toolbar encoder to its current
// project so an old or unmounted toolbar can never service a later request.
type ExportAction = (settings: VideoExportSettings | "wav", signal: AbortSignal) => Promise<ExportOutcome>;
const exporters = new WeakMap<Project, ExportAction>();
export function registerExporter(project: Project, run: ExportAction) {
  exporters.set(project, run);
  return () => { if (exporters.get(project) === run) exporters.delete(project); };
}
export function getExporter(project: Project) {
  return exporters.get(project);
}

const MIME_BY_EXT: Record<string, string> = {
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  wav: "audio/wav",
};

export function mimeForExt(ext: string): string {
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

export function extForFormat(format: string, codec?: string): ExportContainer {
  if (codec === "prores") return "mov";
  if (format === "mov") return "mov";
  if (format === "webm") return "webm";
  if (format === "wav") return "wav";
  return "mp4";
}

const ILLEGAL_FILENAME_CHARS = /[<>:"/\\|?*]/g;

export function sanitizeFilenameBase(name: string): string {
  const withoutControls = Array.from(name, (ch) =>
    ch.charCodeAt(0) < 0x20 ? " " : ch,
  ).join("");
  return withoutControls
    .replace(ILLEGAL_FILENAME_CHARS, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 200)
    .trim();
}

export function exportFilename(projectName: string | undefined, ext: string): string {
  const cleaned = projectName ? sanitizeFilenameBase(projectName) : "";
  const base = cleaned.length > 0 ? cleaned : "export";
  return `${base}.${ext}`;
}

export async function writeBlobToWritable(
  blob: Blob,
  writable: FileSystemWritableFileStream,
  signal?: AbortSignal,
): Promise<void> {
  const reader = blob.stream().getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      if (value) await writable.write(value);
    }
    await writable.close();
  } catch (error) {
    try {
      await writable.abort();
    } catch {
      void 0;
    }
    throw error;
  } finally {
    reader.releaseLock();
  }
}

const PI_EXPORT_PHASES: Readonly<Record<string, string>> = {
  preparing: "正在准备…",
  rendering: "正在渲染…",
  encoding: "正在编码…",
  muxing: "正在封装…",
  complete: "导出完成",
};

export function progressPhaseLabel(phase: string): string {
  if (usesChinesePiEditorCopy()) {
    return Object.hasOwn(PI_EXPORT_PHASES, phase) ? PI_EXPORT_PHASES[phase] : "正在导出…";
  }
  return phase === "complete" ? "Complete!" : `${phase}...`;
}

function triggerAnchorDownload(data: Blob, filename: string, onRelease?: () => void): void {
  const url = URL.createObjectURL(data);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.addEventListener(
    "pagehide",
    () => {
      URL.revokeObjectURL(url);
      onRelease?.();
    },
    { once: true },
  );
}

const OPFS_TMP_PREFIX = ".openreel-export-";
const OPFS_TMP_TTL_MS = 60 * 60 * 1000;

type OpfsWriteHandle = FileSystemFileHandle & {
  createWritable?: (opts?: { keepExistingData?: boolean }) => Promise<FileSystemWritableFileStream>;
};

type OpfsDirHandle = FileSystemDirectoryHandle & {
  keys?: () => AsyncIterableIterator<string>;
};

async function getOpfsRoot(): Promise<OpfsDirHandle | null> {
  try {
    const storage = navigator.storage as StorageManager & {
      getDirectory?: () => Promise<OpfsDirHandle>;
    };
    if (!storage || typeof storage.getDirectory !== "function") return null;
    return await storage.getDirectory();
  } catch {
    return null;
  }
}

async function sweepStaleOpfsTemps(root: OpfsDirHandle, now: number): Promise<void> {
  if (typeof root.keys !== "function") return;
  try {
    const stale: string[] = [];
    for await (const name of root.keys()) {
      if (!name.startsWith(OPFS_TMP_PREFIX)) continue;
      const stamp = Number(name.slice(OPFS_TMP_PREFIX.length).split("-")[0]);
      if (Number.isFinite(stamp) && now - stamp > OPFS_TMP_TTL_MS) stale.push(name);
    }
    for (const name of stale) {
      await root.removeEntry(name).catch(() => undefined);
    }
  } catch {
    void 0;
  }
}

async function createOpfsDownloadWritable(
  filename: string,
  signal?: AbortSignal,
): Promise<FileSystemWritableFileStream | null> {
  const root = await getOpfsRoot();
  if (!root) return null;

  const now = Date.now();
  await sweepStaleOpfsTemps(root, now);

  const tmpName = `${OPFS_TMP_PREFIX}${now}-${Math.random().toString(36).slice(2)}.tmp`;
  let fileHandle: OpfsWriteHandle;
  let writable: FileSystemWritableFileStream;
  try {
    fileHandle = (await root.getFileHandle(tmpName, { create: true })) as OpfsWriteHandle;
    if (typeof fileHandle.createWritable !== "function") return null;
    writable = await fileHandle.createWritable({ keepExistingData: false });
  } catch (error) {
    console.warn("[export-runner] OPFS streaming unavailable; using in-memory fallback", error);
    return null;
  }

  return {
    async seek(position: number) {
      await writable.seek(position);
    },
    async write(data: unknown) {
      await writable.write(data as Parameters<typeof writable.write>[0]);
    },
    async truncate(size: number) {
      await writable.truncate(size);
    },
    async close() {
      await writable.close();
      const file = await fileHandle.getFile();
      signal?.throwIfAborted();
      triggerAnchorDownload(file, filename, () => {
        root.removeEntry(tmpName).catch(() => undefined);
      });
    },
    async abort() {
      try {
        await writable.abort();
      } catch {
        void 0;
      }
      await root.removeEntry(tmpName).catch(() => undefined);
    },
  } as unknown as FileSystemWritableFileStream;
}

function createBufferedDownloadWritable(
  filename: string,
  mime: string,
  signal?: AbortSignal,
): FileSystemWritableFileStream {
  let buffer = new Uint8Array(16 * 1024 * 1024);
  let length = 0;
  let cursor = 0;

  const grow = (needed: number) => {
    if (needed <= buffer.length) return;
    let newSize = buffer.length;
    while (newSize < needed) newSize *= 2;
    const next = new Uint8Array(newSize);
    next.set(buffer.subarray(0, length));
    buffer = next;
  };

  const writeBytes = (bytes: Uint8Array, position: number) => {
    const end = position + bytes.byteLength;
    grow(end);
    buffer.set(bytes, position);
    if (end > length) length = end;
    cursor = end;
  };

  return {
    seek(position: number) {
      cursor = position;
      return Promise.resolve();
    },
    write(data: unknown) {
      if (data instanceof ArrayBuffer) {
        writeBytes(new Uint8Array(data), cursor);
      } else if (ArrayBuffer.isView(data)) {
        writeBytes(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), cursor);
      }
      return Promise.resolve();
    },
    close() {
      signal?.throwIfAborted();
      triggerAnchorDownload(new Blob([buffer.slice(0, length)], { type: mime }), filename);
      return Promise.resolve();
    },
    abort() {
      return Promise.resolve();
    },
    truncate() {
      return Promise.resolve();
    },
  } as unknown as FileSystemWritableFileStream;
}

export async function createDownloadWritable(
  filename: string,
  mime: string,
  signal?: AbortSignal,
): Promise<FileSystemWritableFileStream> {
  return (await createOpfsDownloadWritable(filename, signal)) ?? createBufferedDownloadWritable(filename, mime, signal);
}

const INITIAL_STATE: ExportRunnerState = {
  isExporting: false,
  progress: 0,
  phase: "",
  error: null,
  complete: false,
};

interface ExportRunnerOptions {
  project: Project;
  onExported?: (settings: Partial<VideoExportSettings>) => void;
}

export interface UseExportRunner {
  state: ExportRunnerState;
  runExport: (
    videoSettings: Partial<VideoExportSettings>,
    ext: string,
    writableStream: FileSystemWritableFileStream,
  ) => Promise<void>;
  showSavePicker: (filename: string, ext: string) => Promise<FileSystemWritableFileStream>;
  reportProgress: (progress01: number, phase: string) => void;
  markComplete: () => void;
  beginExport: () => AbortSignal;
  finishExportSoon: () => void;
  failExport: (error: unknown) => void;
  cancel: () => void;
  resetError: () => void;
}

export function useExportRunner(options: ExportRunnerOptions): UseExportRunner {
  const { project, onExported } = options;
  const [state, setState] = useState<ExportRunnerState>(INITIAL_STATE);
  const active = useRef<AbortController | null>(null);

  const beginExport = useCallback(() => {
    active.current = new AbortController();
    setState({
      isExporting: true,
      progress: 0,
      phase: usesChinesePiEditorCopy() ? "正在初始化…" : "Initializing...",
      error: null,
      complete: false,
    });
    return active.current.signal;
  }, []);

  const reportProgress = useCallback((progress01: number, phase: string) => {
    setState((prev) => ({
      ...prev,
      progress: progress01 * 100,
      phase: progressPhaseLabel(phase),
    }));
  }, []);

  const markComplete = useCallback(() => {
    setState((prev) => ({ ...prev, isExporting: false, complete: true, phase: usesChinesePiEditorCopy() ? "已保存！" : "Saved!" }));
  }, []);

  const finishExportSoon = useCallback(() => {
    setTimeout(() => {
      setState(prev => prev.complete ? INITIAL_STATE : prev);
    }, 2000);
  }, []);

  const failExport = useCallback((error: unknown) => {
    if ((error instanceof Error || error instanceof DOMException) && error.name === "AbortError") {
      setState(INITIAL_STATE);
      return;
    }
    setState((prev) => ({
      ...prev,
      isExporting: false,
      error: piEditorError(error instanceof Error ? error.message : "Export failed", "导出失败，请检查输出设置或重试。"),
    }));
  }, []);

  const resetError = useCallback(() => {
    setState((prev) => ({ ...prev, error: null }));
  }, []);

  const runExport = useCallback(
    async (
      videoSettings: Partial<VideoExportSettings>,
      _ext: string,
      writableStream: FileSystemWritableFileStream,
    ): Promise<void> => {
      const engine = getExportEngine();
      const signal = active.current?.signal;
      // The muxer queues writes on its own stream. Keep the first failure
      // here so a rejected queued write cannot escape as an unhandled promise.
      let writeError: Error | undefined;
      let aborted: Promise<void> | undefined;
      const abort = () => (aborted ??= writableStream.abort().catch(() => {}));
      const stopWriting = (error: unknown) => {
        writeError ??= error instanceof Error ? error : new Error("Export write failed");
        engine.cancel();
      };
      const output = {
        async seek(position: number) {
          if (!writeError) await writableStream.seek(position).catch(stopWriting);
        },
        async write(data: FileSystemWriteChunkType) {
          if (!writeError) await writableStream.write(data).catch(stopWriting);
        },
        async close() {
          if (writeError) throw writeError;
          signal?.throwIfAborted();
          await writableStream.close();
        },
        abort,
      } as FileSystemWritableFileStream;

      try {
        await engine.initialize();
        signal?.throwIfAborted();
        const generator = engine.exportVideo(project, videoSettings, output);
        let finalResult: ExportResult;
        while (true) {
          const { value, done } = await generator.next();
          if (done) {
            finalResult = value;
            break;
          }
          if (!signal?.aborted) reportProgress(value.progress, value.phase);
        }
        if (writeError) throw writeError;
        signal?.throwIfAborted();
        if (finalResult.error?.code === "CANCELLED") throw new DOMException("Cancelled", "AbortError");
        if (!finalResult.success) throw new Error(finalResult.error?.message || "Export failed");
      } catch (error) {
        await abort();
        signal?.throwIfAborted();
        throw writeError ?? error;
      }
      markComplete();
      onExported?.(videoSettings);
    },
    [project, onExported, markComplete, reportProgress],
  );

  const showSavePicker = useCallback(
    (filename: string, ext: string) => createDownloadWritable(filename, mimeForExt(ext), active.current?.signal),
    [],
  );

  const cancel = useCallback(() => {
    // Keep the shared encoder busy until it has released the cancelled job.
    active.current?.abort();
    getExportEngine().cancel();
  }, []);

  return {
    state,
    runExport,
    showSavePicker,
    reportProgress,
    markComplete,
    beginExport,
    finishExportSoon,
    failExport,
    cancel,
    resetError,
  };
}
