import { describe, it, expect } from "vitest";
import { aacLeadIn, editAacTrack, timelineSamples } from "./aac-timing";

function box(name: string, ...parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((size, item) => size + item.length, 8));
  new DataView(out.buffer).setUint32(0, out.length);
  out.set(new TextEncoder().encode(name), 4);
  let offset = 8;
  for (const data of parts) {
    out.set(data, offset);
    offset += data.length;
  }
  return out;
}

function header(type: string, clock: number, ticks: number, wide: boolean) {
  const bytes = new Uint8Array(64);
  const view = new DataView(bytes.buffer);
  bytes[0] = Number(wide);
  const cursor = wide ? 20 : 12;
  const at = cursor + (type === "tkhd" ? 8 : 4);
  view.setUint32(cursor, clock);
  if (wide) view.setBigUint64(at, BigInt(ticks));
  else view.setUint32(at, ticks);
  return box(type, bytes);
}

function example(rate: number, encoded: number, wide: boolean) {
  const track = (kind: string, clock: number, ticks: number) =>
    box("trak", header("tkhd", 1, Math.ceil(ticks * 1000 / clock), wide),
      box("mdia", header("mdhd", clock, ticks, wide),
        box("hdlr", new Uint8Array(8), new TextEncoder().encode(kind))));
  return box("moov", header("mvhd", 1000, 1200, wide), track("soun", rate, encoded),
    track("vide", 90000, 90000), box("udta", new Uint8Array([1, 2, 3])));
}

describe("AAC presentation in a nonfragmented MP4", () => {
  it("uses one sample clock across chunk boundaries without losing fractional samples", () => {
    expect(timelineSamples(15.4, 44100)).toBe(679140);
    expect(timelineSamples(16.1, 48000)).toBe(772800);
    expect(timelineSamples(30.1, 48000)).toBe(1444800);
    expect(timelineSamples(16.1 + 0.25 / 48000, 48000)).toBe(772801);
  });

  it.each([
    [48000, 7, 2112], [48000, 1, 2112], [44100, 1, 1024], [44100, 1, 0], [48000, 16, 1024],
  ])("ends exactly on a coded frame at %i Hz over %i seconds with a %i-sample delay", (rate, duration, delay) => {
    const samples = rate * duration;
    const pad = aacLeadIn(samples, delay);
    expect(pad).toBeGreaterThanOrEqual(0);
    expect(pad).toBeLessThan(1024);
    expect((pad + delay + samples) % 1024).toBe(0);
    if ((samples + delay) % 1024 === 0) expect(pad).toBe(0);
  });

  it.each([false, true])("skips priming, keeps the complete AAC media and rescales both track headers (wide=%s)", wide => {
    const rate = 44100, samples = 44101, delay = 1024;
    const skip = delay + aacLeadIn(samples, delay);
    const encoded = samples + skip + 1024;
    const source = example(rate, encoded, wide);
    const original = source.slice();
    const result = editAacTrack(source, { sampleRate: rate, samples, skip });
    const str = new TextDecoder("latin1").decode(result);
    const get = (offset: number) => new DataView(result.buffer).getUint32(offset);
    const duration = (offset: number) => wide ? Number(new DataView(result.buffer).getBigUint64(offset)) : get(offset);
    const firstTrack = str.indexOf("tkhd");
    const secondTrack = str.lastIndexOf("tkhd");
    const mdhd = str.indexOf("mdhd");
    const elst = str.indexOf("elst");
    expect(source).toEqual(original);
    expect(get(0)).toBe(source.length + 36);
    expect(str.indexOf("edts")).toBeGreaterThan(firstTrack);
    expect(elst).toBeLessThan(mdhd);
    expect([get(elst + 8), get(elst + 12), get(elst + 16), get(elst + 20)]).toEqual([1, samples, skip, 65536]);
    const field = wide ? 24 : 16;
    const mvhd = str.indexOf("mvhd");
    expect(get(mvhd + field)).toBe(rate);
    expect(duration(mvhd + field + 4)).toBe(samples);
    expect(duration(firstTrack + field + 8)).toBe(samples);
    expect(duration(secondTrack + field + 8)).toBe(rate);
    expect(duration(mdhd + field + 4)).toBe(encoded);
    expect(result.slice(-11)).toEqual(source.slice(-11));
    expect(() => editAacTrack(result, { sampleRate: rate, samples, skip })).toThrow();
  });

  it("rejects a mismatched clock, missing tail samples, or an incomplete index", () => {
    const data = example(48000, 51200, false);
    const edit = { sampleRate: 48000, skip: 2176, samples: 48000 };
    expect(() => editAacTrack(data, { ...edit, sampleRate: 44100 })).toThrow();
    expect(() => editAacTrack(data, { ...edit, samples: 49025 })).toThrow();
    expect(() => editAacTrack(data.slice(0, -1), edit)).toThrow();
  });
});
