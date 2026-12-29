// WebCodecs does not expose AAC encoder priming, and some encoders timestamp
// their first packet at zero even when the first input sample plays later.
// Measure the active encoder using a private, synthetic two-impulse buffer.
// Neither probe audio nor probe packets are passed to the movie writer.
export async function measureAacDelay(config: AudioEncoderConfig): Promise<number> {
  const { numberOfChannels, sampleRate } = config;
  const length = 8192, first = 1234, second = 4321;
  const pcm = new Float32Array(length * numberOfChannels);
  for (let i = 0; i < numberOfChannels; i++) {
    pcm[length * i + first] = 0.9;
    pcm[length * i + second] = -0.6;
  }
  const chunks: EncodedAudioChunk[] = [];
  let format: AudioDecoderConfig | undefined;
  let failure: DOMException | undefined;
  const error = (reason: DOMException) => { failure = reason; };
  const encoder = new AudioEncoder({
    output: (chunk, meta) => {
      if (meta?.decoderConfig) format = meta.decoderConfig;
      chunks.push(chunk);
    },
    error,
  });
  try {
    encoder.configure(config);
    const input = new AudioData({
      format: "f32-planar", numberOfChannels, sampleRate, numberOfFrames: length, timestamp: 0, data: pcm,
    });
    try { encoder.encode(input); } finally { input.close(); }
    await encoder.flush();
  } finally {
    if (encoder.state !== "closed") encoder.close();
  }
  if (failure) throw failure;
  if (!format) throw new Error("Missing AAC configuration during timing check.");

  let frames = 0, positive = 0, negative = 0, peak = -1, trough = -1;
  const decoder = new AudioDecoder({
    output: frame => {
      try {
        const samples = new Float32Array(frame.numberOfFrames);
        frame.copyTo(samples, { planeIndex: 0, format: "f32-planar" });
        for (let i = 0; i < samples.length; i++) {
          if (samples[i] > positive) { peak = frames + i; positive = samples[i]; }
          if (samples[i] < negative) { trough = frames + i; negative = samples[i]; }
        }
        frames += samples.length;
      } finally {
        frame.close();
      }
    },
    error,
  });
  try {
    decoder.configure(format);
    for (const chunk of chunks) decoder.decode(chunk);
    await decoder.flush();
  } finally {
    if (decoder.state !== "closed") decoder.close();
  }
  if (failure) throw failure;
  const delay = peak - first;
  if (delay < 0 || trough - second !== delay || delay + length > frames || positive < 0.03 || negative > -0.03) {
    throw new Error("Could not establish AAC timing.");
  }
  return delay;
}

// Make the last audible sample the final sample of an AAC-LC frame, so
// decoders that output whole frames also stop at the exact end of the edit.
export function aacLeadIn(samples: number, delay: number) {
  return (1024 - (samples + delay) % 1024) % 1024;
}

// The mixer rounds each chunk up separately. Use one clock for the whole
// edit: for example, (15.4 - 15) * 44100 can round up to 17641, not 17640.
export function timelineSamples(seconds: number, sampleRate: number) {
  const exact = seconds * sampleRate;
  return Math.max(1, Math.ceil(exact - 4 * Number.EPSILON * exact));
}

export interface AudioEdit {
  sampleRate: number;
  skip: number;
  samples: number;
}

interface Box { start: number; end: number; type: string }

// MediaBunny 1.x writes the unfragmented movie index after the media data
// (fastStart: false). Insert an ISO BMFF edit list in the audio track only.
// Keep every packet and the native media clock, including decoder pre-roll.
// Moving the end index does not change any media offsets or buffer the movie.
export function editAacTrack(moov: Uint8Array, audio: AudioEdit): Uint8Array {
  const data = new DataView(moov.buffer, moov.byteOffset, moov.byteLength);
  const read = (i: number) => data.getUint32(i);
  const type = (i: number) => String.fromCharCode(...moov.subarray(i, i + 4));
  function children(box: Box) {
    const result: Box[] = [];
    for (let start = box.start + 8; start < box.end;) {
      const size = read(start);
      if (size < 8 || start + size > box.end) throw new Error("Invalid MP4 index.");
      result.push({ start, end: start + size, type: type(start + 4) });
      start += size;
    }
    return result;
  }
  function child(box: Box, name: string) {
    const result = children(box).find(b => b.type === name);
    if (!result) throw new Error("Missing MP4 box " + name);
    return result;
  }
  // mvhd/mdhd have a timescale then a duration. tkhd has track ID and
  // reserved fields instead. Version 1 uses 64-bit dates and durations.
  function header(box: Box) {
    const wide = data.getUint8(box.start + 8) === 1;
    const clock = box.start + (wide ? 28 : 20);
    const at = clock + (box.type === "tkhd" ? 8 : 4);
    return { clock, at, wide, duration: wide ? Number(data.getBigUint64(at)) : read(at) };
  }
  const movie = { start: 0, end: read(0), type: type(4) };
  if (movie.type !== "moov" || movie.end !== moov.length) throw new Error("Unexpected MP4 movie index.");
  const mvhd = header(child(movie, "mvhd"));
  const tracks = children(movie).filter(b => b.type === "trak").map(trak => {
    const mdia = child(trak, "mdia");
    const media = header(child(mdia, "mdhd"));
    return { trak, mdia, kind: type(child(mdia, "hdlr").start + 16),
      tkhd: header(child(trak, "tkhd")), rate: read(media.clock), length: media.duration };
  });
  const sound = tracks.find(item => item.kind === "soun");
  if (!sound || children(sound.trak).some(box => box.type === "edts") ||
      sound.rate !== audio.sampleRate || sound.length < audio.skip + audio.samples) {
    throw new Error("AAC track does not cover the timeline edit.");
  }
  // Use the sample clock for fractional seconds if it fits the existing
  // movie headers. For very long films retain the original movie clock.
  const seconds = tracks.map(item => item === sound ? audio.samples / audio.sampleRate : item.length / item.rate);
  const rate = Math.max(...seconds) * audio.sampleRate <= 0xffffffff ? audio.sampleRate : read(mvhd.clock);
  const durations = seconds.map(value => Math.round(value * rate));
  const duration = durations[tracks.indexOf(sound)];
  const editSize = 36;
  const out = new Uint8Array(moov.length + editSize);
  const result = new DataView(out.buffer);
  out.set(moov);
  function setDuration(field: ReturnType<typeof header>, ticks: number) {
    if (field.wide) result.setBigUint64(field.at, BigInt(ticks));
    else result.setUint32(field.at, ticks);
  }
  result.setUint32(mvhd.clock, rate);
  setDuration(mvhd, Math.max(...durations));
  tracks.forEach((item, i) => setDuration(item.tkhd, durations[i]));
  for (const box of [movie, sound.trak]) result.setUint32(box.start, box.end - box.start + editSize);

  const at = sound.mdia.start;
  out.copyWithin(at + editSize, at, moov.length);
  // edts / elst v0: one segment, expressed in movie ticks, beginning at
  // media_time (audio samples), with a 1.0 fixed-point playback rate.
  const words = [editSize, 0x65647473, 28, 0x656c7374, 0, 1, duration, audio.skip, 0x10000];
  words.forEach((word, i) => result.setUint32(at + 4 * i, word));
  return out;
}
