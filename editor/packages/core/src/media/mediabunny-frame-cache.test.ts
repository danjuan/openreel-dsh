import { afterEach, expect, it, vi } from "vitest";
import { MediaBunnyEngine } from "./mediabunny-engine";

vi.mock("mediabunny", () => ({
  ALL_FORMATS: [],
  BlobSource: class {},
  Input: class {
    async getPrimaryVideoTrack() {
      return { displayWidth: 480, displayHeight: 270, canDecode: async () => true };
    }
  },
  CanvasSink: class {
    async getCanvas(timestamp: number) {
      return { canvas: { width: 480, height: 270 }, timestamp, duration: 1 / 25 };
    }
  },
}));

afterEach(() => { vi.unstubAllGlobals(); });

it("does not substitute a same-size video frame for another layer at the same time", async () => {
  vi.stubGlobal("OffscreenCanvas", class {
    constructor(readonly width: number, readonly height: number) {}
    getContext() { return { drawImage: vi.fn() }; }
  });
  const engine = new MediaBunnyEngine();
  await engine.initialize();
  const base = new Blob(["red!"]);
  const overlay = new Blob(["lime"]);
  const first = await engine.getFrameAtTime(base, 2, 480);
  const second = await engine.getFrameAtTime(overlay, 2, 480);
  expect(first?.canvas).toBeTruthy();
  expect(second?.canvas).not.toBe(first?.canvas);
  expect(engine.getFrameCacheSize()).toBe(2);
  expect((await engine.getFrameAtTime(base, 2, 480))?.canvas).toBe(first?.canvas);
  expect((await engine.getFrameAtTime(overlay, 2, 480))?.canvas).toBe(second?.canvas);
});
