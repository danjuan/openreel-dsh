import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { failure } from "./broker.js";

const MAX_SRT = 1024 * 1024;
const invalidEndpoint = () => failure("caption-endpoint", "Enter a permitted caption service address.");
const invalidSrt = () => failure("caption-srt", "The subtitle service returned invalid or oversized subtitles.");

// A user-configured service may run on the LAN. Never send audio to metadata
// services or to reserved, non-routable destinations, including DNS answers.
function subnets(entries) {
  const list = new BlockList();
  for (const entry of entries) {
    const [address, bits] = entry.split("/");
    list.addSubnet(address, Number(bits), isIP(address) === 6 ? "ipv6" : "ipv4");
  }
  return list;
}

const local = subnets(["127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",
  "100.64.0.0/10", "::1/128", "fc00::/7"]);
const reserved = subnets(["0.0.0.0/8", "100.100.100.200/32", "169.254.0.0/16", "192.0.0.0/24",
  "192.0.2.0/24", "192.31.196.0/24", "192.52.193.0/24", "192.88.99.0/24", "192.175.48.0/24",
  "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3", "fd00:ec2::254/128",
  "2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20"]);
const globalV6 = subnets(["2000::/3"]);

function permitted(address, secure) {
  const family = isIP(address);
  const type = family === 6 ? "ipv6" : "ipv4";
  if (!family || reserved.check(address, type)) return false;
  return local.check(address, type) || (secure && (family === 4 || globalV6.check(address, type)));
}

const hostname = url => url.hostname.replace(/^\[|\]$/g, "");

export function normalizeEndpoint(value) {
  if (typeof value !== "string" || value.length > 2048 || /[\x00-\x20\x7f@?#\\]/.test(value) ||
      !/^https?:\/\/[^/]+(?:\/transcribe|\/)?$/i.test(value)) throw invalidEndpoint();
  let url;
  try { url = new URL(value); } catch { throw invalidEndpoint(); }
  const host = hostname(url);
  if (!host || url.port === "0" || !["/", "/transcribe"].includes(url.pathname) ||
      ["", "metadata", "metadata.google.internal", "instance-data"].includes(host.replace(/\.+$/, "")) ||
      (isIP(host) && !permitted(host, url.protocol === "https:"))) throw invalidEndpoint();
  return url.origin;
}

async function destination(host, allowPublic, signal) {
  if (isIP(host)) {
    if (!permitted(host, allowPublic)) throw invalidEndpoint();
    return host;
  }
  const pending = Promise.withResolvers();
  const stop = () => pending.reject(signal.reason);
  signal.addEventListener("abort", stop, { once: true });
  try {
    lookup(host, { all: true, order: "ipv4first" }).then(pending.resolve, pending.reject);
    const addresses = await pending.promise;
    if (!addresses.length || !addresses.every(({ address }) => permitted(address, allowPublic))) throw invalidEndpoint();
    return addresses[0].address;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

// The editor writes a finalized STREAMINFO block with the actual sample count.
function audioDuration(audio) {
  const invalid = () => failure("caption-audio", "Expected up to five minutes of 16 kHz mono 16-bit FLAC.");
  if (!Buffer.isBuffer(audio) || audio.length <= 42 || audio.length >= 16 * 1024 * 1024 ||
      audio.readUInt32BE(0) !== 0x664c6143 || (audio[4] & 127) !== 0 || audio.readUIntBE(5, 3) !== 34) throw invalid();
  const info = audio.readBigUInt64BE(18);
  const samples = Number(info & ((1n << 36n) - 1n));
  if ((info >> 44n) !== 16000n || ((info >> 41n) & 7n) !== 0n || ((info >> 36n) & 31n) !== 15n ||
      samples < 1 || samples > 300 * 16000) throw invalid();
  return samples / 16000;
}

const timecode = String.raw`\d{2}:[0-5]\d:[0-5]\d,\d{3}`;
const timing = new RegExp(`^(${timecode})[ \\t]+-->[ \\t]+(${timecode})[ \\t]*$`);
function seconds(value) {
  const [h, m, s, ms] = value.split(/[:,]/).map(Number);
  return ((h * 3600 + m * 60 + s) * 1000 + ms) / 1000;
}

// Service replies are all-or-nothing. Importing a partial transcript could
// replace a good set of existing captions with an incomplete one.
function parseSrt(bytes, duration) {
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replaceAll("\r\n", "\n"); }
  catch { throw invalidSrt(); }
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(text)) throw invalidSrt();
  if (!text.trim()) throw failure("caption-empty", "No usable subtitles were returned.");
  const blocks = text.trim().split(/\n(?:[ \t]*\n)+/);
  if (blocks.length > 500) throw invalidSrt();
  return blocks.map(block => {
    const [index, line, ...lines] = block.split("\n");
    const times = timing.exec(line);
    if (!/^0*[1-9]\d*$/.test(index) || !times) throw invalidSrt();
    const startTime = seconds(times[1]);
    const endTime = seconds(times[2]);
    const cue = lines.join("\n").trim();
    if (startTime >= endTime || endTime > duration || !cue || cue.length > 4096 ||
        lines.some(part => timing.test(part))) throw invalidSrt();
    return { startTime, endTime, text: cue };
  });
}

async function readResponse(response) {
  const { statusCode: status, headers } = response;
  if (status >= 300 && status < 400) throw failure("caption-redirect", "Use the direct caption service address.");
  if (status !== 200) {
    const code = [400, 422, 500].includes(status) ? "caption-http-" + status : "caption-http";
    throw failure(code, "The caption service could not process the request.");
  }
  if (!/^application\/x-subrip(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?\s*$/i.test(headers["content-type"]) ||
      (headers["content-encoding"] ?? "identity").toLowerCase() !== "identity" ||
      Number(headers["content-length"]) > MAX_SRT) throw invalidSrt();
  const chunks = [];
  let length = 0;
  for await (const chunk of response) {
    length += chunk.length;
    if (length > MAX_SRT) throw invalidSrt();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

export async function transcribe(endpoint, audio, language, callerSignal, intranetOnly = false) {
  const url = new URL(normalizeEndpoint(endpoint));
  const host = hostname(url);
  const secure = url.protocol === "https:";
  const duration = audioDuration(audio);
  if (!["auto", "zh", "en"].includes(language)) throw failure("caption-language", "Invalid caption language.");
  const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(600_000)]);
  let response;
  try {
    signal.throwIfAborted();
    // Even HTTPS must resolve exclusively to LAN addresses for automatic jobs.
    const address = await destination(host, secure && !intranetOnly, signal);
    signal.throwIfAborted();
    const boundary = "openreel-" + randomBytes(18).toString("hex");
    const lang = language === "auto" ? "" :
      `--${boundary}\r\nContent-Disposition: form-data; name="language"\r\n\r\n${language}\r\n`;
    const head = Buffer.from(`${lang}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="clip.flac"\r\nContent-Type: audio/flac\r\n\r\n`);
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    // Pin the approved address for the single request. Keep the original
    // Host and TLS server name for virtual hosts and certificate checks.
    response = await new Promise((resolve, reject) => {
      const request = secure ? httpsRequest : httpRequest;
      const req = request({
        hostname: address, port: url.port || undefined, method: "POST", path: "/transcribe",
        agent: false, signal, ...(secure && !isIP(host) ? { servername: host } : {}),
        headers: {
          Host: url.host, Accept: "application/x-subrip", "Accept-Encoding": "identity",
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "Content-Length": head.length + audio.length + tail.length,
        },
      }, resolve);
      req.once("error", reject);
      req.write(head);
      req.write(audio);
      req.end(tail);
    });
    const bytes = await readResponse(response);
    signal.throwIfAborted();
    return { cues: parseSrt(bytes, duration), srt: bytes.toString("utf8") };
  } catch (error) {
    if (signal.aborted) {
      if (signal.reason?.name === "TimeoutError") throw failure("caption-timeout", "Caption generation timed out.");
      throw failure("caption-cancelled", "Caption generation was cancelled.");
    }
    if (error?.code?.startsWith?.("openreel/")) throw error;
    throw failure("caption-connection", "Could not connect to the caption service. Check the address, LAN or VPN.");
  } finally {
    response?.destroy();
  }
}
