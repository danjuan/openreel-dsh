/// <reference types="vite/client" />
import { copyPcmWindow, type PcmWindow } from "@openreel/core/audio/clip-audio-time";
import RemapWorker from "./preview-audio.worker?worker&inline";

// One lazy worker per preview. The mixer serializes clips, so no worker pool,
// outstanding PCM queue or shared source ownership is needed.
export class PreviewAudioRemapper {
  private worker?: Worker;
  private disabled = false;
  private cancel?: () => void;

  async run(job: PcmWindow, signal: AbortSignal): Promise<Float32Array[] | null> {
    signal.throwIfAborted();
    if (this.disabled || this.cancel || typeof Worker === "undefined") return null;
    const request = copyPcmWindow(job);
    if (!request) return null;
    try {
      this.worker ??= new RemapWorker({ name: "openreel-preview-audio" });
    } catch {
      this.disabled = true;
      return null;
    }
    const worker = this.worker;
    return new Promise((resolve, reject) => {
      const finish = (channels: Float32Array[] | null, aborted = false) => {
        if (this.cancel !== abort) return;
        clearTimeout(timeout);
        signal.removeEventListener("abort", abort);
        this.cancel = undefined;
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
        if (!channels) {
          worker.terminate();
          this.worker = undefined;
          this.disabled = !aborted;
        }
        if (aborted) reject(signal.reason ?? new DOMException("Preview closed", "AbortError"));
        else resolve(channels);
      };
      const abort = () => finish(null, true);
      this.cancel = abort;
      const timeout = setTimeout(() => finish(null), 1000);
      signal.addEventListener("abort", abort, { once: true });
      worker.onerror = event => { event.preventDefault(); finish(null); };
      worker.onmessageerror = () => finish(null);
      worker.onmessage = ({ data }) => {
        const valid = Array.isArray(data) && data.length === job.channels.length &&
          data.every(channel => channel instanceof Float32Array && channel.length === job.frames);
        finish(valid ? data : null);
      };
      try {
        worker.postMessage(request, request.channels.map(channel => channel.buffer));
      } catch {
        finish(null);
      }
    });
  }

  dispose(): void {
    this.cancel?.();
    this.worker?.terminate();
    this.worker = undefined;
  }
}
