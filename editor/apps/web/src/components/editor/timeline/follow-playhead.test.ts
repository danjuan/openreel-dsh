import { expect, it } from "vitest";
import { followPlayhead } from "./follow-playhead";

it("pages before crossing the visible track edge and keeps the cursor visible on a narrow timeline", () => {
  expect(followPlayhead(1100, 0, 1260, 7500)).toBe(0);
  expect(followPlayhead(1110, 0, 1260, 7500)).toBe(959);
  expect(followPlayhead(80, 0, 100, 700)).toBe(55);
  expect(followPlayhead(80, 55, 100, 700)).toBe(55);
});

it("handles reverse seeks, the last page, and layouts still being measured", () => {
  expect(followPlayhead(64, 700, 1000, 3000)).toBe(0);
  expect(followPlayhead(2990, 2000, 1000, 3000)).toBe(2000);
  expect(followPlayhead(920, 0, 1000, 950)).toBe(0);
  expect(followPlayhead(130, 20, 0, 800)).toBe(20);
});
