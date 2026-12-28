import { afterEach, expect, it, vi } from "vitest";
import { audioWorkSlice } from "./audio-work";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("shares a bounded work budget, and stops an obsolete render while yielding", async () => {
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  const controller = new AbortController();
  const resume = vi.fn(async () => controller.abort());
  vi.stubGlobal("scheduler", { yield: resume });
  const check = audioWorkSlice(controller.signal);
  now.mockReturnValue(1);
  expect(check()).toBeUndefined();
  now.mockReturnValue(4);
  await expect(check()).rejects.toMatchObject({ name: "AbortError" });
  expect(resume).toHaveBeenCalledTimes(1);
});

it("uses a real timer task without scheduler.yield and resets its budget on resumption", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("scheduler", undefined);
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  const check = audioWorkSlice();
  now.mockReturnValue(8);
  const wait = check();
  expect(vi.getTimerCount()).toBe(1);
  await vi.runAllTimersAsync();
  await wait;
  expect(check()).toBeUndefined();
});
