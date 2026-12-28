/// <reference types="vite/client" />

import type { Effect } from "@openreel/core";
import EffectsWorker from "./preview-effects.worker?worker&inline";
import type { EffectsJob } from "./preview-effects.worker";

interface Pending {
  finish: (image: ImageBitmap | null) => void;
}

// Only the preview bridge opts in. The editor is a single embedded document,
// so the worker must not fetch JS from the host's HTTP origin.
export class PreviewEffectsWorker {
  private worker: Worker | null = null;
  private disabled = false;
  private sequence = 0;
  private readonly pending = new Map<number, Pending>();

  constructor(private readonly spawn = () => new EffectsWorker({ name: "openreel-preview-effects" })) {}

  private start(): Worker {
    const worker = this.spawn();
    worker.onmessage = ({ data }: MessageEvent<{ id: number; image: ImageBitmap | null }>) => {
      const job = this.pending.get(data.id);
      if (worker !== this.worker || !job) {
        data.image?.close();
      } else if (!data.image) {
        this.disable();
      } else {
        job.finish(data.image);
      }
    };
    worker.onerror = event => {
      event.preventDefault();
      if (worker === this.worker) this.disable();
    };
    worker.onmessageerror = () => {
      if (worker === this.worker) this.disable();
    };
    return worker;
  }

  // Bound transferred frames even if multiple layers or scrub requests overlap.
  // Callers retain the original bitmap for synchronous fallback and cache reuse.
  process(
    image: ImageBitmap | OffscreenCanvas | HTMLCanvasElement,
    effects: Effect[],
  ): Promise<ImageBitmap | null> | null {
    if (this.disabled || this.pending.size >= 3 || image.width * image.height < 640 * 360 ||
        typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined" ||
        typeof createImageBitmap !== "function" ||
        effects.some(effect => effect.type === "shader")) return null;

    let worker: Worker;
    try {
      worker = this.worker ??= this.start();
    } catch {
      this.disable();
      return null;
    }
    const id = ++this.sequence;
    return new Promise(resolve => {
      const timer = window.setTimeout(() => this.disable(), 3000);
      this.pending.set(id, {
        finish: result => {
          window.clearTimeout(timer);
          this.pending.delete(id);
          resolve(result);
        },
      });

      // An ImageBitmap backed by a decoder or a cached source cannot be
      // detached. Transfer a snapshot and perform all readbacks in the worker.
      let snapshot: Promise<ImageBitmap>;
      try {
        snapshot = createImageBitmap(image);
      } catch {
        this.pending.get(id)?.finish(null);
        return;
      }
      void snapshot.then(copy => {
        if (this.worker !== worker || !this.pending.has(id)) {
          copy.close();
          return;
        }
        try {
          worker.postMessage({ id, image: copy, effects } satisfies EffectsJob, [copy]);
        } catch {
          copy.close();
          this.disable();
        }
      }, () => this.pending.get(id)?.finish(null));
    });
  }

  private disable() {
    this.disabled = true;
    this.worker?.terminate();
    this.worker = null;
    for (const entry of this.pending.values()) entry.finish(null);
  }

  dispose() {
    this.disable();
    this.disabled = false;
  }
}
