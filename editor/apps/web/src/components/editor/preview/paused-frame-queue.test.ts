import { afterEach, expect, it, vi } from "vitest";
import { createPausedFrameQueue } from "./paused-frame-queue";

afterEach(() => { vi.useRealTimers(); });

it("commits a paused seek when pointer-up needs no replacement frame", async () => {
  const queue = createPausedFrameQueue();
  const published: number[] = [];
  queue.request(async current => {
    await Promise.resolve();
    if (current()) published.push(24);
  });
  await Promise.resolve();
  expect(published).toEqual([24]);
});

it("keeps only the latest seek or edit while a frame is decoding", async () => {
  const queue = createPausedFrameQueue();
  const events: string[] = [];
  queue.request(async current => {
    events.push("start");
    await Promise.resolve();
    if (current()) events.push("stale");
    events.push("finish");
  });
  queue.request(async () => { events.push("superseded"); });
  queue.request(async () => { events.push("latest"); });
  expect(events).toEqual(["start"]);
  await vi.waitFor(() => expect(events).toEqual(["start", "finish", "latest"]));
});

it("cancels delayed edits and in-flight frames when playback starts or the preview unmounts", async () => {
  vi.useFakeTimers();
  const queue = createPausedFrameQueue();
  const publish = vi.fn();
  queue.request(async current => {
    await Promise.resolve();
    if (current()) publish();
  });
  queue.request(publish, 150);
  queue.cancel();
  await vi.advanceTimersByTimeAsync(200);
  expect(publish).not.toHaveBeenCalled();
  queue.request(publish);
  expect(publish).toHaveBeenCalledTimes(1);
});
