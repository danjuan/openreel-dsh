import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Effect } from "@openreel/core";
import { PreviewEffectsWorker } from "./preview-effects-worker";
import type { EffectsJob } from "./preview-effects.worker";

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
    onmessage: (_event: { data: { id: number; image: ImageBitmap | null } }) => {},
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

it("avoids transfer for small frames, shader stacks and unsupported workers", () => {
  const { pool, spawn } = setup();
  expect(pool.process(bitmap(320, 180), effects)).toBeNull();
  expect(pool.process(bitmap(), [...effects, { ...effects[0], type: "shader" }])).toBeNull();
  vi.stubGlobal("Worker", undefined);
  expect(pool.process(bitmap(), effects)).toBeNull();
  expect(spawn).not.toHaveBeenCalled();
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
