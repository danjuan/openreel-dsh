import { CanvasEffectStack } from "@openreel/core/video/canvas-effect-stack";
import type { Effect } from "@openreel/core";

export interface EffectsJob {
  id: number;
  image: ImageBitmap;
  effects: Effect[];
}

const stack = new CanvasEffectStack();

self.onmessage = ({ data }: MessageEvent<EffectsJob>) => {
  const { id, image, effects } = data;
  let result: ImageBitmap | undefined;
  try {
    const canvas = stack.renderEffectsOntoFxCanvas(image, effects);
    result = canvas.transferToImageBitmap();
    self.postMessage({ id, image: result }, { transfer: [result] });
  } catch {
    result?.close();
    self.postMessage({ id, image: null });
  } finally {
    image.close();
  }
};
