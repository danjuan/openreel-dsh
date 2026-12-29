import { createClip, type MediaItem } from "@openreel/core";
import { beforeEach, expect, it, vi } from "vitest";
import { extractCaptionAudio, extractCaptionBatch, planCaptionBatches } from "./caption-audio";
import { generateCaptions, matchesTask, validTask, type CaptionTask, type CaptionReview } from "./caption-batches";
import { captionBatchCount } from "./caption-limits";
import { captionText } from "./caption-script";
import { piEditorLocale, setPiEditorLocale } from "../pi/editor-copy-runtime";
import { TSPhrases } from "./opencc-ts.json";

vi.mock("./caption-audio", async original => ({
  ...await original<typeof import("./caption-audio")>(),
  extractCaptionAudio: vi.fn(),
  extractCaptionBatch: vi.fn(),
  planCaptionBatches: vi.fn(),
}));

const settings = { endpoint: "https://captions.example", version: "first" };
const reply = { cues: [{ text: "你好", startTime: 4, endTime: 5 }], srt: "\uFEFF1\r\n00:00:04,000 --> 00:00:05,000\r\n你好\r\n" };
const empty = { code: "openreel/caption-empty" };
const part = (start: number) => ({ start, audio: new Uint8Array([start]), pauses: [], hasSignal: () => true });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(planCaptionBatches).mockImplementation(async clip => {
    const duration = clip.outPoint - clip.inPoint;
    return Array.from({ length: captionBatchCount(duration) }, (_, i) =>
      ({ start: i * 298, end: Math.min(i * 298 + 300, duration) }));
  });
  vi.mocked(extractCaptionAudio).mockResolvedValue(new Uint8Array(10));
  vi.mocked(extractCaptionBatch).mockResolvedValue([part(0)]);
});

function fixture(seconds = 320) {
  const controller = new AbortController();
  const signal = controller.signal;
  const transcribe = vi.fn().mockResolvedValue(reply);
  const clip = { ...createClip("voice", "audio", 10, seconds), inPoint: 20, outPoint: 20 + seconds };
  const media = { id: clip.mediaId, type: "audio", blob: new Blob(["audio"]), metadata: { hasAudio: true } } as MediaItem;
  let saved: CaptionTask | undefined;
  const review: CaptionReview = {
    signal, clip, media, replaceCount: 0, keptCount: 0, language: "zh",
    isCurrent: vi.fn().mockResolvedValue(true), prepareDraft: vi.fn(), finish: vi.fn(),
    bridge: { signal, transcribe, settings: vi.fn(), configure: vi.fn() },
    persist: vi.fn(async task => { saved = structuredClone(task); }),
  };
  const run = (config = settings) => generateCaptions(review, config, review.language, saved, vi.fn());
  return { run, review, transcribe, controller, checkpoint: () => saved! };
}

it("uses simplified Chinese for both preview and SRT without changing timing or a user's file", async () => {
  const { run, transcribe } = fixture(30);
  const raw = { cues: [{ ...reply.cues[0], text: "歡迎來到視頻剪輯測試，乾隆。OpenReel" }],
    srt: reply.srt.replace("你好", "歡迎來到視頻剪輯測試，乾隆。OpenReel") };
  transcribe.mockResolvedValue(raw);
  const result = await run();
  const text = "欢迎来到视频剪辑测试，乾隆。OpenReel";
  expect(result.cues).toEqual([{ ...reply.cues[0], text }]);
  expect(result.srt).toBe(reply.srt.replace("你好", text));
  expect(raw.srt).toContain("視頻");
});

it("keeps auto conversion scoped to the Chinese interface and avoids kana and Hangul", () => {
  const locale = piEditorLocale();
  const raw = "視頻測試";
  try {
    setPiEditorLocale("zh-CN");
    expect(captionText("auto", raw)(raw)).toBe("视频测试");
    for (const suffix of ["こんにちは", "テスト", "자막"]) {
      expect(captionText("auto", raw + suffix)(raw)).toBe(raw);
    }
    expect(captionText("en", raw)(raw)).toBe(raw);
    setPiEditorLocale("en");
    expect(captionText("auto", raw)(raw)).toBe(raw);
    expect(captionText("zh", raw)(raw)).toBe("视频测试");
    expect(TSPhrases.split("|").every(entry => /^[\p{Script=Han}]+ /u.test(entry))).toBe(true);
  } finally {
    setPiEditorLocale(locale);
  }
});

it("preserves the original SRT and skips task storage for an uninterrupted five minutes", async () => {
  const { run, review, transcribe } = fixture(300);
  expect(await run()).toEqual({ ...reply, version: settings.version });
  expect(transcribe).toHaveBeenCalledTimes(1);
  expect(review.persist).not.toHaveBeenCalled();
  expect(review.prepareDraft).not.toHaveBeenCalled();
});

it("resumes at a pause inside a batch, keeps repetitions on their own clocks and never resends a completed part", async () => {
  const { run, review, transcribe, checkpoint } = fixture(65);
  review.intranetOnly = true;
  vi.mocked(extractCaptionBatch).mockResolvedValue([part(0), part(20), part(41)]);
  transcribe.mockResolvedValueOnce(reply).mockRejectedValueOnce({ code: "openreel/caption-http-500" });
  await expect(run()).rejects.toMatchObject({ code: "openreel/caption-http-500" });
  expect(checkpoint()).toMatchObject({ completed: [], partial: { nextStart: 20, cues: reply.cues } });
  expect(validTask(checkpoint())).toBe(true);
  expect(review.finish).not.toHaveBeenCalled();
  await expect(generateCaptions(review, settings, "zh", checkpoint(), vi.fn(), true))
    .rejects.toMatchObject({ code: "caption-progress" });
  expect(transcribe).toHaveBeenCalledTimes(2);
  review.clip = { ...review.clip, speed: 2, duration: 32.5 };
  const result = await run({ ...settings, version: "new" });
  expect(transcribe.mock.calls.map(args => [args[0], args[1][0], args[4]])).toEqual([
    ["first", 0, true], ["first", 20, true], ["new", 20, true], ["new", 41, true],
  ]);
  expect(result.cues).toEqual([2, 12, 22.5].map(startTime => ({ text: "你好", startTime, endTime: startTime + 0.5 })));
  expect(result.srt).toContain("00:00:45,000 --> 00:00:46,000");
  expect(checkpoint().completed).toHaveLength(1);
  expect(checkpoint().partial).toBeUndefined();
  const preview = await generateCaptions(review, settings, "zh", checkpoint(), vi.fn(), true);
  expect(preview.cues).toEqual(result.cues);
  expect(transcribe).toHaveBeenCalledTimes(4);
});

it("restores the second batch and applies its offset once, even after an empty part", async () => {
  const { run, transcribe, checkpoint } = fixture(360);
  vi.mocked(extractCaptionBatch).mockResolvedValueOnce([part(0)]).mockResolvedValue([part(0), part(20), part(40)]);
  transcribe.mockResolvedValueOnce(reply).mockRejectedValueOnce(empty).mockResolvedValueOnce(reply)
    .mockRejectedValueOnce({ code: "openreel/caption-timeout" });
  await expect(run()).rejects.toMatchObject({ code: "openreel/caption-timeout" });
  expect(checkpoint().completed).toHaveLength(1);
  expect(checkpoint().partial).toMatchObject({ nextStart: 40, cues: [{ startTime: 24 }] });
  expect((await run()).cues.map(c => c.startTime)).toEqual([4, 322, 342]);
  expect(transcribe).toHaveBeenCalledTimes(5);
});

it("splits a grouped service response on its own audio clock before applying batch and playback offsets", async () => {
  const { run, review, transcribe, checkpoint } = fixture(360);
  review.clip = { ...review.clip, speed: 2, duration: 180 };
  vi.mocked(extractCaptionBatch).mockResolvedValueOnce([part(0)])
    .mockResolvedValueOnce([part(0), { ...part(20), pauses: [{ start: 4, end: 5 }] }]);
  transcribe.mockResolvedValueOnce(reply).mockRejectedValueOnce(empty)
    .mockResolvedValueOnce({ cues: [{ text: "再见。再见。", startTime: 2, endTime: 7 }] });
  const result = await run();
  expect(result.cues.map(c => [c.startTime, c.endTime])).toEqual([[2, 2.5], [160, 161.05], [161.45, 162.5]]);
  expect(checkpoint().completed[1].map(c => c.text)).toEqual(["再见。", "再见。"]);
  expect(result.srt).toContain("00:05:22,900 --> 00:05:25,000");
  expect(await run()).toEqual(result);
  expect(transcribe).toHaveBeenCalledTimes(3);
});

it("rejects damaged or changed part boundaries before sending any more audio", async () => {
  const { run, transcribe, checkpoint } = fixture(60);
  vi.mocked(extractCaptionBatch).mockResolvedValue([part(0), part(20), part(40)]);
  transcribe.mockResolvedValueOnce(reply).mockRejectedValueOnce({ code: "openreel/caption-timeout" });
  await expect(run()).rejects.toMatchObject({ code: "openreel/caption-timeout" });
  const task = checkpoint();
  for (const nextStart of [NaN, 0, 3, 60]) {
    expect(validTask({ ...task, partial: { nextStart, cues: reply.cues } })).toBe(false);
  }
  task.partial!.nextStart = 21;
  await expect(run()).rejects.toMatchObject({ code: "caption-progress" });
  expect(transcribe).toHaveBeenCalledTimes(2);
});

it("checks cancellation within a batch without overwriting its last checkpoint", async () => {
  const { run, controller, transcribe, checkpoint } = fixture(60);
  vi.mocked(extractCaptionBatch).mockResolvedValue([part(0), part(20), part(40)]);
  transcribe.mockResolvedValueOnce(reply).mockImplementationOnce(async () => { controller.abort(); return reply; });
  await expect(run()).rejects.toMatchObject({ name: "AbortError" });
  expect(transcribe).toHaveBeenCalledTimes(2);
  expect(checkpoint()).toMatchObject({ completed: [], partial: { nextStart: 20, cues: reply.cues } });
});

it("resumes an hour at batch 10 from persisted boundaries using the new settings version", async () => {
  const { run, review, transcribe, checkpoint } = fixture(3600);
  for (let i = 0; i < 9; i++) transcribe.mockResolvedValueOnce(reply);
  transcribe.mockRejectedValueOnce({ code: "openreel/caption-timeout" });
  await expect(run()).rejects.toMatchObject({ code: "openreel/caption-timeout" });
  expect(checkpoint().completed).toHaveLength(9);
  expect(checkpoint().batches).toHaveLength(13);
  expect(validTask(checkpoint())).toBe(true);
  expect(review.finish).not.toHaveBeenCalled();
  transcribe.mockClear();
  vi.mocked(extractCaptionBatch).mockClear();
  const merged = await run({ ...settings, version: "restarted" });
  expect(merged.cues).toHaveLength(13);
  expect(merged.version).toBe("restarted");
  expect(transcribe).toHaveBeenCalledTimes(4);
  expect(transcribe.mock.calls.every(call => call[0] === "restarted")).toBe(true);
  expect(vi.mocked(extractCaptionBatch).mock.calls.map(call => call[3])).toEqual(checkpoint().batches.slice(9));
  expect(planCaptionBatches).toHaveBeenCalledTimes(1);
  expect(await run()).toEqual({ ...merged, version: "first" });
  expect(transcribe).toHaveBeenCalledTimes(4);
});

it("maps cached trimmed-source cues at a new constant speed, keeping the SRT in source time", async () => {
  const { review, run, transcribe, checkpoint } = fixture();
  await run();
  const { clip, media } = review;
  review.clip = { ...clip, startTime: 10, speed: 1.25, duration: 256 };
  const result = await run();
  expect(result.cues[1].startTime + 10).toBeCloseTo(251.6);
  expect(result.cues[1].endTime + 10).toBeCloseTo(252.4);
  expect(result.srt).toContain("00:05:02,000 --> 00:05:03,000");
  expect(transcribe).toHaveBeenCalledTimes(2);
  const task = checkpoint();
  expect(matchesTask(task, clip, media, "en", settings.endpoint)).toBe(false);
  expect(matchesTask(task, clip, media, "zh", "https://other.example")).toBe(false);
  expect(matchesTask(task, clip, { ...media, sourceRevision: "new" }, "zh", settings.endpoint)).toBe(false);
  for (const change of [{ id: "other" }, { inPoint: 10 }, { outPoint: 310 }, { audioTrackIndex: 1 }]) {
    expect(matchesTask(task, { ...clip, ...change }, media, "zh", settings.endpoint)).toBe(false);
  }
  review.media = { ...media, sourceRevision: "new" };
  await run();
  expect(transcribe).toHaveBeenCalledTimes(4);
});

it("keeps silent batches without compressing time and does not offer an empty replacement", async () => {
  const partial = fixture();
  partial.transcribe.mockRejectedValueOnce(empty);
  expect((await partial.run()).cues).toEqual([{ text: "你好", startTime: 302, endTime: 303 }]);
  expect(partial.checkpoint().completed[0]).toEqual([]);
  const silent = fixture();
  silent.transcribe.mockRejectedValue(empty);
  await expect(silent.run()).rejects.toMatchObject({ code: "caption-empty" });
  expect(silent.checkpoint()).toBeUndefined();
  expect(silent.review.finish).not.toHaveBeenCalled();
});

it("ignores service hallucinations that fall entirely within a silent interval", async () => {
  const { run, checkpoint } = fixture();
  vi.mocked(extractCaptionBatch).mockResolvedValueOnce([{ ...part(0), hasSignal: () => false }]);
  expect((await run()).cues).toEqual([{ text: "你好", startTime: 302, endTime: 303 }]);
  expect(checkpoint().completed[0]).toEqual([]);
});

it("ignores interrupted responses, aborts before the next request and preserves the previous batch", async () => {
  const { run, controller, transcribe, checkpoint } = fixture(910);
  transcribe.mockResolvedValueOnce(reply).mockImplementationOnce(async () => { controller.abort(); return reply; });
  await expect(run()).rejects.toMatchObject({ name: "AbortError" });
  expect(transcribe).toHaveBeenCalledTimes(2);
  expect(checkpoint().completed).toHaveLength(1);
});

it("stops before sending audio if local backup or checkpoint storage fails", async () => {
  const { run, review, transcribe } = fixture();
  vi.mocked(review.prepareDraft).mockRejectedValueOnce(new Error("backup"));
  await expect(run()).rejects.toThrow("backup");
  expect(planCaptionBatches).not.toHaveBeenCalled();
  vi.mocked(review.persist).mockRejectedValueOnce(new Error("quota"));
  await expect(run()).rejects.toThrow("quota");
  expect(transcribe).not.toHaveBeenCalled();
});

it("rejects corrupt boundaries and out-of-range persisted cues", async () => {
  const { run, checkpoint, transcribe } = fixture();
  await run();
  const task = checkpoint();
  task.completed[0][0].endTime = 310;
  expect(validTask(task)).toBe(false);
  task.completed.length = 0;
  task.batches[1].start = 297;
  await expect(run()).rejects.toMatchObject({ code: "caption-progress" });
  expect(transcribe).toHaveBeenCalledTimes(2);
});
