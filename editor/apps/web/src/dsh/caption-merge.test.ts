import { expect, it } from "vitest";
import { mergeCaptionBatches } from "./caption-merge";

const cue = (text: string, startTime: number, endTime: number) => ({ text, startTime, endTime });
type Cue = ReturnType<typeof cue>;

function merge(a: Cue[], b: Cue[]) {
  return mergeCaptionBatches([
    { start: 0, end: 300, cues: a },
    { start: 298, end: 598, cues: b },
  ]);
}

it("converts each request to trimmed-source seconds and exports a single ordered SRT", () => {
  const batches = [
    { start: 0, end: 298.375, cues: [cue("第一段", 0, 1)] },
    { start: 296.375, end: 596.375, cues: [cue("下一句", 10, 12), cue("第二段", 5.625, 6.625)] },
    { start: 594.375, end: 610.42198, cues: [cue("结尾", 15.625, 16.047)] },
  ];
  const before = structuredClone(batches);
  const { cues, srt } = mergeCaptionBatches(batches);
  expect(cues).toEqual([
    cue("第一段", 0, 1), cue("第二段", 302, 303), cue("下一句", 306.375, 308.375), cue("结尾", 610, 610.42198),
  ]);
  expect(srt).toBe([
    "1\n00:00:00,000 --> 00:00:01,000\n第一段",
    "2\n00:05:02,000 --> 00:05:03,000\n第二段",
    "3\n00:05:06,375 --> 00:05:08,375\n下一句",
    "4\n00:10:10,000 --> 00:10:10,422\n结尾",
  ].join("\n\n"));
  expect(batches).toEqual(before);
});

it("matches punctuation, capitalization, line wrapping and tiny timing shifts only across batches", () => {
  const a = [cue("开始", 296, 297), cue("你好，\nWorld！", 298.125, 299.5)];
  const b = [cue("你好 world", 0.25, 1.625), cue("结束", 1.75, 3)];
  const before = structuredClone([a, b]);
  expect(merge(a, b).cues).toEqual([
    a[0], cue("你好，\nWorld！", 298.125, 299.625), cue("结束", 299.75, 301),
  ]);
  expect([a, b]).toEqual(before);
});

it("keeps successive repetitions and distinct dialogue even inside the shared two seconds", () => {
  expect(merge(
    [cue("好", 297, 298), cue("好", 298, 298.5), cue("好", 298.5, 299)],
    [cue("好", 0.5, 1), cue("好", 0.99, 1.5), cue("好", 1.5, 2)],
  ).cues).toEqual([
    cue("好", 297, 298), cue("好", 298, 298.5), cue("好", 298.5, 299),
    cue("好", 298.99, 299.5), cue("好", 299.5, 300),
  ]);
  expect(merge([cue("the", 298, 300)], [cue("there", 0, 2)]).cues)
    .toEqual([cue("the", 298, 300), cue("there", 298, 300)]);
  expect(merge([cue("人来了", 298, 300)], [cue("了不起", 0, 2)]).cues)
    .toEqual([cue("人来了", 298, 300), cue("了不起", 298, 300)]);
});

it("reconciles either direction of one-to-many segmentation without deleting actual repetitions", () => {
  const split = [cue("等等", 298, 299), cue("等等", 299, 300)];
  const whole = [cue("等等，等等！", 298, 300)];
  expect(merge(split, [cue("等等，等等！", 0, 2)]).cues).toEqual(split);
  expect(merge(whole, [cue("等等", 0, 1), cue("等等", 1, 2)]).cues).toEqual(split);
  expect(merge(split, [cue("等等", 0, 2)]).cues).toEqual(split);
});

it("retains the complete line when one side has only part of it", () => {
  expect(merge([cue("欢迎回来，朋友们！", 297, 300)], [cue("朋友们", 0, 2)]).cues)
    .toEqual([cue("欢迎回来，朋友们！", 297, 300)]);
  expect(merge([cue("欢迎回来", 298, 300)], [cue("欢迎回来，朋友们！", 0, 4)]).cues)
    .toEqual([cue("欢迎回来，朋友们！", 298, 302)]);
});

it("splices partially overlapping sentences while retaining original punctuation and spacing", () => {
  expect(merge([cue("大家好，欢迎来到", 296, 300)], [cue("欢迎来到这里。", 0, 5)]).cues)
    .toEqual([cue("大家好，欢迎来到这里。", 296, 303)]);
  expect(merge([cue("Let's go to the", 296, 300)], [cue("go to the beach!", 0, 4)]).cues)
    .toEqual([cue("Let's go to the beach!", 296, 302)]);
});

it("skips silent windows without compressing time or carrying text into the next boundary", () => {
  expect(merge([], [])).toEqual({ cues: [], srt: "" });
  expect(mergeCaptionBatches([
    { start: 0, end: 300, cues: [cue("好", 299, 300)] },
    { start: 298, end: 598, cues: [] },
    { start: 596, end: 610, cues: [cue("好", 0, 1)] },
  ]).cues).toEqual([cue("好", 299, 300), cue("好", 596, 597)]);
});
