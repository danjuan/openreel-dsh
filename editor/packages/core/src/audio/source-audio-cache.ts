interface AudioEntry {
  buffer?: AudioBuffer | null;
  pending: Promise<AudioBuffer | null>;
}

/** Blob identity changes on replace/reload, even when name, size and media ID do not. */
export class SourceAudioCache {
  private entries = new WeakMap<Blob, Map<number, AudioEntry>>();

  get(blob: Blob, track = 0): AudioBuffer | null | undefined {
    return this.entries.get(blob)?.get(track)?.buffer;
  }

  load(context: BaseAudioContext, blob: Blob, track = 0): Promise<AudioBuffer | null> {
    let channels = this.entries.get(blob);
    if (!channels) {
      channels = new Map();
      this.entries.set(blob, channels);
    }
    const cached = channels.get(track);
    if (cached) return cached.pending;

    // Capture the entry instead of writing by media ID after an async decode.
    const entry: AudioEntry = {
      pending: decode(context, blob, track).then(buffer => {
        entry.buffer = buffer;
        return buffer;
      }),
    };
    channels.set(track, entry);
    return entry.pending;
  }

  delete(blob: Blob, track = 0): void {
    this.entries.get(blob)?.delete(track);
  }

  clear(): void {
    this.entries = new WeakMap();
  }
}

async function decode(context: BaseAudioContext, blob: Blob, track: number): Promise<AudioBuffer | null> {
  try {
    const { extractAudioWav } = await import("../media/extract-audio");
    const wav = await extractAudioWav(blob, track);
    return await context.decodeAudioData(await wav.arrayBuffer());
  } catch (error) {
    if (track !== 0 || (error instanceof Error && error.name === "NoAudioStreamError")) {
      return null;
    }
  }
  try {
    return await context.decodeAudioData(await blob.arrayBuffer());
  } catch {
    return null;
  }
}
