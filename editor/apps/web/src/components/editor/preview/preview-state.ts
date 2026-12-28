import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type RefObject } from "react";
import {
  getParticleEngine,
  RendererFactory,
  type ParticleEffect,
  type Renderer,
} from "@openreel/core";

// The engine mutates effects in place, but getAllEffects creates an array on
// every read. Publish a new list only on a real edit, including timing changes.
export function useParticleEffects() {
  const store = useMemo(() => {
    const engine = getParticleEngine();
    let version = -1;
    let effects: ParticleEffect[] = [];
    return {
      subscribe: (listener: () => void) => engine.onEffectsChange(listener),
      snapshot() {
        const next = engine.getChangeVersion();
        if (next !== version) {
          effects = engine.getAllEffects();
          version = next;
        }
        return effects;
      },
    };
  }, []);
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}

interface Size {
  width: number;
  height: number;
}

function resizeRenderer(renderer: Renderer, width: number, height: number) {
  try {
    renderer.resize(width, height);
    return renderer;
  } catch (error) {
    // Allocation can fail under GPU memory pressure. The preview can continue
    // compositing on its visible 2D canvas without the failed GPU buffers.
    renderer.destroy();
    console.warn("[Preview] Failed to resize renderer:", error);
    return null;
  }
}

export function usePreviewRenderer(
  canvasRef: RefObject<HTMLCanvasElement | null>,
  { width, height }: Size,
  enabled = true,
) {
  const rendererRef = useRef<Renderer | null>(null);

  // React already updates the visible canvas attributes at commit. The
  // renderer owns separate offscreen buffers that still need resizing.
  useLayoutEffect(() => {
    const renderer = rendererRef.current;
    if (renderer) rendererRef.current = resizeRenderer(renderer, width, height);
  }, [width, height]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !enabled) return;
    let active = true;
    const initial = { canvas, width: canvas.width, height: canvas.height };
    const initialize = async () => {
      // The factory handles fallback, and WebGPURenderer owns device recovery.
      const renderer = await RendererFactory.getInstance().createRenderer(initial);
      if (!active) {
        renderer.destroy();
        return;
      }
      // Aspect ratio or preview quality may have changed during initialization.
      rendererRef.current = canvas.width !== initial.width || canvas.height !== initial.height
        ? resizeRenderer(renderer, canvas.width, canvas.height)
        : renderer;
    };
    void initialize().catch(error => {
      if (active) console.warn("[Preview] Failed to initialize renderer:", error);
    });

    return () => {
      active = false;
      rendererRef.current?.destroy();
      rendererRef.current = null;
    };
  }, [canvasRef, enabled]);

  return rendererRef;
}

// Canvas pixels are object-contain fitted. Share the same CSS-space mapping
// across selection handles, subtitles and pointer hit tests.
export function previewViewport(
  box: Size & { left: number; top: number },
  canvasWidth: number,
  canvasHeight: number,
) {
  if (box.width <= 0 || box.height <= 0 || canvasWidth <= 0 || canvasHeight <= 0) {
    return null;
  }
  const displayScale = Math.min(box.width / canvasWidth, box.height / canvasHeight);
  const actualWidth = canvasWidth * displayScale;
  const actualHeight = canvasHeight * displayScale;
  return {
    canvasWidth, canvasHeight, displayScale, actualWidth, actualHeight,
    canvasOffsetX: box.left + (box.width - actualWidth) / 2,
    canvasOffsetY: box.top + (box.height - actualHeight) / 2,
  };
}
