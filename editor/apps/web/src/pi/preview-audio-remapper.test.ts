import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PreviewAudioRemapper } from "./preview-audio-remapper";
import type { PcmWindow } from "@openreel/core/audio/clip-audio-time";

const create = vi.hoisted(() => vi.fn());
vi.mock("./preview-audio.worker?worker&inline", () => ({ default: create }));

const job: PcmWindow = {
  clip: { id: "audio", inPoint: 0, outPoint: 8, reversed: true },
  offset: 2, frames: 8000, rate: 8000, sourceOrigin: 0,
  sourceRate: 8000, sourceLength: 64000, firstSample: 0,
  channels: [new Float32Array(64000)],
};

function fakeWorker() {
  return { postMessage: vi.fn(), terminate: vi.fn(), onmessage: (_event: { data: unknown }) => {} };
}

beforeEach(() => {
  create.mockReset();
  vi.stubGlobal("Worker", class {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("reuses the worker, transfers private windows and releases it on disposal", async () => {
  const engine = new PreviewAudioRemapper();
  const worker = fakeWorker();
  create.mockReturnValue(worker);
  for (let i = 0; i < 2; i++) {
    const result = engine.run(job, new AbortController().signal);
    const [request, transfer] = worker.postMessage.mock.calls[i];
    expect(transfer[0]).toBe(request.channels[0].buffer);
    expect(transfer[0]).not.toBe(job.channels[0].buffer);
    const data = [new Float32Array(job.frames)];
    worker.onmessage({ data });
    expect(await result).toBe(data);
  }
  expect(create).toHaveBeenCalledTimes(1);
  engine.dispose();
  expect(worker.terminate).toHaveBeenCalledTimes(1);
});

it("aborts pending work without falling back and ignores late replies", async () => {
  const engine = new PreviewAudioRemapper();
  const worker = fakeWorker();
  create.mockReturnValue(worker);
  const controller = new AbortController();
  const result = engine.run(job, controller.signal);
  const late = worker.onmessage;
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  expect(worker.terminate).toHaveBeenCalledTimes(1);
  const next = engine.run(job, new AbortController().signal);
  late({ data: [new Float32Array(job.frames)] });
  engine.dispose();
  await expect(next).rejects.toMatchObject({ name: "AbortError" });
});

it("falls back after a blocked constructor or a timeout without retrying every clip", async () => {
  vi.useFakeTimers();
  const signal = new AbortController().signal;
  create.mockImplementationOnce(() => { throw new Error("Worker blocked"); });
  expect(await new PreviewAudioRemapper().run(job, signal)).toBeNull();
  const engine = new PreviewAudioRemapper();
  const worker = fakeWorker();
  create.mockReturnValue(worker);
  const result = engine.run(job, signal);
  await vi.advanceTimersByTimeAsync(1001);
  expect(await result).toBeNull();
  expect(worker.terminate).toHaveBeenCalledTimes(1);
  expect(await engine.run(job, signal)).toBeNull();
  expect(create).toHaveBeenCalledTimes(2);
});
