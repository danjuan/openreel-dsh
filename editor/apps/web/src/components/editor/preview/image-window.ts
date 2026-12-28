import type { Clip } from "@openreel/core";

interface ImageLayer {
  clip: Clip;
  trackIndex: number;
  blob: Blob;
}

interface Slot {
  bitmap?: ImageBitmap;
  loading?: Promise<void>;
}

// Owned by a single playback session. Decode active layers and at most two
// upcoming sources. Copies of a clip can share the same read-only bitmap.
export class PreviewImageWindow {
  private readonly slots = new Map<Blob, Slot>();
  private readonly layers: ImageLayer[];
  private readonly filtered = new Map<string, { key: string; bitmap: ImageBitmap }>();
  private from = Infinity;
  private until = -Infinity;
  active: ImageLayer[] = [];

  constructor(layers: ImageLayer[]) {
    this.layers = layers.sort((a, b) => a.clip.startTime - b.clip.startTime);
  }

  private load(blob: Blob): Slot {
    const cached = this.slots.get(blob);
    if (cached) return cached;
    const slot: Slot = {};
    this.slots.set(blob, slot);
    slot.loading = this.decode(blob, slot);
    return slot;
  }

  private async decode(blob: Blob, slot: Slot) {
    try {
      const bitmap = await createImageBitmap(blob);
      if (this.slots.get(blob) === slot) slot.bitmap = bitmap;
      else bitmap.close();
    } catch (error) {
      if (this.slots.get(blob) === slot) console.warn("[Preview] Image decode failed:", error);
    } finally {
      slot.loading = undefined;
    }
  }

  // Calls are serialized by the frame loop. Reuse the layer order until
  // the next start/end boundary, without scanning the project every frame.
  prepare(time: number): Promise<void> | undefined {
    if (!this.layers.length || (time >= this.from && time < this.until)) return;
    this.from = time;
    this.until = Infinity;
    this.active = [];
    const keep = new Set<Blob>();
    const waits: Promise<void>[] = [];
    let future = 0;
    for (const layer of this.layers) {
      const { clip, blob } = layer;
      const end = clip.startTime + clip.duration;
      if (end <= time) continue;
      if (clip.startTime > time) {
        this.until = Math.min(this.until, clip.startTime);
        if (keep.has(blob)) continue;
        keep.add(blob);
        this.load(blob);
        if (++future === 2) break;
      } else {
        this.until = Math.min(this.until, end);
        this.active.push(layer);
        if (keep.has(blob)) continue;
        keep.add(blob);
        const { loading } = this.load(blob);
        if (loading) waits.push(loading);
      }
    }
    this.active.sort((a, b) => b.trackIndex - a.trackIndex);
    for (const [id, entry] of this.filtered) {
      if (!this.active.some(layer => layer.clip.id === id)) {
        entry.bitmap.close();
        this.filtered.delete(id);
      }
    }
    for (const [blob, slot] of this.slots) {
      if (!keep.has(blob)) {
        slot.bitmap?.close();
        this.slots.delete(blob);
      }
    }
    if (waits.length) return Promise.all(waits).then(() => {});
  }

  get(blob: Blob) {
    return this.slots.get(blob)?.bitmap;
  }

  processed(id: string, key: string): ImageBitmap | undefined {
    const entry = this.filtered.get(id);
    return entry?.key === key ? entry.bitmap : undefined;
  }

  retain(id: string, key: string, bitmap: ImageBitmap): boolean {
    if (!this.active.some(layer => layer.clip.id === id)) return false;
    this.filtered.get(id)?.bitmap.close();
    this.filtered.set(id, { key, bitmap });
    return true;
  }

  dispose() {
    for (const entry of this.filtered.values()) entry.bitmap.close();
    this.filtered.clear();
    for (const slot of this.slots.values()) slot.bitmap?.close();
    this.slots.clear();
    this.active = [];
  }
}
