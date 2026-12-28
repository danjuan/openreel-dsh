import { beforeEach, expect, it, vi } from "vitest";
import type { Project } from "@openreel/core";
import { PiPreviewAudio } from "./pi-preview-audio";

const renderAudio = vi.hoisted(() => vi.fn());
vi.mock("@openreel/core", () => ({
  getAudioEngine: () => ({ isInitialized: () => true, renderAudio }),
}));
vi.mock("../components/editor/timeline/track-overview", () => ({
  trackOverview: () => ({ audio: true }),
}));

const project = {
  id: "project",
  timeline: { tracks: [{ id: "a", clips: [{ startTime: 0, duration: 15 }] }] },
} as unknown as Project;

beforeEach(() => {
  renderAudio.mockReset().mockResolvedValue({ buffer: {} });
});

it("cancels stale mixes on seek, drops intermediate requests and publishes only the final window", async () => {
  let finish!: () => void;
  renderAudio.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ buffer: {} });
  }));
  const audio = new PiPreviewAudio(project);
  const first = audio.prime(0);
  const intermediate = audio.prime(5);
  const final = audio.prime(11);
  expect(renderAudio.mock.calls[0][3].aborted).toBe(true);
  finish();
  await Promise.all([first, intermediate, final]);
  expect(audio.schedules(11).map(item => item.startTime)).toEqual([10]);
  expect(renderAudio.mock.calls.map(args => args[1])).toEqual([0, 10]);
});

it("shares a pending window and cancels any queued work on disposal", async () => {
  const audio = new PiPreviewAudio(project);
  await Promise.all([audio.prime(0), audio.prime(2)]);
  expect(renderAudio).toHaveBeenCalledTimes(1);
  audio.schedules(2);
  const pending = audio.prime(10);
  audio.dispose();
  await pending;
  expect(renderAudio.mock.calls.map(args => args[1])).toEqual([0, 5]);
  expect(renderAudio.mock.calls[1][3].aborted).toBe(true);
});
