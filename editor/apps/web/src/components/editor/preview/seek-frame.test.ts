import { afterEach, it, expect, vi } from "vitest";
import { seekFrame } from "./seek-frame";

afterEach(() => { vi.useRealTimers(); });

function mockVideo() {
  const video = document.createElement("video");
  Object.defineProperty(video, "readyState", { value: 2 });
  video.requestVideoFrameCallback = vi.fn(() => 17);
  video.cancelVideoFrameCallback = vi.fn();
  return video;
}

it("completes a paused seek without waiting for a video callback after seeked", async () => {
  vi.useFakeTimers();
  const video = mockVideo();
  const done = seekFrame(video, 2, () => false);
  video.dispatchEvent(new Event("seeked"));
  await vi.advanceTimersByTimeAsync(30);
  expect(video.cancelVideoFrameCallback).toHaveBeenCalledWith(17);
  expect(await done).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it("rejects superseded or still-seeking frames including at timeout", async () => {
  vi.useFakeTimers();
  const video = mockVideo();
  let stale = false;
  const done = seekFrame(video, 2, () => stale);
  stale = true;
  video.dispatchEvent(new Event("seeked"));
  expect(await done).toBe(false);
  Object.defineProperty(video, "seeking", { value: true });
  const pending = seekFrame(video, 5, () => false);
  await vi.advanceTimersByTimeAsync(500);
  expect(await pending).toBe(false);
});
