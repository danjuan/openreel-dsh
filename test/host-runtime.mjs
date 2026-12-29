// DSH_RUNTIME_ROOT=/path/to/dsh node --test test/host-runtime.mjs
// Loads the real DSH plugins in isolated Cordis contexts. No sockets or model calls.
import { test } from "node:test";
import { createRequire } from "node:module";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import * as openreel from "../src/host/index.js";
import { readScope, serveEditor } from "../src/client/connection.js";
import { createCaptionBridge } from "../src/client/captions.js";
import { planEdit } from "../src/edits/index.js";

const runtime = process.env.DSH_RUNTIME_ROOT;
test("DSH native tool batch crosses the authenticated Connection RPC transport", {
  skip: runtime ? false : "Set DSH_RUNTIME_ROOT to the DSH directory containing node_modules.",
}, async t => {
  const require = createRequire(resolve(runtime, "package.json"));
  const load = name => import(pathToFileURL(require.resolve("@deepseek-ai/" + name)));
  const { Context } = await load("cordis");
  const host = new Context();
  const client = new Context();
  t.after(async () => {
    await client.fiber.dispose();
    await host.fiber.dispose();
  });

  const routes = new Map();
  let declaration;
  host.provide("systemPrompt", { tools: fn => { declaration = fn; } });
  host.provide("agents", {});
  host.provide("workingDirectory", { host: () => undefined, ensure: async () => "/fixtures" });
  const synthetic = Buffer.alloc(700000, "chat-media");
  host.provide("attachments", {
    imageLimits: { maxMessageImageBytes: 1024 },
    async *readFileStream(ref, signal) {
      assert.equal(ref.name, "upload.mov");
      for (let i = 0; i < synthetic.length; i += 65536) {
        signal.throwIfAborted();
        yield synthetic.subarray(i, i + 65536);
      }
    },
  });
  const info = { version: "test-1", bytes: 4, absolutePath: "/fixtures/dragged video.mp4" };
  host.provide("workspaceFiles", {
    async scopeOf(sessionId) { return { sessionId, roots: [{ host: { kind: "local" }, rootDir: "/fixtures" }] }; },
    async stat(_scope, { path }) { assert.equal(path, info.absolutePath); return info; },
    async readBytes(_scope, { path }, { range }) {
      assert.equal(path, info.absolutePath);
      return { ...info, offset: range.offset, eof: true, data: Buffer.from("path") };
    },
  });
  host.provide("workspaceRegistry", { resolveBySession: id => id === "test" ? { id: "project" } : undefined });
  host.provide("webServer", { register(route) {
    routes.set(route.path, route);
    return () => routes.delete(route.path);
  } });
  await host.plugin((await load("dsh-tools")).default);
  await host.plugin(await load("dsh-tool-registry-native"));
  await host.plugin(await load("dsh-client-connection"));
  await host.plugin((await load("dsh-skill")).default);
  await host.plugin(await load("dsh-tool-skill"));
  const plugin = host.plugin(openreel);
  await plugin;
  const channel = routes.get("/openreel");
  assert.equal(channel?.auth, "required");
  const { Session } = await load("dsh-session-store");
  const { ArraySessionData } = await load("dsh-session-data");
  const { checkSessionLog, buildSessionHeader } = await load("dsh-session");
  const { createUserMessage } = await load("dsh-llm");
  const { formatFileMention } = await load("dsh-file-reference");
  const log = checkSessionLog("test", buildSessionHeader("test"), undefined, undefined, "snapshot");
  const session = Session.fromData(new ArraySessionData(log, {}), { mode: "create" });
  session.append("turn/start", { turn: 1 });
  const prompt = createUserMessage({
    source: { kind: "user", rpcId: "test" },
    content: [
      { type: "text", text: formatFileMention({ path: info.absolutePath, kind: "file" }, false) +
        " @[剪辑专家](dsh-plugin:dsh-plugin-openreel) 给这两个视频都加字幕" },
      { type: "file", attachment: { name: "upload.mov", attachmentId: "a".repeat(64), bytes: synthetic.length } },
    ],
  });
  const agent = { id: "agent", session };
  const declarations = declaration({ scope: agent });
  for (const name of ["skill", "openreel"]) assert.ok(declarations.schemas.some(tool => tool.name === name));
  const catalog = await host.skills.list({ scope: agent });
  assert.equal(catalog.filter(skill => skill.name === "openreel-editing" && skill.invocation.modelInvocable).length, 1);
  const beforeStep = messages => host.waterfall("agent/pre-step", {
    agent, messages, signal: AbortSignal.timeout(5_000), turn: 1, step: 1,
  }, async () => ({ kind: "enter", messages }));
  const skillsIn = result => result.messages.filter(m =>
    m.source.kind === "skill-invocation" && m.source.name === "openreel-editing");
  const prepare = text => beforeStep([createUserMessage({
    source: { kind: "user", rpcId: "compare" }, content: [{ type: "text", text }],
  })]);
  const slash = skillsIn(await prepare("/openreel-editing 给视频加字幕"));
  assert.equal(slash.length, 1);
  const step = await beforeStep([prompt]);
  assert.equal(step.messages[0], prompt);
  const injected = skillsIn(step);
  assert.equal(injected.length, 1);
  assert.deepEqual(injected[0].source, slash[0].source);
  assert.deepEqual(injected[0].content, slash[0].content);
  assert.notEqual(injected[0].id, prompt.id);
  assert.equal(skillsIn(await prepare("@[剪辑专家](dsh-plugin:dsh-plugin-openreel) /openreel-editing 修改字幕")).length, 1);
  assert.equal(skillsIn(await prepare("请帮我@[剪辑专家](dsh-plugin:dsh-plugin-openreel)导出视频")).length, 1);
  assert.equal(skillsIn(await prepare("给视频加字幕")).length, 0);
  for (const message of step.messages) session.append("user/message", message, { surfaceOp: "append" });
  assert.equal(skillsIn(await beforeStep([])).length, 0);
  const { installConnection } = await load("dsh-client-connection/client");
  // In-memory HTTP requests retain DSH's request/response envelope, peer and codecs.
  installConnection(client, { transport: {
    async fetch(path, init) {
      const req = Object.assign(Readable.from([Buffer.from(init.body)]), {
        url: "/" + path, method: init.method, headers: init.headers,
      });
      let responseInit;
      const parts = [];
      const res = Object.assign(new EventEmitter(), {
        writeHead(status, headers) { responseInit = { status, headers }; },
        write(chunk) { parts.push(chunk); return true; },
        end() { this.writableEnded = true; },
      });
      const disconnect = () => res.emit("close");
      init.signal?.addEventListener("abort", disconnect, { once: true });
      try {
        await channel.handler(req, res, host.connection.browserPeer);
      } finally {
        init.signal?.removeEventListener("abort", disconnect);
      }
      return new Response(Buffer.concat(parts), responseInit);
    },
  } });

  const signal = AbortSignal.timeout(12_000);
  const scope = await readScope(client.connection, agent.session.id, signal);
  assert.equal(scope.workspaceId, "project");
  const opened = new AbortController();
  let project = {
    name: "Test", timeline: { tracks: [] },
    mediaLibrary: { items: [{ id: "intro", type: "video", name: "intro.mp4", metadata: { duration: 10 } }] },
  };
  let revision = 0;
  const captionCalls = [];
  const live = serveEditor(client.connection, scope, {
    async execute(command, options) {
      if (["caption_start", "job", "auto_caption"].includes(command.action)) {
        assert.equal(Object.hasOwn(command, "captionIntent"), false);
        captionCalls.push({ command, intent: options.captionIntent });
        if (command.action === "auto_caption") throw new Error("Test cancellation");
        return { action: command.action, revision, jobId: "batch", kind: "caption",
          clipId: command.clipIds?.[0] ?? command.clipId ?? "first",
          status: options.captionIntent ? "running" : "awaiting_upload" };
      }
      assert.equal(options.captionIntent, undefined);
      const plan = planEdit(project, revision, command);
      if (plan.review) throw new Error("User declined.");
      if (plan.project) {
        assert.equal(await options.isActive(), true);
        project = plan.project;
        revision = plan.result.revision;
      }
      return plan.result;
    },
  }, opened.signal).catch(error => {
    if (!opened.signal.aborted) throw error;
  });
  t.after(() => opened.abort());
  const run = async (args, name = "openreel") => {
    const calls = [{ type: "tool_call", name, id: crypto.randomUUID(), arguments: JSON.stringify(args) }];
    const { results } = await host.tools.execute({ calls, agent, signal });
    return results[0].result;
  };
  const offered = await run({ action: "inputs" });
  assert.equal(offered.isError, false, JSON.stringify(offered));
  assert.deepEqual(offered.value.inputs.map(input => input.name), ["dragged video.mp4", "upload.mov"]);
  assert.doesNotMatch(JSON.stringify(offered), /fixtures|attachmentId|base64/);
  const reader = createCaptionBridge(client.connection, scope, opened.signal);
  const [desktop, upload] = offered.value.inputs;
  const path = await reader.readInput(desktop.inputId, 0, signal);
  assert.equal(path.done, true);
  assert.equal(Buffer.from(path.base64, "base64").toString(), "path");
  const part = await reader.readInput(upload.inputId, 0, signal);
  assert.equal(part.done, false);
  const bytes = Buffer.from(part.base64, "base64");
  const rest = await reader.readInput(upload.inputId, bytes.length, signal);
  assert.equal(rest.done, true);
  assert.ok(Buffer.concat([bytes, Buffer.from(rest.base64, "base64")]).equals(synthetic));
  assert.equal((await run({ action: "read", sessionId: "other" })).isError, true);
  const snapshot = await run({ action: "read" });
  assert.equal(snapshot.isError, false, JSON.stringify(snapshot));
  assert.equal(snapshot.value.media[0].id, "intro");
  const first = await run({ action: "insert", mediaId: "intro", expectedRevision: 0 });
  const clipId = first.value.tracks[0].clips[0].id;
  const outcome = await run({ action: "trim", expectedRevision: 1, clipId, duration: 5 });
  assert.equal(outcome.isError, false, JSON.stringify(outcome));
  assert.equal(outcome.value.duration, 5);
  assert.deepEqual(JSON.parse(outcome.content[0].text), outcome.value);
  const declined = await run({ action: "delete", expectedRevision: 2, clipId });
  assert.equal(declined.isError, true);
  assert.equal((await run({ action: "read" })).value.revision, 2);
  assert.equal(project.timeline.tracks[0].clips[0].duration, 5);
  const captions = { action: "caption_start", expectedRevision: 2, clipIds: [clipId, "second"] };
  const started = await run(captions);
  assert.equal(started.isError, false, JSON.stringify(started));
  assert.equal(started.value.status, "running");
  const [{ intent, command }] = captionCalls;
  assert.match(intent, /^[0-9a-f]{64}$/);
  assert.deepEqual(command, captions);
  assert.ok(!JSON.stringify(started).includes(intent));
  const status = { action: "job", operation: "status", jobId: "batch" };
  assert.equal((await run(status)).isError, false);
  assert.equal(captionCalls.at(-1).intent, undefined);
  assert.equal((await run({ ...status, operation: "resume" })).isError, false);
  assert.equal(captionCalls.at(-1).intent, intent);
  assert.equal((await run({ action: "auto_caption", clipId, expectedRevision: 2 })).isError, true);
  assert.equal(captionCalls.at(-1).command.action, "auto_caption");
  assert.equal(captionCalls.at(-1).intent, intent);
  const review = await prepare('先预览，@[剪辑专家](dsh-plugin:dsh-plugin-openreel) 先让我确认\n> @"给视频加字幕.mp4"');
  assert.equal(skillsIn(review).length, 1);
  for (const message of review.messages) session.append("user/message", message, { surfaceOp: "append" });
  assert.deepEqual((await run({ action: "inputs" })).value.inputs, []);
  assert.equal((await run({ action: "caption_start", expectedRevision: 2, clipId })).value.status, "awaiting_upload");
  assert.equal(captionCalls.at(-1).intent, undefined);
  // The model-facing loader is still available independently of @mentions.
  const skill = await run({ name: "openreel-editing" }, "skill");
  assert.equal(skill.isError, false, JSON.stringify(skill));
  assert.match(skill.value.content, /inputs[\s\S]*import_media[\s\S]*caption_start/);
  assert.match(skill.value.content, /clipIds[\s\S]*intranet[\s\S]*jobId/);
  assert.deepEqual(skill.content, injected[0].content);
  opened.abort();
  await live;

  await plugin.dispose();
  assert.equal(skillsIn(await beforeStep([prompt])).length, 0);
  assert.equal(await host.skills.get("openreel-editing"), undefined);
  assert.equal(routes.has("/openreel"), false);
  assert.equal(host.tools.get("openreel"), undefined);
});
