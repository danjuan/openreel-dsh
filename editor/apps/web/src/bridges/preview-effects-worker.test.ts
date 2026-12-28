import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Effect } from "@openreel/core";
import { PreviewEffectsWorker } from "./preview-effects-worker";
import type { EffectsJob } from "./preview-effects.worker";
import { PreviewKeySharpen } from "./preview-key-sharpen";

const effects: Effect[] = [
  { id: "green", type: "chromaKey", params: { tolerance: .3 }, enabled: true },
  { id: "sharp", type: "sharpen", params: { amount: 45 }, enabled: true },
];
const bitmap = (width = 1920, height = 1080) =>
  ({ width, height, close: vi.fn() }) as unknown as ImageBitmap;

function setup() {
  const worker = {
    postMessage: vi.fn<[EffectsJob, ImageBitmap[]], void>(),
    terminate: vi.fn(),
    onmessage: (_event: { data: { id: number; image: ImageBitmap | null; backend?: string } }) => {},
    onerror: (_event: { preventDefault: () => void }) => {},
  };
  const spawn = vi.fn(() => worker as unknown as Worker);
  const pool = new PreviewEffectsWorker(spawn);
  return { worker, spawn, pool };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("Worker", class {});
  vi.stubGlobal("createImageBitmap", vi.fn(async () => bitmap()));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("transfers one snapshot per stack and matches layers, leaving caller-owned bitmaps valid", async () => {
  const { spawn, worker, pool } = setup();
  const a = bitmap();
  const first = pool.process(a, effects);
  const second = pool.process(bitmap(), effects);
  await vi.advanceTimersByTimeAsync(0);
  expect(spawn).toHaveBeenCalledOnce();
  expect(worker.postMessage).toHaveBeenCalledTimes(2);
  const [[job, transfer], [other]] = worker.postMessage.mock.calls;
  expect(job.effects).toEqual(effects);
  expect(transfer).toEqual([job.image]);
  expect(job.image).not.toBe(a);
  const result1 = bitmap();
  const result2 = bitmap();
  worker.onmessage({ data: { id: other.id, image: result2 } });
  worker.onmessage({ data: { id: job.id, image: result1 } });
  expect(await first).toBe(result1);
  expect(await second).toBe(result2);
  expect(a.close).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  pool.dispose();
});

it("avoids transfer for small frames, shader stacks and browsers without workers or WebGL", () => {
  const { pool, spawn } = setup();
  expect(pool.process(bitmap(320, 180), effects)).toBeNull();
  expect(pool.process(bitmap(), [...effects, { ...effects[0], type: "shader" }])).toBeNull();
  vi.stubGlobal("Worker", undefined);
  expect(pool.process(bitmap(), effects)).toBeNull();
  expect(spawn).not.toHaveBeenCalled();
});

it.each(["CSP", "no Worker", "no snapshot"])("uses the retained canvas directly under %s", async mode => {
  const { pool, spawn } = setup();
  if (mode === "CSP") spawn.mockImplementation(() => { throw new DOMException("blocked"); });
  if (mode === "no Worker") vi.stubGlobal("Worker", undefined);
  if (mode === "no snapshot") vi.stubGlobal("createImageBitmap", undefined);
  const a = bitmap();
  const b = bitmap();
  const draw = vi.spyOn(PreviewKeySharpen.prototype, "renderBitmap")
    .mockReturnValueOnce(a).mockReturnValueOnce(b);
  const dispose = vi.spyOn(PreviewKeySharpen.prototype, "dispose");
  const source = new OffscreenCanvas(1920, 1080);
  const layers = [pool.process(source, effects), pool.process(source, effects)];
  expect(draw).toHaveBeenCalledWith(source, effects);
  expect(await Promise.all(layers)).toEqual([a, b]);
  expect(spawn).toHaveBeenCalledTimes(mode === "CSP" ? 1 : 0);
  if (mode !== "no snapshot") expect(createImageBitmap).not.toHaveBeenCalled();
  pool.dispose();
  expect(dispose).toHaveBeenCalledOnce();
  expect(a.close).not.toHaveBeenCalled();
  expect(b.close).not.toHaveBeenCalled();
});

it("recovers an interrupted worker's layers but never re-renders cancelled or excess jobs", async () => {
  const { pool, worker } = setup();
  const draw = vi.spyOn(PreviewKeySharpen.prototype, "renderBitmap").mockImplementation(() => bitmap());
  const sources = [bitmap(), bitmap(), bitmap()];
  const jobs = sources.map(source => pool.process(source, effects));
  expect(pool.process(bitmap(), effects)).toBeNull();
  await vi.advanceTimersByTimeAsync(0);
  expect(draw).not.toHaveBeenCalled();
  worker.onerror({ preventDefault: vi.fn() });
  expect((await Promise.all(jobs)).every(Boolean)).toBe(true);
  expect(draw.mock.calls.map(([source]) => source)).toEqual(sources);
  expect(vi.getTimerCount()).toBe(0);
  pool.dispose();
  const cancelled = pool.process(bitmap(), effects);
  pool.dispose();
  expect(await cancelled).toBeNull();
  expect(draw).toHaveBeenCalledTimes(3);
});

it("closes invalid GPU output and leaves the source usable for CPU fallback", () => {
  const gpu = new PreviewKeySharpen();
  const source = bitmap();
  const invalid = bitmap(640, 360);
  const canvas = new OffscreenCanvas(1920, 1080);
  vi.spyOn(canvas, "transferToImageBitmap").mockReturnValue(invalid);
  vi.spyOn(gpu, "render").mockReturnValueOnce(canvas);
  expect(gpu.renderBitmap(source, effects)).toBeNull();
  expect(invalid.close).toHaveBeenCalledOnce();
  expect(source.close).not.toHaveBeenCalled();
  expect(gpu.renderBitmap(source, effects)).toBeNull();
});

it("bounds outstanding copies, resolves timed-out layers and closes late results", async () => {
  const { pool, worker } = setup();
  const jobs = [0, 1, 2].map(() => pool.process(bitmap(), effects));
  expect(pool.process(bitmap(), effects)).toBeNull();
  await vi.advanceTimersByTimeAsync(3001);
  expect(await Promise.all(jobs)).toEqual([null, null, null]);
  expect(worker.postMessage).toHaveBeenCalledTimes(3);
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(pool.process(bitmap(), effects)).toBeNull();
  const late = bitmap();
  worker.onmessage({ data: { id: 1, image: late } });
  expect(late.close).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("falls back when CSP denies startup or an active worker fails", async () => {
  const { pool, worker, spawn } = setup();
  spawn.mockImplementationOnce(() => { throw new DOMException("CSP"); });
  expect(pool.process(bitmap(), effects)).toBeNull();
  expect(pool.process(bitmap(), effects)).toBeNull();
  expect(spawn).toHaveBeenCalledOnce();
  pool.dispose();
  const job = pool.process(bitmap(), effects);
  await vi.advanceTimersByTimeAsync(0);
  worker.onerror({ preventDefault: vi.fn() });
  expect(await job).toBeNull();
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("closes untransferred copies on disposal or failed postMessage", async () => {
  const { pool, worker } = setup();
  const copy = bitmap();
  const next = bitmap();
  vi.mocked(createImageBitmap).mockResolvedValueOnce(copy).mockResolvedValueOnce(next);
  const pending = pool.process(bitmap(), effects);
  pool.dispose();
  expect(await pending).toBeNull();
  await vi.advanceTimersByTimeAsync(0);
  expect(worker.postMessage).not.toHaveBeenCalled();
  expect(copy.close).toHaveBeenCalledOnce();
  worker.postMessage.mockImplementationOnce(() => { throw new DOMException("DataCloneError"); });
  expect(await pool.process(bitmap(), effects)).toBeNull();
  expect(next.close).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("falls back immediately if the browser cannot take a snapshot", async () => {
  const { pool, worker } = setup();
  vi.mocked(createImageBitmap).mockImplementationOnce(() => { throw new DOMException("InvalidStateError"); });
  expect(await pool.process(bitmap(), effects)).toBeNull();
  vi.mocked(createImageBitmap).mockRejectedValueOnce(new DOMException("closed"));
  expect(await pool.process(bitmap(), effects)).toBeNull();
  expect(worker.postMessage).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  pool.dispose();
});

it("uses the retained source while a warm GPU worker is silent and rejoins after the late reply", async () => {
  const { pool, worker } = setup();
  const local = vi.spyOn(PreviewKeySharpen.prototype, "renderBitmap").mockImplementation(() => bitmap());
  const warm = pool.process(bitmap(), effects);
  await vi.advanceTimersByTimeAsync(0);
  const gpu = bitmap();
  worker.onmessage({ data: { id: 1, image: gpu, backend: "webgl2" } });
  expect(await warm).toBe(gpu);
  const source = bitmap();
  const slow = pool.process(source, effects);
  await vi.advanceTimersByTimeAsync(11);
  expect(local).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(await slow).toBe(local.mock.results[0].value);
  expect(local).toHaveBeenCalledWith(source, effects);
  expect(await pool.process(bitmap(), effects)).toBe(local.mock.results[1].value);
  expect(worker.postMessage).toHaveBeenCalledTimes(2);
  const late = bitmap();
  worker.onmessage({ data: { id: 2, image: late } });
  expect(late.close).toHaveBeenCalledOnce();
  expect(source.close).not.toHaveBeenCalled();
  const resumed = pool.process(bitmap(), effects);
  await vi.advanceTimersByTimeAsync(0);
  worker.onmessage({ data: { id: 3, image: gpu } });
  expect(await resumed).toBe(gpu);
  expect(local).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
  pool.dispose();
});

it("terminates a silent worker without redrawing rescued frames or leaking cancellation into the next session", async () => {
  const { pool, worker } = setup();
  const draw = vi.spyOn(PreviewKeySharpen.prototype, "renderBitmap").mockImplementation(() => bitmap());
  const batch = [pool.process(bitmap(), effects), pool.process(bitmap(), effects)];
  await vi.advanceTimersByTimeAsync(250);
  expect((await Promise.all(batch)).every(Boolean)).toBe(true);
  await vi.advanceTimersByTimeAsync(2750);
  expect(draw).toHaveBeenCalledTimes(2);
  expect(worker.terminate).toHaveBeenCalledOnce();
  pool.dispose();
  const restarted = pool.process(bitmap(), effects);
  await vi.advanceTimersByTimeAsync(0);
  expect(worker.postMessage).toHaveBeenCalledTimes(3);
  pool.dispose();
  expect(await restarted).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});
