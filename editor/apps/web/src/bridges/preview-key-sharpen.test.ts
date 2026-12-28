import { describe, it, expect } from "vitest";
import type { Effect } from "@openreel/core";
import { CanvasEffectStack } from "../../../../packages/core/src/video/canvas-effect-stack";
import { PreviewKeySharpen } from "./preview-key-sharpen";

const key: Effect = {
  id: "key", type: "chromaKey", enabled: true,
  params: { keyColor: { r: 0, g: 1, b: 0 }, tolerance: 0.3, edgeSoftness: 0.1, spillSuppression: 0.5 },
};
const sharpen: Effect = { id: "s", type: "sharpen", enabled: true, params: { amount: 50 } };

it("never silently changes the order or color of unsupported key stacks", () => {
  const gpu = new PreviewKeySharpen();
  const frame = { width: 1920, height: 1080 } as ImageBitmap;
  expect(gpu.render(frame, [sharpen, key])).toBeNull();
  expect(gpu.render(frame, [key, sharpen, sharpen])).toBeNull();
  expect(gpu.render(frame, [{ ...key, params: { keyColor: { r: 0.5, g: 1, b: 0 } } }])).toBeNull();
  expect(gpu.render(frame, [{ ...key, enabled: false }])).toBeNull();
  gpu.dispose();
});

describe.skipIf(typeof WebGL2RenderingContext === "undefined")("keyed preview shader", () => {
  it("keeps exact hard-key matches transparent, including after resizing", () => {
    const gpu = new PreviewKeySharpen();
    const hard = { ...key, params: { ...key.params, edgeSoftness: 0, tolerance: Math.sqrt(3) / 441.67 } };
    try {
      for (const [width, height] of [[8, 6], [5, 9]]) {
        const ctx = new OffscreenCanvas(width, height).getContext("2d")!;
        const pixels = ctx.createImageData(width, height);
        pixels.data.set([1, 254, 1, 255, 2, 254, 1, 255]);
        ctx.putImageData(pixels, 0, 0);
        const input = ctx.canvas.transferToImageBitmap();
        const actual = gpu.render(input, [hard])?.transferToImageBitmap();
        try {
          expect(actual?.width).toBe(width);
          expect(actual?.height).toBe(height);
          ctx.drawImage(actual!, 0, 0);
          expect(Array.from(ctx.getImageData(0, 0, 2, 1).data)).toEqual([0, 0, 0, 0, 2, 254, 1, 255]);
        } finally {
          input.close();
          actual?.close();
        }
      }
    } finally {
      gpu.dispose();
    }
  });

  it("bounds the float32 rounding difference for non-default sharpening to one byte", () => {
    const gpu = new PreviewKeySharpen();
    const effects = [key, { ...sharpen, params: { amount: 45 } }];
    const ctx = new OffscreenCanvas(3, 3).getContext("2d")!;
    const pixels = ctx.createImageData(3, 3);
    for (let i = 3; i < pixels.data.length; i += 4) pixels.data[i] = 255;
    // The red channel evaluates to 121.49999999999999 on CPU, 121.5 on GPU.
    pixels.data[4 * 4] = 45;
    pixels.data[7 * 4] = 10;
    ctx.putImageData(pixels, 0, 0);
    const input = ctx.canvas.transferToImageBitmap();
    const output = gpu.render(input, effects)?.transferToImageBitmap();
    try {
      const reference = new CanvasEffectStack().renderEffectsOntoFxCanvas(input, effects);
      const expected = reference.getContext("2d")!.getImageData(0, 0, 3, 3).data;
      ctx.drawImage(output!, 0, 0);
      const actual = ctx.getImageData(0, 0, 3, 3).data;
      expect(actual.every((value, i) => Math.abs(value - expected[i]) <= 1)).toBe(true);
    } finally {
      gpu.dispose();
      input.close();
      output?.close();
    }
  });

  it("stays on CPU after losing the context or disposing a failed transfer", () => {
    const gpu = new PreviewKeySharpen();
    const ctx = new OffscreenCanvas(8, 8).getContext("2d")!;
    const input = ctx.canvas.transferToImageBitmap();
    try {
      const output = gpu.render(input, [key, sharpen]);
      expect(!!output).toBe(true);
      const loss = output!.getContext("webgl2")!.getExtension("WEBGL_lose_context");
      if (loss) {
        loss.loseContext();
        expect(gpu.render(input, [key, sharpen])).toBeNull();
      }
      gpu.dispose();
      expect(gpu.render(input, [key, sharpen])).toBeNull();
    } finally {
      input.close();
      gpu.dispose();
    }
  });

  it("matches the CPU edges, spill, border pixels and alpha through repeated transfers", async () => {
    const gpu = new PreviewKeySharpen();
    const cpu = new CanvasEffectStack();
    const source = new OffscreenCanvas(256, 128);
    const ctx = source.getContext("2d", { willReadFrequently: true })!;
    const read = (image: ImageBitmap) => {
      ctx.clearRect(0, 0, source.width, source.height);
      ctx.drawImage(image, 0, 0);
      return ctx.getImageData(0, 0, source.width, source.height).data;
    };
    const hard = { ...key, params: { ...key.params, edgeSoftness: 0 } };
    let index = 0;
    try {
      for (const effects of [[key, sharpen], [hard], [hard, sharpen], [key]]) {
        const pixels = ctx.createImageData(source.width, source.height);
        index++;
        for (let n = 0; n < pixels.data.length; n += 4) {
          const x = (n / 4) % 256;
          const y = Math.floor(n / 1024);
          pixels.data.set([x, 255 - (x * y % 89), y, (x * 7 + y * index) % 256], n);
        }
        ctx.putImageData(pixels, 0, 0);
        // The local path uploads the retained decoder canvas itself. Its
        // result must survive subsequent layers without consuming the input.
        const local = gpu.renderBitmap(source, effects);
        const input = source.transferToImageBitmap();
        const actual = gpu.renderBitmap(input, effects);
        const reference = cpu.renderEffectsOntoFxCanvas(input, effects).transferToImageBitmap();
        try {
          expect(!!actual).toBe(true);
          const bytes = read(actual!);
          const expected = read(reference);
          expect(bytes.every((value, i) => value === expected[i])).toBe(true);
          expect(read(local!).every((value, i) => value === expected[i])).toBe(true);
        } finally {
          input.close();
          local?.close();
          actual?.close();
          reference.close();
        }
      }
    } finally {
      gpu.dispose();
    }
  });
});
