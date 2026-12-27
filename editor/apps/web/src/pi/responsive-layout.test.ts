import { describe, expect, it, vi } from "vitest";
import { fitPreviewFrame, isWidePiEditor, observePiBox } from "./responsive-layout";

describe("Pi editor panel sizing", () => {
  it("makes room for media and inspector once the editor reaches its wide breakpoint", () => {
    expect(isWidePiEditor(1099)).toBe(false);
    expect(isWidePiEditor(1100)).toBe(true);
  });

  it("uses all of the limiting width of the measured player content box", () => {
    expect(fitPreviewFrame({ width: 576, height: 350 }, { width: 1920, height: 1080 }, 1))
      .toEqual({ width: 576, height: 324 });
  });

  it("keeps the portrait project ratio and uses the available height", () => {
    expect(fitPreviewFrame({ width: 576, height: 384 }, { width: 1080, height: 1920 }, 1))
      .toEqual({ width: 216, height: 384 });
  });

  it("honors intentional zoom without affecting the project's resolution", () => {
    expect(fitPreviewFrame({ width: 320, height: 180 }, { width: 1920, height: 1080 }, 1.5))
      .toEqual({ width: 480, height: 270 });
  });

  it("publishes the latest distinct size outside observer delivery and cancels on disposal", () => {
    let notify: (entries: ResizeObserverEntry[]) => void = () => {};
    const disconnect = vi.fn();
    const callbacks = new Map<number, FrameRequestCallback>();
    let frameId = 0;
    const originalObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) {
        notify = (entries) => callback(entries, this);
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = disconnect;
    };
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callbacks.set(++frameId, callback);
      return frameId;
    });
    vi.stubGlobal("cancelAnimationFrame", (frame: number) => callbacks.delete(frame));

    const target = document.createElement("div");
    const resize = (width: number, height: number) => notify([{
      target,
      contentRect: new DOMRect(0, 0, width, height),
      borderBoxSize: [],
      contentBoxSize: [],
      devicePixelContentBoxSize: [],
    }]);
    const paint = () => {
      const frame = [...callbacks.values()];
      callbacks.clear();
      for (const callback of frame) callback(0);
    };

    try {
      const onResize = vi.fn();
      const stop = observePiBox(target, onResize);
      resize(800, 450);
      resize(700, 500);
      expect(callbacks.size).toBe(1);
      expect(onResize).not.toHaveBeenCalled();
      paint();
      expect(onResize.mock.calls).toEqual([[{ width: 700, height: 500 }]]);

      resize(700, 500);
      paint();
      expect(onResize).toHaveBeenCalledTimes(1);

      resize(600, 400);
      stop();
      expect(disconnect).toHaveBeenCalledOnce();
      expect(callbacks.size).toBe(0);
    } finally {
      globalThis.ResizeObserver = originalObserver;
      vi.unstubAllGlobals();
    }
  });
});
