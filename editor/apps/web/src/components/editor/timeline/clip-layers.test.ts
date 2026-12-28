import { expect, it } from "vitest";
import { clipLayers } from "./clip-layers";

const cuts = (duration: number, count: number) =>
  Array.from({ length: count }, (_, i) => ({ id: String(i), startTime: i * duration, duration }));

it("covers upcoming cuts, retires distant ones, and avoids oversized canvases", () => {
  const tracks = [{ clips: cuts(1.5, 100) }];
  const first = clipLayers(tracks, 50, 0, 1260);
  expect(first.has("30")).toBe(true);
  expect(first.has("90")).toBe(false);
  const later = clipLayers(tracks, 50, 4000, 1260);
  expect(later.has("30")).toBe(false);
  expect(later.has("60")).toBe(true);
  expect(clipLayers(tracks, 1000, 0, 1260).size).toBe(0);
});

it("bounds layer count and area across all lanes", () => {
  expect(clipLayers([{ clips: cuts(0.1, 1000) }], 4, 0, 2000).size).toBe(128);
  const wide = cuts(10, 30).map(clip => ({ clips: [{ ...clip, startTime: 0 }] }));
  expect(clipLayers(wide, 100, 0, 2000).size).toBe(16);
});
