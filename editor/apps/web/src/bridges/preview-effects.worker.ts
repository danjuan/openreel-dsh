import { PreviewKeySharpen } from "./preview-key-sharpen";
import { CanvasEffectStack } from "@openreel/core/video/canvas-effect-stack";
import type { Effect } from "@openreel/core";

export interface EffectsJob {
  id: number;
  image: ImageBitmap;
  effects: Effect[];
}

const stack = new CanvasEffectStack();
const keyer = new PreviewKeySharpen();

self.onmessage = ({ data }: MessageEvent<EffectsJob>) => {
  const { id, image, effects } = data;
  let result: ImageBitmap | undefined;
  try {
    // Keep decoded RGBA on the GPU. The worker owns this context and
    // transfers its output before another layer can overwrite the canvas.
    const gpu = keyer.render(image, effects);
    if (gpu) {
      try {
        result = gpu.transferToImageBitmap();
        if (result.width !== image.width || result.height !== image.height) {
          result.close();
          result = undefined;
          keyer.dispose();
        }
      } catch {
        keyer.dispose();
      }
    }
    const backend = result ? "webgl2" : "2d";
    result ??= stack.renderEffectsOntoFxCanvas(image, effects).transferToImageBitmap();
    self.postMessage({ id, image: result, backend }, { transfer: [result] });
  } catch {
    result?.close();
    self.postMessage({ id, image: null });
  } finally {
    image.close();
  }
};
