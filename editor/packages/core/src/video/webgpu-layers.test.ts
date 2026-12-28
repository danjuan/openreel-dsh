import { afterEach, expect, it, vi } from "vitest";
import { WebGPURenderer } from "./webgpu-renderer-impl";

afterEach(() => { vi.unstubAllGlobals(); });

it.each([0, 12])("keeps the base layer and the upper-right overlay independent (radius %i)", radius => {
  vi.stubGlobal("OffscreenCanvas", class {});
  vi.stubGlobal("GPUBufferUsage", { UNIFORM: 64, COPY_DST: 8 });
  const createBuffer = vi.fn(() => ({ destroy: vi.fn() }));
  const writes: Array<{ buffer: unknown; matrix: Float32Array }> = [];
  const device = {
    createBuffer,
    createBindGroup: vi.fn(),
    queue: { writeBuffer: (buffer: unknown, offset: number, bytes: ArrayBuffer) =>
      writes.push({ buffer, matrix: new Float32Array(bytes, offset) }) },
    destroy: vi.fn(),
  };
  const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement, width: 480, height: 270 });
  Object.assign(renderer, {
    device, textureSampler: {}, transformPipeline: {}, transformUniformLayout: {},
    transformTextureLayout: {}, borderRadiusPipeline: {}, borderRadiusUniformLayout: {},
    borderRadiusTextureLayout: {},
  });
  const pass = { setPipeline: vi.fn(), setBindGroup: vi.fn(), draw: vi.fn() };
  const internal = renderer as unknown as { renderLayersToPass: (encoder: typeof pass) => void };
  for (let frame = 0; frame < 2; frame++) {
    renderer.beginFrame();
    for (const [x, y, scale] of [[0, 0, 1], [90, -55, 0.25]]) {
      renderer.renderLayer({
        texture: { createView: vi.fn() } as unknown as GPUTexture,
        transform: {
          position: { x, y }, scale: { x: scale, y: scale }, rotation: 0,
          anchor: { x: 0.5, y: 0.5 }, opacity: 1,
        },
        borderRadius: radius, opacity: 1, effects: [],
      });
    }
    internal.renderLayersToPass(pass);
  }
  expect(pass.draw).toHaveBeenCalledTimes(4);
  expect(writes[0].buffer).not.toBe(writes[1].buffer);
  expect(writes[0].buffer).toBe(writes[2].buffer);
  expect(writes[1].buffer).toBe(writes[3].buffer);
  expect(writes[0].matrix[0]).toBe(1);
  expect(writes[1].matrix[0]).toBe(0.25);
  expect(writes[1].matrix[12]).toBeCloseTo(90 / 240);
  expect(writes[1].matrix[13]).toBeCloseTo(55 / 135);
  renderer.destroy();
  expect(createBuffer).toHaveBeenCalledTimes(2);
  for (const result of createBuffer.mock.results) expect(result.value.destroy).toHaveBeenCalledOnce();
});
