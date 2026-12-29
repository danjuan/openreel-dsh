import type { MediaItem } from "@openreel/core";
import { prepareMedia } from "../stores/project/media-slice";
import type { CaptionBridge } from "./caption-batches";

type ReadInput = NonNullable<CaptionBridge["readInput"]>;

async function matches(blob: Blob, offset: number, bytes: Uint8Array): Promise<boolean> {
  if (offset + bytes.byteLength > blob.size) return false;
  const part = blob.slice(offset, offset + bytes.byteLength);
  const data = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(part);
  });
  const source = new Uint8Array(data);
  return source.length === bytes.length && bytes.every((byte, i) => source[i] === byte);
}

// An input token is scoped to a chat turn. On retry, compare the actual bytes,
// including after a reload, without storing the token or exposing file paths.
export async function readFile(
  inputId: string, read: ReadInput, signal: AbortSignal, current: () => boolean, items: readonly MediaItem[] = [],
) {
  const parts: Blob[] = [];
  let offset = 0;
  let source: { name: string; type: string; size?: number } | undefined;
  let candidates: MediaItem[] = [];
  while (true) {
    if (signal.aborted || !current()) throw new Error("The import is no longer current.");
    const { name, type, size, base64, done } = await read(inputId, offset, signal);
    if (signal.aborted || !current()) throw new Error("The import is no longer current.");
    if (typeof name !== "string" || !name.trim() || /[/\\\0]/.test(name) || typeof type !== "string" ||
        typeof base64 !== "string" || typeof done !== "boolean" ||
        (size !== undefined && (!Number.isSafeInteger(size) || size <= 0))) {
      throw new Error("Invalid attachment metadata.");
    }
    if (!source) {
      source = { name, type, size };
      candidates = items.filter(item => !item.isPlaceholder && item.blob &&
        (item.sourceFile?.name ?? item.name) === name && (size === undefined || size === item.blob.size));
    } else if (name !== source.name || type !== source.type || size !== source.size) {
      throw new Error("The attachment changed during import.");
    }
    const decoded = atob(base64);
    const end = offset + decoded.length;
    if ((!decoded.length && !done) || (done && !end) || (size !== undefined && (end > size || (done && end !== size)))) {
      throw new Error("Incomplete attachment.");
    }
    const bytes = new Uint8Array(decoded.length);
    for (let index = 0; index < bytes.length; index++) bytes[index] = decoded.charCodeAt(index);
    for (let index = candidates.length - 1; index >= 0; index--) {
      if (!await matches(candidates[index].blob!, offset, bytes)) candidates.splice(index, 1);
    }
    parts.push(new Blob([bytes]));
    offset = end;
    if (done) break;
  }
  if (signal.aborted || !current()) throw new Error("The import is no longer current.");
  const existing = candidates.find(item => item.blob?.size === offset);
  const file = new File(parts, source.name, { type: source.type });
  return { file, existing };
}

export async function prepareInput(
  inputId: string, read: ReadInput, signal: AbortSignal,
  items: readonly MediaItem[], current: () => boolean,
): Promise<{ item: MediaItem; reused: boolean }> {
  const { file, existing } = await readFile(inputId, read, signal, current, items);
  if (existing) return { item: existing, reused: true };
  if (!/^(video|audio|image)\//.test(file.type)) throw new Error("Use captions.importFile to import SRT or WebVTT.");
  const result = await prepareMedia(file);
  if (!result.success) throw new Error("Could not decode this attachment. Choose a supported video, image or audio file.");
  return { item: result.item, reused: false };
}
