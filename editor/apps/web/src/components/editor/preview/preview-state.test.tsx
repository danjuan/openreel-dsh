import "../../../test/install-local-storage-mock";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  DEFAULT_PARTICLE_CONFIG,
  getParticleEngine,
  RendererFactory,
  type Renderer,
} from "@openreel/core";
import { previewViewport, useParticleEffects, usePreviewRenderer } from "./preview-state";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function PreviewSurface({ width, height, enabled }: { width: number; height: number; enabled?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  usePreviewRenderer(ref, { width, height }, enabled);
  return <canvas ref={ref} width={width} height={height} />;
}

function deferRenderer() {
  let resolve!: (renderer: Renderer) => void;
  const pending = new Promise<Renderer>(ready => { resolve = ready; });
  const create = vi.spyOn(RendererFactory.getInstance(), "createRenderer").mockReturnValue(pending);
  const renderer = { resize: vi.fn(), destroy: vi.fn() };
  const ready = () => act(async () => { resolve(renderer as unknown as Renderer); });
  return { create, renderer, ready };
}

it("sizes pending and active offscreen buffers to the latest resolution without recreating the renderer", async () => {
  const { create, renderer, ready } = deferRenderer();
  const view = render(<PreviewSurface width={1920} height={1080} />);
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ width: 1920, height: 1080 }));
  view.rerender(<PreviewSurface width={960} height={540} />);
  view.rerender(<PreviewSurface width={540} height={960} />);
  await ready();
  expect(renderer.resize.mock.calls).toEqual([[540, 960]]);
  view.rerender(<PreviewSurface width={1080} height={1920} />);
  view.rerender(<PreviewSurface width={1080} height={1920} />);
  expect(renderer.resize.mock.calls).toEqual([[540, 960], [1080, 1920]]);
  expect(create).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(renderer.destroy).toHaveBeenCalledTimes(1);
});

it("releases a renderer that cannot allocate resized buffers and keeps the visible canvas", async () => {
  const { renderer, ready } = deferRenderer();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const view = render(<PreviewSurface width={320} height={180} />);
  await ready();
  renderer.resize.mockImplementationOnce(() => { throw new Error("GPU allocation failed"); });
  view.rerender(<PreviewSurface width={1920} height={1080} />);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("resize"), expect.any(Error));
  expect(view.container.querySelector("canvas")?.width).toBe(1920);
  view.rerender(<PreviewSurface width={960} height={540} />);
  view.unmount();
  expect(renderer.resize).toHaveBeenCalledTimes(1);
  expect(renderer.destroy).toHaveBeenCalledTimes(1);
});

it("destroys a late renderer without publishing it to a closed preview", async () => {
  const { renderer, ready } = deferRenderer();
  const view = render(<PreviewSurface width={320} height={180} />);
  view.unmount();
  await ready();
  expect(renderer.destroy).toHaveBeenCalledTimes(1);
  expect(renderer.resize).not.toHaveBeenCalled();
});

it("keeps the particle snapshot stable between edits and observes changes made in place", () => {
  const engine = getParticleEngine();
  const read = vi.spyOn(engine, "getAllEffects");
  const { result, rerender, unmount } = renderHook(useParticleEffects);
  const before = result.current;
  rerender();
  expect(result.current).toBe(before);
  expect(read).toHaveBeenCalledTimes(1);
  act(() => engine.addEffect({
    id: "confetti", clipId: "clip", type: "confetti", startTime: 1, duration: 2,
    config: DEFAULT_PARTICLE_CONFIG, enabled: true,
  }));
  const added = result.current;
  expect(added).toHaveLength(1);
  act(() => engine.updateEffectTiming("confetti", 3, 4));
  expect(result.current).not.toBe(added);
  expect(result.current[0]).toMatchObject({ startTime: 3, duration: 4 });
  act(() => engine.removeEffect("confetti"));
  expect(result.current).toEqual([]);
  unmount();
  read.mockClear();
  engine.removeEffect("confetti");
  expect(read).not.toHaveBeenCalled();
});

it("maps landscape and portrait content into the same resized overlay without zero-scale handles", () => {
  const box = { width: 400, height: 400, left: 4, top: 7 };
  expect(previewViewport(box, 800, 400)).toMatchObject({
    actualWidth: 400, actualHeight: 200, displayScale: 0.5, canvasOffsetX: 4, canvasOffsetY: 107,
  });
  expect(previewViewport(box, 400, 800)).toMatchObject({
    actualWidth: 200, actualHeight: 400, displayScale: 0.5, canvasOffsetX: 104, canvasOffsetY: 7,
  });
  expect(previewViewport({ ...box, width: 800 }, 800, 400)).toMatchObject({
    actualWidth: 800, actualHeight: 400, displayScale: 1, canvasOffsetX: 4, canvasOffsetY: 7,
  });
  expect(previewViewport({ ...box, height: 0 }, 800, 400)).toBeNull();
  expect(previewViewport(box, 0, 400)).toBeNull();
});

it("does not allocate a device for native playback and releases a superseded compositor", async () => {
  const { create, renderer, ready } = deferRenderer();
  const view = render(<PreviewSurface width={320} height={180} enabled={false} />);
  expect(create).not.toHaveBeenCalled();
  view.rerender(<PreviewSurface width={320} height={180} enabled />);
  expect(create).toHaveBeenCalledTimes(1);
  view.rerender(<PreviewSurface width={320} height={180} enabled={false} />);
  await ready();
  expect(renderer.destroy).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(renderer.destroy).toHaveBeenCalledTimes(1);
});
