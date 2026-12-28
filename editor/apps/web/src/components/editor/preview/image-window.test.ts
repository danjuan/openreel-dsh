import type { Clip } from "@openreel/core";
import { afterEach, expect, it, vi } from "vitest";
import { PreviewImageWindow } from "./image-window";

afterEach(() => { vi.unstubAllGlobals(); });

function layer(startTime: number, blob = new Blob(), trackIndex = 0, id = String(startTime)) {
  return { clip: { id, startTime, duration: 1 } as Clip, blob, trackIndex };
}

it("does not wait for future images or reload a duplicated source on another track", async () => {
  const source = new Blob();
  const bitmap = { close: vi.fn() };
  const decode = vi.fn((blob: Blob) => blob === source ? Promise.resolve(bitmap) : new Promise(() => {}));
  vi.stubGlobal("createImageBitmap", decode);
  const images = new PreviewImageWindow([
    layer(0, source), layer(4), layer(0, source, 2), layer(2), layer(3), layer(1),
  ]);
  await images.prepare(0);
  expect(images.active.map(entry => entry.trackIndex)).toEqual([2, 0]);
  expect(images.get(source)).toBe(bitmap);
  expect(images.prepare(0.9)).toBeUndefined();
  expect(decode).toHaveBeenCalledTimes(3);
  images.dispose();
  expect(bitmap.close).toHaveBeenCalledOnce();
});

it("limits a long montage to the visible image and two upcoming sources", async () => {
  const close = vi.fn();
  const decode = vi.fn(async () => ({ close }));
  vi.stubGlobal("createImageBitmap", decode);
  const layers = Array.from({ length: 100 }, (_, index) => layer(index));
  const images = new PreviewImageWindow(layers);
  await images.prepare(0);
  for (let i = 1; i < 100; i++) {
    await images.prepare(i);
    expect(images.get(layers[i - 1].blob)).toBeUndefined();
    expect(images.get(layers[i].blob)).toBeDefined();
    expect(decode.mock.calls.length - close.mock.calls.length).toBeLessThanOrEqual(3);
  }
  await images.prepare(2);
  expect(images.get(layers[2].blob)).toBeDefined();
  images.dispose();
  expect(close).toHaveBeenCalledTimes(decode.mock.calls.length);
});

it("closes late results after a session ends without populating the new cache", async () => {
  const bitmap = { close: vi.fn() };
  vi.stubGlobal("createImageBitmap", async () => bitmap);
  const entry = layer(0);
  const images = new PreviewImageWindow([entry]);
  const pending = images.prepare(0);
  images.dispose();
  await pending;
  expect(images.get(entry.blob)).toBeUndefined();
  expect(bitmap.close).toHaveBeenCalledOnce();
});

it("keeps static effects separate per clip and invalidates them on edit, cut and stop", async () => {
  const first = { close: vi.fn() } as unknown as ImageBitmap;
  const edited = { close: vi.fn() } as unknown as ImageBitmap;
  const other = { close: vi.fn() } as unknown as ImageBitmap;
  vi.stubGlobal("createImageBitmap", async () => ({ close: vi.fn() }));
  const entry = layer(0, new Blob(), 0, "A");
  const second = layer(1, entry.blob, 0, "B");
  const images = new PreviewImageWindow([entry, second]);
  await images.prepare(0);
  expect(images.retain("A", "sharp:10", first)).toBe(true);
  expect(images.processed("A", "sharp:10")).toBe(first);
  expect(images.processed("A", "sharp:50")).toBeUndefined();
  images.retain("A", "sharp:50", edited);
  expect(first.close).toHaveBeenCalledOnce();
  await images.prepare(1);
  expect(edited.close).toHaveBeenCalledOnce();
  expect(images.processed("B", "sharp:50")).toBeUndefined();
  images.retain("B", "sharp:50", other);
  images.dispose();
  expect(other.close).toHaveBeenCalledOnce();
  expect(images.retain("B", "late", other)).toBe(false);
});
