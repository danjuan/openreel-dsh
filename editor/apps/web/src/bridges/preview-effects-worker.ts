/// <reference types="vite/client" />

import type { Effect } from "@openreel/core";
import EffectsWorker from "./preview-effects.worker?worker&inline";
import type { EffectsJob } from "./preview-effects.worker";
import { PreviewKeySharpen, type PreviewKeySource } from "./preview-key-sharpen";

interface Pending {
  finish: (image: ImageBitmap | null, cancelled?: boolean) => void;
}

// Only the preview bridge opts in. The editor is a single embedded document,
// so the worker must not fetch JS from the host's HTTP origin.
export class PreviewEffectsWorker {
  private worker: Worker | null = null;
  private local?: PreviewKeySharpen;
  private disabled = false;
  private sequence = 0;
  private gpuReady = false;
  private lateJobs = 0;
  private readonly pending = new Map<number, Pending>();

  constructor(private readonly spawn = () => new EffectsWorker({ name: "openreel-preview-effects" })) {}

  private start(): Worker {
    const worker = this.spawn();
    worker.onmessage = ({ data }: MessageEvent<{ id: number; image: ImageBitmap | null; backend?: string }>) => {
      const job = this.pending.get(data.id);
      if (worker !== this.worker || !job) {
        data.image?.close();
      } else if (!data.image) {
        this.disable();
      } else {
        if (data.backend === "webgl2") this.gpuReady = true;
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

  // CSP or a missing Worker API needn't force a full-frame CPU readback.
  // Upload the retained decoder surface directly, without a transfer copy.
  private renderLocal(image: PreviewKeySource, effects: Effect[]) {
    const keyer = this.local ??= new PreviewKeySharpen();
    return keyer.renderBitmap(image, effects);
  }

  // Bound transferred frames even if multiple layers or scrub requests overlap.
  // Callers retain the original bitmap for synchronous fallback and cache reuse.
  process(
    image: PreviewKeySource,
    effects: Effect[],
  ): Promise<ImageBitmap | null> | null {
    if (image.width * image.height < 640 * 360 ||
        typeof OffscreenCanvas === "undefined" ||
        effects.some(effect => effect.type === "shader")) return null;

    if (!this.worker && !this.disabled && typeof Worker !== "undefined" &&
        typeof createImageBitmap === "function") {
      try {
        this.worker = this.start();
      } catch {
        this.disable();
      }
    }
    const worker = this.worker;
    // Don't enqueue more transfers behind a silent worker. If the worker
    // catches up, its late results are closed and normal processing resumes.
    if (!worker || this.lateJobs) {
      const result = this.renderLocal(image, effects);
      return result ? Promise.resolve(result) : null;
    }
    if (this.pending.size >= 3) return null;
    const id = ++this.sequence;
    return new Promise(resolve => {
      let recovered = false;
      const timer = window.setTimeout(() => this.disable(), 3000);
      // A slow shader startup may need more than one frame. Once the worker
      // is warm, use the preview preparation window as the response budget.
      // Only substitute an equivalent GPU result, never a partial stack.
      const rescue = effects[0]?.type === "chromaKey" ? window.setTimeout(() => {
        if (document.hidden || worker !== this.worker || !this.pending.has(id)) return;
        const local = this.renderLocal(image, effects);
        if (!local) return;
        recovered = true;
        this.lateJobs++;
        resolve(local);
      }, this.gpuReady ? 12 : 250) : undefined;
      this.pending.set(id, {
        finish: (result, cancelled) => {
          window.clearTimeout(timer);
          window.clearTimeout(rescue);
          this.pending.delete(id);
          if (recovered) {
            this.lateJobs--;
            result?.close();
            return;
          }
          resolve(cancelled ? null : result ?? this.renderLocal(image, effects));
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
        if (recovered || this.worker !== worker || !this.pending.has(id)) {
          copy.close();
          if (recovered) this.pending.get(id)?.finish(null);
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

  private disable(cancelled = false) {
    this.disabled = true;
    this.gpuReady = false;
    this.worker?.terminate();
    this.worker = null;
    for (const entry of this.pending.values()) entry.finish(null, cancelled);
  }

  dispose() {
    this.disable(true);
    this.local?.dispose();
    this.local = undefined;
    this.disabled = false;
  }
}
