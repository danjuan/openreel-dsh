import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import dns from "node:dns/promises";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";
import { normalizeEndpoint, transcribe } from "../src/host/caption-service.js";
import { createCaptionBridge } from "../src/client/captions.js";

const srt = "\uFEFF1\r\n00:00:00,100 --> 00:00:00,400\r\n字幕\r\nsecond line\r\n";
const headers = { "Content-Type": "application/x-subrip; charset=utf-8" };
const error = name => ({ code: "openreel/caption-" + name });

// A STREAMINFO test vector with the selected sample count and a dummy frame.
function audio(samples = 6400, rate = 16000) {
  const bytes = Buffer.alloc(64);
  bytes.write("fLaC");
  bytes[4] = 128;
  bytes[7] = 34;
  bytes.writeBigUInt64BE((BigInt(rate) << 44n) | (15n << 36n) | BigInt(samples), 18);
  return bytes;
}

async function serve(t, handler) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test("caption addresses allow LAN and HTTPS services and exclude metadata and reserved addresses", () => {
  assert.equal(normalizeEndpoint("https://sub.example.com:443/transcribe"), "https://sub.example.com");
  assert.equal(normalizeEndpoint("http://192.168.1.77:8080/"), "http://192.168.1.77:8080");
  assert.equal(normalizeEndpoint("http://[::1]:8000"), "http://[::1]:8000");
  for (const address of [null, "", "http://", "file:///tmp/srt", "http://u:p@host", "http://host:0",
    "http://host?key=a", "http://host#foo", "http://host/x", "http://host/x/../transcribe", "http://a b",
    "https://metadata.google.internal.", "https://instance-data", "https://169.254.169.254",
    "https://[::ffff:169.254.169.254]", "https://[fd00:ec2::254]", "https://100.100.100.200",
    "https://0.0.0.0", "https://[::]", "https://[ff02::1]", "https://[2001:db8::1]",
    "https://198.18.0.1", "https://224.0.0.1", "http://8.8.8.8"]) {
    assert.throws(() => normalizeEndpoint(address), error("endpoint"), String(address));
  }
});

test("automatic captions enforce intranet-only destinations across bridge, settings, literals and changing DNS", async t => {
  const { createCaptions } = await import("../src/host/captions.js");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const home = await mkdtemp(join(tmpdir(), "openreel-intranet-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const scope = { sessionId: "session", workspaceId: "workspace" };
  const host = createCaptions(() => scope, home, join(home, ".dsh"));
  const signal = AbortSignal.timeout(5000);
  const bridge = createCaptionBridge({ rpc: { async call(channel, method, data, active) {
    assert.equal(channel, "/openreel");
    assert.equal(method, "captions");
    return { ok: true, value: await host.handle(data, active) };
  } } }, scope, signal);
  let uploads = 0;
  const url = await serve(t, (req, res) => {
    uploads++;
    req.resume();
    res.writeHead(200, headers).end(srt);
  });
  let addresses = ["127.0.0.1"];
  const lookup = t.mock.method(dns, "lookup", async () => addresses.map(address => ({ address })));
  const send = t.mock.method(https, "request", () => { throw new Error("No external network"); });
  syncBuiltinESMExports();
  t.after(() => { lookup.mock.restore(); send.mock.restore(); syncBuiltinESMExports(); });
  let { version } = await bridge.settings(signal);
  const configure = async endpoint => { ({ version } = await bridge.configure(version, endpoint, signal)); };
  const automatic = () => bridge.transcribe(version, audio(), "zh", signal, true);
  await configure(url.replace("127.0.0.1", "captions.test"));
  assert.equal((await automatic()).cues.length, 1);
  addresses = ["127.0.0.1", "8.8.8.8"];
  await assert.rejects(automatic(), error("endpoint"));
  await configure("https://captions.test");
  await assert.rejects(automatic(), error("endpoint"));
  await configure("https://8.8.8.8");
  await assert.rejects(automatic(), error("endpoint"));
  assert.equal(uploads, 1);
  assert.equal(send.mock.callCount(), 0);
  // Only a manually approved request retains the existing HTTPS option.
  await assert.rejects(bridge.transcribe(version, audio(), "zh", signal), error("connection"));
  assert.equal(send.mock.callCount(), 1);
});

test("caption uploads contain only clip.flac and optional language and return validated clip-relative times", async t => {
  const requests = [];
  const url = await serve(t, async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push({ method: request.method, path: request.url, headers: request.headers, bytes: Buffer.concat(chunks) });
    response.writeHead(200, headers).end(srt);
  });
  for (const language of ["auto", "zh", "en"]) {
    const endpoint = url.replace("127.0.0.1", "localhost") + "/transcribe";
    const result = await transcribe(endpoint, audio(), language, AbortSignal.timeout(3000));
    assert.deepEqual(result, { cues: [{ text: "字幕\nsecond line", startTime: 0.1, endTime: 0.4 }], srt });
    const { method, path, headers: sent, bytes } = requests.at(-1);
    assert.equal(method, "POST");
    assert.equal(path, "/transcribe");
    assert.equal(sent.host, new URL(endpoint).host);
    assert.equal(sent.authorization, undefined);
    assert.equal(sent.accept, "application/x-subrip");
    assert.equal(sent["accept-encoding"], "identity");
    assert.equal(Number(sent["content-length"]), bytes.length);
    const form = await new Response(bytes, { headers: { "content-type": sent["content-type"] } }).formData();
    assert.deepEqual([...form.keys()].sort(), language === "auto" ? ["file"] : ["file", "language"]);
    assert.equal(form.get("language"), language === "auto" ? null : language);
    assert.equal(form.get("file").name, "clip.flac");
    assert.equal(form.get("file").type, "audio/flac");
    assert.deepEqual(Buffer.from(await form.get("file").arrayBuffer()), audio());
  }
  assert.equal(requests.length, 3);
});

test("caption requests reject invalid audio, invalid language and cancellation before sending", async t => {
  let count = 0;
  const url = await serve(t, (_, response) => { count++; response.end(); });
  const signal = AbortSignal.timeout(3000);
  for (const bytes of [Buffer.alloc(0), Buffer.alloc(64), audio(0), audio(300 * 16000 + 1), audio(100, 44100)]) {
    await assert.rejects(transcribe(url, bytes, "zh", signal), error("audio"));
  }
  await assert.rejects(transcribe(url, audio(), "zh\r\n", signal), error("language"));
  await assert.rejects(transcribe(url, audio(), "auto", AbortSignal.abort()), error("cancelled"));
  assert.equal(count, 0);
});

test("caption errors do not retry, follow redirects, leak server content, or import partial subtitles", async t => {
  let respond;
  let count = 0;
  const url = await serve(t, (request, response) => {
    count++;
    request.resume();
    respond(response);
  });
  const cases = [
    ["redirect", res => res.writeHead(307, { Location: url + "/sink" }).end()],
    ...[400, 422, 500, 503].map(status => [status === 503 ? "http" : "http-" + status,
      res => res.writeHead(status).end("private server details")]),
    ["srt", res => res.writeHead(200, { "Content-Type": "text/html" }).end(srt)],
    ["srt", res => res.writeHead(200, { ...headers, "Content-Encoding": "gzip" }).end(srt)],
    ["srt", res => res.writeHead(200, { ...headers, "Content-Length": 1048577 }).end()],
    ["srt", res => { res.writeHead(200, headers).write(Buffer.alloc(1048576)); res.end("!"); }],
    ["empty", res => res.writeHead(200, headers).end(" \n")],
    ...[Buffer.from([255]), srt.replace(",400", ",401"), srt.replace(",100", ",400"), srt + "\ninvalid",
      srt + "2\n00:00:00,100 --> 00:00:00,200\nmissing blank line", srt + "a".repeat(4097),
      Array.from({ length: 501 }, (_, i) => (i + 1) + "\n00:00:00,100 --> 00:00:00,200\nline").join("\n\n"),
    ].map(body => ["srt", res => res.writeHead(200, headers).end(body)]),
  ];
  for (const [code, handler] of cases) {
    respond = handler;
    await assert.rejects(transcribe(url, audio(), "auto", AbortSignal.timeout(3000)), cause => {
      assert.equal(cause.code, error(code).code);
      assert.doesNotMatch(cause.message, /private server details/);
      return true;
    });
  }
  assert.equal(count, cases.length);
});

test("cancellation during response streaming interrupts the request", async t => {
  const abort = new AbortController();
  const url = await serve(t, (request, response) => {
    request.resume();
    response.writeHead(200, headers).write(srt);
    setImmediate(() => abort.abort());
  });
  await assert.rejects(transcribe(url, audio(), "auto", abort.signal), error("cancelled"));
});

test("only the configured version can upload, changing settings stops a job, and disabling persists", async t => {
  const { createCaptions } = await import("../src/host/captions.js");
  const { mkdtemp, mkdir, writeFile, readFile, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const home = await mkdtemp(join(tmpdir(), "openreel-service-test-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const uploaded = Promise.withResolvers();
  const endpoint = await serve(t, request => { request.resume(); uploaded.resolve(); });
  const old = join(home, ".pi-desktop-openreel-preview");
  await mkdir(old);
  const source = join(old, "openreel-caption-service.json");
  await writeFile(source, JSON.stringify({ endpoint }));
  const dir = join(home, ".dsh");
  const scope = sessionId => ({ sessionId, workspaceId: "w" });
  const signal = AbortSignal.timeout(5000);
  const create = () => createCaptions(scope, home, dir);
  const host = create();
  const request = (op, data = {}) => host.handle({ ...scope("s"), op, ...data }, signal);
  const first = await request("settings");
  assert.equal(first.endpoint, null);
  assert.equal(first.suggestedEndpoint, endpoint);
  const input = { audio: audio().toString("base64"), language: "auto", version: first.version };
  await assert.rejects(request("transcribe", { ...input, endpoint }), { code: "openreel/invalid" });
  await assert.rejects(request("configure", { ...input, endpoint, workspaceId: "wrong" }), { code: "openreel/workspace-changed" });
  const saved = await request("configure", { endpoint, version: first.version });
  assert.equal(saved.endpoint, endpoint);
  assert.equal((await create().handle({ ...scope("s"), op: "settings" }, signal)).endpoint, endpoint);
  await assert.rejects(request("transcribe", input), error("changed"));
  const running = request("transcribe", { ...input, version: saved.version });
  const stopped = assert.rejects(running, error("cancelled"));
  await uploaded.promise;
  await request("configure", { endpoint: null, version: saved.version });
  await stopped;
  const disabled = await create().handle({ ...scope("s"), op: "settings" }, signal);
  assert.equal(disabled.endpoint, null);
  assert.equal(disabled.suggestedEndpoint, null);
  assert.deepEqual(JSON.parse(await readFile(source, "utf8")), { endpoint });
});
