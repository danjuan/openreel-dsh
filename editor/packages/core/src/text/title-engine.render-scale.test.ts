import { afterEach, describe, expect, it, vi } from "vitest";
import { fillTitleText, TitleEngine } from "./title-engine";
import { DEFAULT_TEXT_STYLE } from "./types";

describe("TitleEngine render scale", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["left", "underline", 100, 34.36],
    ["center", "line-through", 60, 19],
    ["right", "overline", 20, 3],
  ] as const)("renders a %s aligned %s with the glyphs", (textAlign, textDecoration, x, y) => {
    const fillRect = vi.fn();
    const ctx = { textAlign, fillText:vi.fn(), fillRect, measureText:() => ({width:80}) } as unknown as CanvasRenderingContext2D;
    const style = { ...DEFAULT_TEXT_STYLE, fontSize:32, textDecoration };
    fillTitleText(ctx, "Abc", 100, 20, style);
    expect(ctx.fillText).toHaveBeenCalledWith("Abc",100,20);
    expect(fillRect).toHaveBeenCalledWith(x,y,80,2);
    fillTitleText(ctx, "Abc", 100, 20, { ...style, textDecoration:"none" });
    expect(fillRect).toHaveBeenCalledTimes(1);
  });

  it("scales project-space text pixels for a smaller output canvas", () => {
    const scale = vi.fn();
    const ctx = {
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      scale,
      measureText: vi.fn(() => ({ width: 200 })),
      fillRect: vi.fn(),
      strokeText: vi.fn(),
      fillText: vi.fn(),
      font: "",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 0,
      textAlign: "center",
      textBaseline: "middle",
      globalAlpha: 1,
      shadowColor: "transparent",
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      letterSpacing: "0px",
    };

    class MockOffscreenCanvas {
      constructor(
        readonly width: number,
        readonly height: number,
      ) {}

      getContext() {
        return ctx;
      }
    }

    vi.stubGlobal("OffscreenCanvas", MockOffscreenCanvas);

    const engine = new TitleEngine();
    const clip = engine.createTextClip({
      trackId: "text-track",
      startTime: 0,
      text: "Scaled title",
      style: {
        fontSize: 96,
        strokeWidth: 4,
        letterSpacing: 8,
      },
    });

    const result = engine.renderText(clip, 540, 960, 0, {
      x: 540 / 1080,
      y: 960 / 1920,
    });

    expect(result).toMatchObject({ width: 540, height: 960 });
    expect(scale).toHaveBeenCalledWith(0.5, 0.5);
    expect(ctx.font).toBe('normal bold 96px "Inter"');
    expect(ctx.lineWidth).toBe(4);
    expect(ctx.letterSpacing).toBe("8px");
  });
});
