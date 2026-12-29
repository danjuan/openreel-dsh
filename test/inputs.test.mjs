import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { createInputs } from "../src/host/inputs.js";

const signal = new AbortController().signal;
const text = value => ({ type: "text", text: value });
const file = (name, bytes) => ({ type: "file", attachment: { name, bytes, attachmentId: "c".repeat(64) } });
const denied = { code: "openreel/input" };
const changed = { code: "openreel/input-changed" };
const unavailable = { code: "openreel/input-unavailable" };

function fixture(t, { session, bytes = Buffer.from("video data"), attachments = {} } = {}) {
  const events = [];
  const append = (type, data) => events.push({ type, data, seq: events.length });
  const prompt = (content, source = { kind: "user" }) => append("user/message", { role: "user", source, content });
  append("turn/start", { turn: 1 });
  session ??= {
    id: "chat", header: {}, firstLiveSeq: 0, get seq() { return events.length; },
    readEvents: async (from, to) => events.slice(from, to),
  };
  const exec = { agent: { session }, signal };
  const owner = { workspaceId: "editing", sessionId: session.id };
  const authority = { sessionId: session.id, roots: [{ host: { kind: "local" }, rootDir: "/project" }] };
  const stats = [];
  const reads = [];
  const workspaceFiles = {
    version: "v1",
    async scopeOf(id) { assert.equal(id, session.id); return authority; },
    async stat(scope, loc) {
      assert.equal(scope, authority);
      stats.push(loc.path);
      return { absolutePath: loc.path, version: this.version, bytes: bytes.length };
    },
    async readBytes(scope, loc, { range: { offset, length } }) {
      assert.equal(scope, authority);
      assert.ok(length > 0 && length <= 512 * 1024);
      reads.push({ path: loc.path, offset });
      const data = bytes.subarray(offset, offset + length);
      return { absolutePath: loc.path, version: this.version, bytes: bytes.length,
        data, offset, eof: offset + data.length === bytes.length };
    },
  };
  const services = { workspaceFiles, attachments };
  const inputs = createInputs({ get: key => services[key] }, id => {
    assert.equal(id, session.id);
    return owner;
  });
  t.after(() => inputs.stop());
  const list = () => inputs.list(exec);
  const read = (inputId, offset = 0, extra = {}, cancel = signal) =>
    inputs.read({ ...owner, inputId, offset, ...extra }, cancel);
  async function collect(inputId) {
    const chunks = [];
    let offset = 0;
    for (;;) {
      const { base64, done, size } = await read(inputId, offset);
      const data = Buffer.from(base64, "base64");
      chunks.push(data);
      assert.ok(data.length <= 512 * 1024);
      offset += data.length;
      if (done) {
        assert.equal(offset, size);
        return Buffer.concat(chunks);
      }
      assert.ok(data.length > 0);
    }
  }
  return { list, read, collect, inputs, exec, owner, workspaceFiles, authority, stats, reads, append, prompt };
}

test("automatic captions require a current, direct owner request and have a stable per-message identity", async t => {
  const f = fixture(t);
  const intent = () => f.inputs.captionIntent(f.exec);
  let previous;
  for (const prompt of [
    '@"/Drop/in one.mp4" @[剪辑专家](dsh-plugin:dsh-plugin-openreel) 给视频加字幕',
    "@剪辑专家 给这个视频加字幕", "@a.mov @b.mp4 给这些视频都加字幕", "帮我对视频进行加字幕",
    "请给这两个视频分别自动生成中文字幕", "批量识别字幕", "转写这几段视频", "继续转写",
    "给这些视频都加上字幕", "麻烦给刚才的3个片段都加字幕", "给这几个视频加字幕，不用再确认，支持撤销就行",
    "给三个视频分别添加中文字幕", "@剪辑专家 给这两条视频加字幕",
    "给视频加字幕，不要再让我确认", "OpenReel intake test 给这个视频加字幕，并打开构图网格。",
    "OpenReel batch test 给这两个视频都加字幕。", "给这个视频加字幕",
    "Please add subtitles to both clips.", "Caption these videos", "Transcribe the audio",
  ]) {
    f.prompt([text(prompt), file("clip.mp4", 2)], { kind: "user", principal: { kind: "owner" } });
    const key = await intent();
    assert.match(key ?? "", /^[a-f0-9]{64}$/u, prompt);
    assert.notEqual(key, previous);
    previous = key;
    f.append("tool/result", { text: "no captions" });
    f.prompt([text("no captions")], { kind: "skill-invocation" });
    assert.equal(await intent(), key);
  }
  f.prompt([text("给这个视频加字幕")], { kind: "user", principal: { kind: "guest" } });
  assert.equal(await intent(), undefined);
  f.prompt([text("给这个视频加字幕")]);
  assert.ok(await intent());
  f.prompt([text("给这个视频加字幕")], { kind: "retry" });
  assert.equal(await intent(), undefined);
  f.prompt([text("给这个视频加字幕")]);
  f.append("turn/end", { turn: 1 });
  assert.equal(await intent(), undefined);
  f.append("turn/start", { turn: 2 });
  f.prompt([text("给这个视频加字幕")], { kind: "skill-invocation" });
  assert.equal(await intent(), undefined);
});

test("filenames, examples, quoted instructions, negation and questions never authorize caption uploads", async t => {
  const f = fixture(t);
  for (const prompt of [
    "", "@剪辑专家 @加字幕.mp4", '@"/Drop/给这个视频加字幕.mp4"', "自动添加字幕.mov",
    "> 给视频加字幕", "\x60给视频加字幕\x60", "~~~\n给视频加字幕\n~~~", "“请给视频加字幕”",
    "翻译：给这个视频加字幕", "请解释以下内容\n给这个视频加字幕", "不要给视频加字幕", "暂时别加字幕",
    "给视频加字幕，但不要上传音频", "给视频加字幕，先预览再保存", "怎么给视频加字幕", "给这个视频加字幕吗？",
    "添加字幕‘早上好’", "添加字幕:早上好", "添加字幕，内容是早上好", "用这个字幕文件给视频加字幕",
    "给这个视频加字幕 @captions.vtt", '请给视频加字幕 @"/Drop/现有 字幕.srt"',
    "OpenReel intake test 打开字幕审核面板，等待我确认后再发送原声，并打开构图网格。",
    "Please do not add subtitles.", "Can you add subtitles?", "How do I add captions", "subtitle settings",
    "add subtitles.mp4", "Add subtitles, wait for review", "Display this sentence: add subtitles.",
  ]) {
    f.prompt([text(prompt), file("给视频加字幕.mp4", 2)]);
    f.prompt([text("给视频加字幕")], { kind: "notice" });
    assert.equal(await f.inputs.captionIntent(f.exec), undefined, prompt);
  }
  f.prompt([file("现有字幕.srt", 2), text("给它加字幕")]);
  assert.equal(await f.inputs.captionIntent(f.exec), undefined);
  f.prompt([text("给这个视频加字幕")]);
  const pending = f.inputs.captionIntent(f.exec);
  f.prompt([text("取消")]);
  await assert.rejects(pending, changed);
});

test("only direct desktop file mentions grant access, with bounded reads and private paths", async t => {
  const data = Buffer.alloc(960123, "video");
  const f = fixture(t, { bytes: data });
  f.prompt([text('@" /invalid " @"' + resolve("/Drop", "中文 片段.MP4") + '" @shots/b.mp3 @./shots/b.mp3 ' +
    '@[剪辑专家](dsh-plugin:dsh-plugin-openreel) 给视频加字幕\n' +
    'mail@example.mp4 /unmarked.mp4 @a.md @../bad.mp4 @/directory.mp4/ @https://example.org/no.mov ' +
    '@//server/no.mp4\n> @quote.wav\n~~~\n@code.mov\n~~~\n`ignore @inline.mp4 here`')]);
  f.prompt([text("@ignored.mp4")], { kind: "skill-invocation" });
  for (let i = 0; i < 40; i++) f.append("tool/result", { text: "@untrusted.mp4" });
  const result = await f.list();
  assert.equal(result.inputs.length, 2);
  assert.deepEqual(f.stats, [resolve("/Drop", "中文 片段.MP4"), resolve("/project/shots/b.mp3")]);
  assert.deepEqual(f.reads, []);
  const [a, b] = result.inputs;
  assert.equal(a.name, "中文 片段.MP4");
  assert.equal(a.type, "video/mp4");
  assert.equal(b.type, "audio/mpeg");
  assert.doesNotMatch(JSON.stringify(result), /Drop|project|shots|version|attachmentId/);
  assert.deepEqual(await f.list(), result);
  f.append("step/start", { turn: 1, step: 3 });
  assert.deepEqual(await f.collect(a.inputId), data);
  assert.ok(f.reads.length > 1);
});

test("subtitle attachments and mentions expose identifiers without transcript or path", async t => {
  const data = Buffer.from("1\n00:00:00,000 --> 00:00:01,000\nprivate words\n");
  const f = fixture(t, { bytes: data, attachments: { async *readFileStream() { yield data; } } });
  f.prompt([file("titles.SRT", data.length), text('@"/private dir/track.vtt" @ignored.txt')]);
  const result = await f.list();
  assert.deepEqual(result.inputs.map(item => item.type), ["application/x-subrip", "text/vtt"]);
  assert.doesNotMatch(JSON.stringify(result), /private|attachmentId|words/);
  for (const { inputId } of result.inputs) assert.deepEqual(await f.collect(inputId), data);
});

test("the current owner, turn, message and workspace bound the input grant", async t => {
  const f = fixture(t);
  f.prompt([text("@ok.mp4")], { kind: "user", principal: { kind: "owner" } });
  const { inputId } = (await f.list()).inputs[0];
  for (const changes of [{ path: "/etc/other" }, { workspaceId: "elsewhere" }, { sessionId: "other" },
    { inputId: "ok.mp4" }, { offset: -1 }, { offset: 1 }, { offset: 0.5 }]) {
    await assert.rejects(f.read(inputId, 0, changes), denied);
  }
  f.owner.workspaceId = "other";
  await assert.rejects(f.read(inputId, 0, { workspaceId: "editing" }), denied);
  f.owner.workspaceId = "editing";
  f.prompt([text("no new reference")]);
  await assert.rejects(f.read(inputId), denied);
  assert.deepEqual(await f.list(), { inputs: [] });
  f.prompt([file("guest.mp4", 5), text("@guest.mp4")], { kind: "user", principal: { kind: "guest" } });
  assert.deepEqual(await f.list(), { inputs: [] });
  f.prompt([text("@active.mp4")]);
  const next = (await f.list()).inputs[0];
  f.append("turn/end", { turn: 1 });
  await assert.rejects(f.read(next.inputId), denied);
  f.append("turn/start", { turn: 2 });
  f.prompt([text("@ignored.mp4")], { kind: "runtime-context" });
  assert.deepEqual(await f.list(), { inputs: [] });
  assert.deepEqual(f.reads, []);
  f.exec.agent.session.header.origin = "subagent";
  await assert.rejects(f.list(), denied);
});

test("attachment stream is sequential, verifies the last chunk, and closes on stop", async t => {
  const data = Buffer.alloc(1024093, "media");
  let closed = 0;
  let corrupt = false;
  const f = fixture(t, { attachments: {
    async *readFileStream(ref, lifetime) {
      assert.equal(ref.name, "voice.mov");
      try {
        for (let pos = 0; pos < data.length; pos += 65536) {
          lifetime.throwIfAborted();
          yield data.subarray(pos, pos + 65536);
        }
        if (corrupt) throw new Error("corrupt private storage path");
      } finally { closed++; }
    },
    async readImage(ref) { return { ref, data: Buffer.from("image") }; },
  } });
  f.prompt([file("voice.mov", data.length), file("notes.md", 42),
    { type: "image", attachment: { attachmentId: "a".repeat(64), mediaType: "image/png", bytes: 5 } }]);
  const { inputs } = await f.list();
  assert.deepEqual(inputs.map(input => input.name), ["voice.mov", "image.png"]);
  assert.doesNotMatch(JSON.stringify(inputs), /attachmentId|cccccccccc/);
  assert.deepEqual(await f.collect(inputs[1].inputId), Buffer.from("image"));
  const { inputId } = inputs[0];
  assert.deepEqual(await f.collect(inputId), data);
  assert.equal(closed, 1);
  corrupt = true;
  await assert.rejects(f.collect(inputId), unavailable);
  assert.equal(closed, 2);
  corrupt = false;
  assert.equal((await f.read(inputId)).done, false);
  await assert.rejects(f.read(inputId), denied);
  f.inputs.stop("chat");
  await assert.rejects(f.read(inputId), denied);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, 3);
});

test("changed versions, execution hosts and incomplete listings fail closed", async t => {
  const f = fixture(t);
  f.prompt([text("@file.mp4")]);
  const { inputId } = (await f.list()).inputs[0];
  f.workspaceFiles.version = "v2";
  await assert.rejects(f.read(inputId), changed);
  const next = (await f.list()).inputs[0];
  assert.notEqual(next.inputId, inputId);
  f.authority.roots[0].rootDir = "/new";
  await assert.rejects(f.read(next.inputId), changed);
  f.authority.roots[0].host = { kind: "exec-host", id: "remote" };
  await assert.rejects(f.list(), unavailable);
  f.authority.roots[0].host = { kind: "local" };
  f.workspaceFiles.stat = async () => { throw new Error("private path inside provider error"); };
  await assert.rejects(f.list(), unavailable);
  await assert.rejects(f.list(), unavailable);
});

test("an in-flight read cannot outlive its RPC, current owner message or editor", async t => {
  for (const reason of ["cancel", "replace", "stop"]) {
    const f = fixture(t);
    f.prompt([text("@ok.mp4")]);
    const { inputId } = (await f.list()).inputs[0];
    const controller = new AbortController();
    const original = f.workspaceFiles.readBytes;
    f.workspaceFiles.readBytes = async function (...args) {
      if (reason === "cancel") controller.abort();
      if (reason === "replace") f.prompt([text("next message")]);
      if (reason === "stop") f.inputs.stop();
      return original.apply(this, args);
    };
    const error = reason === "replace" ? denied : reason === "stop" ? unavailable : { name: "AbortError" };
    await assert.rejects(f.read(inputId, 0, {}, controller.signal), error);
  }
});

// Use the runtime's actual envelope, reference grammar, Session append and
// async log reader. No installed workspace, file, network or model is opened.
const runtime = process.env.DSH_RUNTIME_ROOT;
test("DSH Session admits file/image blocks and native desktop mentions", {
  skip: runtime ? false : "Set DSH_RUNTIME_ROOT to an unpacked Harness runtime.",
}, async t => {
  const require = createRequire(resolve(runtime, "package.json"));
  const load = name => import(pathToFileURL(require.resolve("@deepseek-ai/dsh-" + name)));
  const { createUserMessage } = await load("llm");
  const { formatFileMention } = await load("file-reference");
  const { Session } = await load("session-store");
  const { buildSessionHeader, checkSessionLog } = await load("session");
  const { ArraySessionData } = await load("session-data");
  const id = "synthetic";
  const log = checkSessionLog(id, buildSessionHeader(id), undefined, undefined, "snapshot");
  const session = Session.fromData(new ArraySessionData(log, {}), { mode: "create" });
  const f = fixture(t, { session, attachments: {
    async *readFileStream() { yield Buffer.from("upload"); },
  } });
  const mention = formatFileMention({ path: "/Drop/in one.mp4", kind: "file" }, false);
  session.append("turn/start", { turn: 1 });
  session.append("user/message", createUserMessage({
    source: { kind: "user", rpcId: "test" },
    content: [text(mention + " @[剪辑专家](dsh-plugin:dsh-plugin-openreel) 给视频加字幕"),
      file("two.mov", 6), { type: "image", attachment: { attachmentId: "a".repeat(64), mediaType: "image/png",
        name: "three.png", bytes: 5, width: 1, height: 1 } }],
  }), { surfaceOp: "append" });
  session.append("user/message", createUserMessage({ source: { kind: "skill-invocation", name: "test", form: "instructions" },
    content: [text("@ignored.mov")] }), { surfaceOp: "append" });
  const { inputs } = await f.list();
  assert.deepEqual(inputs.map(input => input.name), ["in one.mp4", "two.mov", "three.png"]);
  assert.equal((await f.collect(inputs[0].inputId)).toString(), "video data");
  assert.equal((await f.collect(inputs[1].inputId)).toString(), "upload");
});
