import type { CanvasSink, WrappedCanvas } from "mediabunny";

type Sink = Pick<CanvasSink, "canvases" | "getCanvas">;

// Follow the project frame grid relative to the actual playback start.
// A timer straddling a frame boundary must not display frame N twice and
// then skip N+1. Re-anchor after a stall, never slow down the audio clock.
export function compositionTime(start: number, step: number) {
  let next = 0;
  let lastClock = start;
  return (clock: number) => {
    const actual = (clock - start) / step;
    const backwards = clock < lastClock;
    lastClock = clock;
    if (backwards || actual - next > 1.1) {
      next = Math.floor(actual + 1e-8);
    } else if (next > 0 && actual - next < -0.75) {
      // A stalled output device can leave the clock just short of the
      // previous grid point. Flooring it would rewind a frame and reopen
      // the decoder. A real backwards seek was handled above.
      return start + (next - 1) * step;
    }
    return start + next++ * step;
  };
}

// CanvasSink.getCanvas opens a random-access decode for every call.
// Keep one presentation-order stream, the current frame and one lookahead.
// The sink's pool has three canvases and the compositor consumes each
// result before the next read. Never retain a canvas across a seek.
export class PlaybackDecoder {
  private stream?: ReturnType<Sink["canvases"]>;
  private lastTime = -Infinity;
  private current: WrappedCanvas | null = null;
  private ahead?: WrappedCanvas;
  private ended = false;
  private failed = false;
  private disposed = false;

  constructor(private readonly sink: Sink) {}

  private reset() {
    void this.stream?.return()?.catch(() => {});
    this.stream = undefined;
    this.current = null;
    this.ahead = undefined;
    this.ended = false;
  }

  dispose() {
    this.disposed = true;
    this.reset();
  }

  async read(time: number, sequential: boolean): Promise<WrappedCanvas | null> {
    if (this.disposed) return null;
    if (!sequential || this.failed) {
      if (this.stream) this.reset();
      return this.sink.getCanvas(time);
    }

    // WebCodecs timestamps are in integer microseconds. Recover rounded
    // timestamps such as 66667 us at 2/30 s without advancing a whole frame.
    const target = Math.round(time * 1e6) / 1e6;
    // A late cut can push all layers past the seek threshold at once.
    // Preserve a primed stream for short forward catch-up, but bound the
    // extra work even when a VFR source changes cadence mid-gap.
    const gap = target - this.lastTime;
    const catchUp = gap > 0.25 && gap <= 1 && this.current && this.ahead &&
      gap <= this.current.duration * 32;
    if (gap < 0 || (gap > 0.25 && !catchUp)) this.reset();
    this.lastTime = target;
    try {
      let stream = this.stream ??= this.sink.canvases(target);
      let remaining = catchUp ? 32 : Infinity;
      while (!this.ended) {
        if (!this.ahead) {
          const result = await stream.next();
          if (this.disposed) return null;
          if (result.done) {
            this.ended = true;
            break;
          }
          this.ahead = result.value;
        }
        if (this.ahead.timestamp > target + 0.0000005) break;
        if (remaining-- === 0) {
          this.reset();
          stream = this.stream = this.sink.canvases(target);
          remaining = Infinity;
          continue;
        }
        this.current = this.ahead;
        this.ahead = undefined;
      }
      return this.current;
    } catch {
      // Some container/decoder pairs only support random access.
      this.reset();
      this.failed = true;
      return this.disposed ? null : this.sink.getCanvas(time);
    }
  }
}

export type PlaybackResource = { decoder: PlaybackDecoder; width: number; dispose(): void };

// A single incoming side per session. Keep ownership through the first read
// so pausing or changing the target can interrupt a pending decode.
export class IncomingPlayback {
  private pending?: {
    id: string;
    resource?: PlaybackResource;
    ready: Promise<void>;
    claimed?: boolean;
  };

  prepare(id: string, time: number, width: number, open: () => Promise<PlaybackResource | null>) {
    if (this.pending?.id === id) return;
    this.clear();
    const pending: NonNullable<typeof this.pending> = {
      id,
      ready: open().then(async resource => {
        if (!resource) return;
        if (this.pending !== pending || resource.width !== width) {
          resource.dispose();
          return;
        }
        pending.resource = resource;
        await resource.decoder.read(time, true);
      }).catch(() => {
        if (this.pending === pending) this.clear();
      }),
    };
    this.pending = pending;
  }

  async take(id: string) {
    const pending = this.pending;
    if (!pending || pending.id !== id || pending.claimed) return null;
    pending.claimed = true;
    await pending.ready;
    if (this.pending !== pending) return null;
    this.pending = undefined;
    return pending.resource ?? null;
  }

  clear() {
    const pending = this.pending;
    this.pending = undefined;
    pending?.resource?.dispose();
  }
}
