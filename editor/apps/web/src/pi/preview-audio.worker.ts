import { remapSamples, type PcmWindow } from "@openreel/core/audio/clip-audio-time";

const port = self as unknown as {
  onmessage: (event: MessageEvent<PcmWindow>) => void;
  postMessage: (data: Float32Array[] | null, transfer: ArrayBuffer[]) => void;
};

port.onmessage = async ({ data }) => {
  try {
    const output = data.channels.map(() => new Float32Array(data.frames));
    await remapSamples(data, output);
    port.postMessage(output, output.map(channel => channel.buffer));
  } catch {
    port.postMessage(null, []);
  }
};
