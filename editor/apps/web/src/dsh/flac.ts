// FLAC's verbatim subframes carry raw signed samples. Even the entire 300 s
// service window fits in 10 MB, without a native encoder or a WASM download.
export const captionSampleRate = 16_000;
const blockSize = 4096;

function crc(width: 8 | 16, polynomial: number) {
  const shift = width - 8;
  const mask = (1 << width) - 1;
  const table = new Uint16Array(256);
  for (let i = 0; i < table.length; i++) {
    let value = i << shift;
    for (let bit = 0; bit < 8; bit++) {
      value = (value << 1) ^ (value & (1 << (width - 1)) ? polynomial : 0);
    }
    table[i] = value & mask;
  }
  return (bytes: Uint8Array, start: number, end: number) => {
    let value = 0;
    for (let i = start; i < end; i++) {
      value = ((value << 8) & mask) ^ table[(value >> shift) ^ bytes[i]];
    }
    return value;
  };
}

const headerCrc = crc(8, 0x07);
const frameCrc = crc(16, 0x8005);

/** One-channel, 16-bit fixed-block FLAC for the caption service. */
export function encodeCaptionFlac(samples: Float32Array) {
  const blocks = Math.ceil(samples.length / blockSize);
  // Frame numbers 0–127 take one byte, 128–2047 take two.
  if (!blocks || blocks > 2048) throw new RangeError("Invalid caption audio length");
  const bytes = new Uint8Array(42 + samples.length * 2 + blocks * 11 + Math.max(0, blocks - 128));
  const data = new DataView(bytes.buffer);
  bytes.set([0x66, 0x4c, 0x61, 0x43, 0x80, 0, 0, 34]); // fLaC + final STREAMINFO block
  data.setUint16(8, blockSize);
  data.setUint16(10, blockSize);
  // 20-bit rate, channels minus one, bits per sample minus one, 36-bit length.
  data.setBigUint64(18, (BigInt(captionSampleRate) << 44n) | (15n << 36n) | BigInt(samples.length));
  let pos = 42;
  let minFrame = Infinity;
  let maxFrame = 0;
  for (let block = 0; block < blocks; block++) {
    const frame = pos;
    const start = block * blockSize;
    const count = Math.min(blockSize, samples.length - start);
    bytes.set([0xff, 0xf8, 0x70, 0x08], pos); // fixed block, explicit count, mono s16
    pos += 4;
    if (block < 128) bytes[pos++] = block;
    else {
      bytes[pos++] = 0xc0 | (block >> 6);
      bytes[pos++] = 0x80 | (block & 63);
    }
    data.setUint16(pos, count - 1);
    pos += 2;
    bytes[pos] = headerCrc(bytes, frame, pos);
    pos++;
    bytes[pos++] = 0x02; // VERBATIM subframe, no wasted bits
    for (let i = start; i < start + count; i++) {
      const pcm = Math.round(samples[i] * 32768);
      data.setInt16(pos, Math.max(-32768, Math.min(32767, pcm)));
      pos += 2;
    }
    data.setUint16(pos, frameCrc(bytes, frame, pos));
    pos += 2;
    minFrame = Math.min(minFrame, pos - frame);
    maxFrame = Math.max(maxFrame, pos - frame);
  }
  // The upper byte of each 24-bit frame size is zero for these 4096-sample blocks.
  data.setUint16(13, minFrame);
  data.setUint16(16, maxFrame);
  return bytes;
}
