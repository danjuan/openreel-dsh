import { test } from "node:test";
import assert from "node:assert/strict";
import { apply } from "../src/host/index.js";
import { editingSkill } from "../src/host/skill.js";

const owner = { principal: { kind: "owner" } };
const read = { action: "read" };
const trim = { action: "trim", clipId: "second", duration: 5, expectedRevision: 4 };
const remove = { action: "delete", clipId: "first", expectedRevision: 5 };

// The only stubs are the DSH plugin entry points and its authenticated RPC transport.
function harness(t) {
  let tool, rpc, dispose, stop, beforeStep;
  const workspaces = new Map([["a", "alpha"], ["b", "alpha"], ["c", "beta"]]);
  apply({
    tools: { register(value) { tool = value; } },
    connection: { rpc: { handle(channel, handler) {
      assert.equal(channel, "/openreel");
      rpc = handler;
    } } },
    workspaceRegistry: { resolveBySession: id => ({ id: workspaces.get(id) }) },
    effect(fn) { dispose = fn(); },
    on(event, fn, options) {
      if (event === "agent/pre-step") {
        assert.equal(options.prepend, true);
        beforeStep = fn;
        return;
      }
      assert.equal(event, "workspace/session-stop");
      stop = fn;
    },
  });
  t.after(dispose);
  const call = (args, sessionId = "a", signal = new AbortController().signal) =>
    tool.execute(args, { agent: { session: { id: sessionId } }, signal });
  const panel = (sessionId = "a", clientId = "panel") => {
    const scope = { sessionId, clientId, workspaceId: workspaces.get(sessionId) ?? "" };
    return async (op, details = {}, signal = new AbortController().signal) => {
      const response = await rpc("exchange", { ...scope, op, ...details }, signal, owner);
      if (!response.ok) throw Object.assign(new Error(response.error.message), { code: response.error.code });
      return response.value;
    };
  };
  const step = (messages, decision = { kind: "enter", messages }, origin, signal = new AbortController().signal) =>
    beforeStep({ agent: { session: { id: "a", header: { origin } } }, messages, signal }, async () => decision);
  return { tool, rpc, call, panel, dispose, stop, workspaces, step };
}

const chip = "@[剪辑专家](dsh-plugin:dsh-plugin-openreel)";
const ownerMessage = text => ({
  id: crypto.randomUUID(), role: "user", source: { kind: "user" }, content: [{ type: "text", text }],
});

test("the current owner mention supplies one full editing skill without changing the prompt or dispatching an edit", async t => {
  const { step } = harness(t);
  for (const text of [chip, chip + "给视频加字幕", "请用 " + chip + " 改成「标题」", "给示例视频加字幕 " + chip,
    "请帮我" + chip + "给视频加字幕", "视频已上传，" + chip, "请处理：" + chip + "。", chip + chip,
    "示例：" + chip + "；实际请用 " + chip + " 预览", "Example: " + chip + ". Now use " + chip,
    "@scene.mp4" + chip, '@"/movies/has spaces.mp4"' + chip,
    '@"/movies/has spaces.mp4" ' + chip + " " + chip, "@[Editing expert](dsh-plugin:dsh-plugin-openreel) Export",
    "> 引用 " + chip + "\n" + chip + " 预览"]) {
    const user = ownerMessage(text);
    user.source.principal = { kind: "owner" };
    const original = structuredClone(user);
    const result = await step([user]);
    assert.equal(result.messages.length, 2, text);
    const [prompt, skill] = result.messages;
    assert.deepEqual(prompt, original);
    assert.deepEqual(skill.source, { kind: "skill-invocation", name: editingSkill.name, form: "instructions" });
    assert.ok(skill.content[0].text.includes(editingSkill.content));
    assert.ok(!skill.content[0].text.includes("/movies/"));
    assert.ok(Object.isFrozen(skill) && Object.isFrozen(skill.content[0]));
    assert.equal(await step([user], result), result);
  }
  const prompt = ownerMessage(chip + " /openreel-editing 预览");
  const [, builtin] = (await step([prompt])).messages;
  const collision = { ...builtin, content: [{ type: "text", text: "Unrelated project instructions" }] };
  const explicit = { kind: "enter", messages: [prompt, collision] };
  const selected = await step([prompt], explicit);
  assert.equal(selected.messages.length, 2);
  assert.deepEqual(selected.messages[1].content, builtin.content);
  assert.equal(explicit.messages[1], collision);
  const slash = ownerMessage("/openreel-editing 预览");
  const other = { kind: "enter", messages: [slash, collision] };
  assert.equal(await step([slash], other), other);
});

test("no skill injection for examples, quotes, other plugins, files, non-owner sources or superseded messages", async t => {
  const { step } = harness(t);
  const user = ownerMessage(chip);
  for (const text of ["@剪辑专家", "@[剪辑专家](dsh-plugin:other)", chip.replace("专家", "助手"),
    "示例： " + chip, "例如：\n" + chip, "Example: " + chip, "“示例 " + chip + "”",
    "示例：" + chip + " 和 " + chip, "示例：" + chip + "；另一个示例：" + chip,
    "请解释「 " + chip + " 」", "> " + chip, "  > " + chip, "\x60 " + chip + " \x60",
    "~~~md\n" + chip + "\n~~~", "\x60\x60\x60\n" + chip + "\n\x60\x60\x60",
    '@"a ' + chip + '.mp4"', "示例：" + chip, "@/" + chip + ".mp4", "@movie" + chip + ".mov", "\\" + chip]) {
    assert.equal((await step([ownerMessage(text)])).messages.length, 1, text);
  }
  for (const payload of [{ role: "tool" }, { role: "assistant" }, { source: { kind: "skill-invocation" } },
    { source: { kind: "plugin-reference" } }, { source: { kind: "retry" } },
    { source: { kind: "user", principal: { kind: "guest" } } },
    { content: [{ type: "file", attachment: { name: chip + ".mp4" } }] }]) {
    assert.equal((await step([{ ...user, ...payload }])).messages.length, 1);
  }
  assert.equal((await step([user, ownerMessage("停止")])).messages.length, 2);
  for (const origin of ["subagent", "side"]) assert.equal((await step([user], undefined, origin)).messages.length, 1);
  const context = { kind: "enter", messages: [user] };
  assert.equal(await step([], context), context);
  const cleared = { kind: "enter", messages: [] };
  assert.equal(await step([user], cleared), cleared);
  const rejected = { kind: "reject" };
  assert.equal(await step([user], rejected), rejected);
  await assert.rejects(step([user], undefined, undefined, AbortSignal.abort()), { name: "AbortError" });
});

test("a session can read, trim a selected clip and cancel a proposed deletion", async t => {
  const { tool, call, panel } = harness(t);
  assert.equal(tool.name, "openreel");
  const editor = panel();
  const opened = editor("pull");
  const first = call(read);
  const request = await opened;
  assert.deepEqual(request.command, read);
  assert.equal(await editor("resolve", { requestId: request.requestId, result: { revision: 4 } }), true);
  assert.deepEqual(await first, { revision: 4 });

  const second = call(trim);
  const { requestId, command } = await editor("pull");
  assert.deepEqual(command, trim);
  assert.equal(await editor("active", { requestId }), true);
  const result = { revision: 5, tracks: [{ clips: [{ id: "second", duration: 5 }] }] };
  await editor("resolve", { requestId, result });
  assert.deepEqual(await second, result);
  assert.deepEqual(tool.output.render(trim, result), [{ type: "text", text: JSON.stringify(result) }]);
  assert.equal(await editor("resolve", { requestId, result }), false);

  const review = call(remove);
  const proposal = await editor("pull");
  assert.equal(await editor("resolve", { requestId: proposal.requestId, error: "User declined." }), true);
  await assert.rejects(review, /User declined/);
});

test("the model cannot choose a session, grant approval or smuggle a path", async t => {
  const { call, tool } = harness(t);
  for (const args of [{ ...trim, sessionId: "b" }, { ...remove, confirmed: true },
    { ...read, path: "/private" }, { ...trim, expectedRevision: undefined }, { action: "eval" }]) {
    await assert.rejects(call(args), { code: "INVALID_ARGUMENT" });
  }
  await assert.rejects(tool.execute(read, {}), { code: "openreel/session" });
  await assert.rejects(tool.execute(read, {
    agent: { session: { id: "a", header: { origin: "subagent" } } },
  }), { code: "openreel/session" });
});

test("RPC is owner-only and enforces host workspace membership even on blank sessions", async t => {
  const { rpc, panel } = harness(t);
  const signal = new AbortController().signal;
  for (const method of ["scope", "exchange"]) {
    const visitor = await rpc(method, { sessionId: "a" }, signal, { principal: { kind: "guest" } });
    assert.equal(visitor.error.code, "openreel/forbidden");
  }
  assert.deepEqual(await rpc("scope", { sessionId: "a" }, signal, owner),
    { ok: true, value: { sessionId: "a", workspaceId: "alpha" } });
  assert.deepEqual(await rpc("scope", { sessionId: "blank" }, signal, owner),
    { ok: true, value: { sessionId: "blank", workspaceId: "" } });
  await assert.rejects(panel()("pull", { workspaceId: "beta" }), { code: "openreel/workspace-changed" });
  await assert.rejects(panel()("confirm"), { code: "openreel/invalid" });
});

test("one action cannot be answered by another panel, session, or revised workspace", async t => {
  const { panel, call, workspaces } = harness(t);
  const active = panel();
  const pending = call(remove);
  const { requestId } = await active("pull");
  await assert.rejects(call(read), { code: "openreel/busy" });
  for (const other of [panel("b"), panel("c"), panel("a", "replacement")]) {
    assert.equal(await other("active", { requestId }), false);
    assert.equal(await other("resolve", { requestId, result: { revision: 6 } }), false);
    await other("close");
    assert.equal(await active("active", { requestId }), true);
  }
  workspaces.set("a", "beta");
  await assert.rejects(active("active", { requestId }), { code: "openreel/workspace-changed" });
  await assert.rejects(pending, { code: "openreel/workspace-changed" });
});

test("panel close, tool cancellation and plugin disposal invalidate pending approvals", async t => {
  const { call, panel, stop, dispose } = harness(t);
  const editor = panel();
  const abort = new AbortController();
  const waiting = call(remove, "a", abort.signal);
  const { requestId } = await editor("pull");
  abort.abort();
  await assert.rejects(waiting, { name: "AbortError" });
  assert.equal(await editor("active", { requestId }), false);

  const next = call(remove);
  await editor("pull");
  assert.equal(await editor("resolve", { requestId, result: { revision: 6 } }), false);
  await editor("close");
  await assert.rejects(next, { code: "openreel/closed" });

  const pending = call(remove);
  stop({ sessionIds: ["a"] });
  await assert.rejects(pending, { code: "openreel/stopped" });
  const final = call(read);
  const reader = panel("b")("pull");
  dispose();
  await assert.rejects(final, { code: "openreel/offline" });
  assert.equal(await reader, null);
});

test("aborted long polls release the editor and a late reply cannot claim success", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1234567 });
  const { panel, call } = harness(t);
  const abort = new AbortController();
  const channel = panel()("pull", {}, abort.signal);
  abort.abort();
  await assert.rejects(channel, { name: "AbortError" });
  const editor = panel("a", "fresh");
  const idle = editor("pull");
  t.mock.timers.tick(8_000);
  assert.equal(await idle, null);
  const absent = call(read);
  t.mock.timers.tick(4_000);
  await assert.rejects(absent, { code: "openreel/offline" });
  const pending = call(remove);
  const { requestId, deadline } = await editor("pull");
  t.mock.timers.tick(deadline - Date.now());
  await assert.rejects(pending, { code: "openreel/expired" });
  assert.equal(await editor("resolve", { requestId, result: { revision: 6 } }), false);
});

test("a stale revision does not acknowledge a new edit", async t => {
  const { panel, call } = harness(t);
  const editor = panel();
  const pending = call(trim);
  const { requestId } = await editor("pull");
  assert.equal(await editor("resolve", { requestId, result: { revision: trim.expectedRevision } }), false);
  await assert.rejects(pending, { code: "openreel/result" });
});

test("malformed editor results never become successful tool output", async t => {
  const { panel, call } = harness(t);
  const editor = panel();
  for (const result of [null, { revision: -1 }, { revision: 4, text: "x".repeat(600_000) }]) {
    const pending = call(read);
    const { requestId } = await editor("pull");
    assert.equal(await editor("resolve", { requestId, result }), false);
    await assert.rejects(pending, { code: "openreel/result" });
  }
});

test("auto_caption without an owner instruction retains review and denies model-controlled uploads or settings", async t => {
  const { rpc, call, panel } = harness(t);
  const command = { action: "auto_caption", clipId: "first", expectedRevision: 5, language: "zh" };
  const response = await rpc("captions", { sessionId: "a", workspaceId: "alpha", op: "settings" },
    new AbortController().signal, { principal: { kind: "guest" } });
  assert.equal(response.error.code, "openreel/forbidden");
  for (const extra of [{ endpoint: "https://wrong.example" }, { language: "zh\r\n" }, { approved: true }, { audio: "private" }]) {
    await assert.rejects(call({ ...command, ...extra }), { code: "INVALID_ARGUMENT" });
  }
  const editor = panel();
  const pending = call(command);
  const review = await editor("pull");
  assert.deepEqual(review.command, command);
  assert.equal(review.captionIntent, undefined);
  const result = { revision: 6, action: "auto_caption", captionCount: 2 };
  await editor("resolve", { requestId: review.requestId, result });
  assert.deepEqual(await pending, result);
});

const importInput = { action: "import_media", expectedRevision: 8, inputId: "source" };
const startCaptions = { action: "caption_start", expectedRevision: 8, clipId: "video", language: "zh" };
const batch = { action: "caption_start", expectedRevision: 8, clipIds: ["video", "second"] };
const previewGrid = { action: "operate", operation: "preview.grid", expectedRevision: 8, params: { enabled: true } };
const startExport = { action: "export", operation: "start", expectedRevision: 8, preset: "mp4" };

test("the tool advertises the full action boundary but no approval, path or session parameters", async t => {
  const { tool, rpc } = harness(t);
  const fields = tool.parameters.properties;
  for (const action of ["inputs", "import_media", "caption_start", "job", "export", "inspect", "operate"]) {
    assert.ok(fields.action.enum.includes(action), action);
    await assert.rejects(tool.execute({ action }, {
      agent: { session: { id: "child", header: { origin: "subagent" } } },
      signal: new AbortController().signal,
    }), { code: "openreel/session" });
  }
  assert.equal(tool.parameters.additionalProperties, false);
  assert.equal(fields.requireSelected.type, "boolean");
  assert.match(tool.description, /clip\.rippleTrim/);
  assert.match(tool.description, /minimumRemainingSeconds/);
  assert.match(tool.description, /inspect tracks to verify transitions/);
  assert.equal(fields.clipIds.maxItems, 100);
  assert.equal(fields.clipIds.uniqueItems, true);
  for (const field of ["approved", "confirmed", "captionIntent", "intranetOnly", "path", "endpoint", "sessionId", "workspaceId"]) {
    assert.equal(Object.hasOwn(fields, field), false, field);
  }
  const signal = new AbortController().signal;
  const request = { sessionId: "a", workspaceId: "alpha", inputId: "forged", offset: 0 };
  for (const method of ["input", "captions"]) {
    const blocked = await rpc(method, request, signal, { principal: { kind: "guest" } });
    assert.equal(blocked.error.code, "openreel/forbidden");
  }
  assert.equal((await rpc("input", request, signal, owner)).error.code, "openreel/input");
  assert.equal((await rpc("input", { ...request, workspaceId: 1 }, signal, owner)).error.code, "openreel/invalid");
});

test("malformed command variants cannot reach the editor or impersonate a human decision", async t => {
  const { call } = harness(t);
  const invalid = [
    { ...trim, requireSelected: "true" }, { ...previewGrid, requireSelected: true },
    { ...startCaptions, requireSelected: true },
    null, [], { action: "inputs", path: "/video.mp4" }, { action: "inputs", attachmentId: "injected" },
    { ...importInput, inputId: "" }, { ...importInput, file: "video.mp4" }, { ...importInput, sessionId: "b" },
    { ...startCaptions, clipId: null }, { ...startCaptions, language: "es" },
    { ...startCaptions, endpoint: "https://example.invalid" }, { ...startCaptions, audio: "mock" },
    { ...batch, action: "auto_caption" }, { ...batch, clipId: "video" }, { ...batch, clipIds: undefined },
    ...["video", [], ["first", "first"], ["ok", 2], [" "], ["\0"], ["x".repeat(257)],
      Array.from({ length: 101 }, (_, i) => String(i))].map(clipIds => ({ ...batch, clipIds })),
    ...[startCaptions, batch, { action: "job", operation: "resume" }].flatMap(command => [
      { ...command, captionIntent: "a".repeat(64) }, { ...command, intranetOnly: false },
    ]),
    { action: "job", operation: "confirm" }, { action: "job", operation: "upload", jobId: "j" },
    { action: "job", operation: "listen", index: 0 }, { action: "job", operation: "status", jobId: " " },
    { action: "job", operation: "cancel", expectedRevision: 8 },
    { action: "job", operation: "listen" }, { action: "job", operation: "status", index: 1 },
    { action: "export", operation: "plan", jobId: "j" }, { action: "export", operation: "status", params: {} },
    { action: "inspect", operation: "history", offset: -1 }, { action: "inspect", offset: 0.5 },
    { action: "inspect", operation: "private" }, { action: "inspect", query: "x".repeat(257) },
    { action: "inspect", operation: "controls", selector: "button" },
    { action: "export" }, { ...startExport, preset: "raw" }, { ...startExport, operation: "approve" },
    { ...startExport, operation: "plan" }, { action: "export", operation: "status", approved: true },
    { ...previewGrid, operation: "" }, { ...previewGrid, params: [] }, { ...previewGrid, confirmed: true },
  ];
  for (const command of [importInput, startCaptions, previewGrid, startExport]) {
    invalid.push({ ...command, approved: true }, { ...command, workspaceId: "beta" });
    for (const expectedRevision of [undefined, -1, 1.5, "8", Number.MAX_SAFE_INTEGER]) {
      invalid.push({ ...command, expectedRevision });
    }
  }
  for (const command of invalid) {
    await assert.rejects(call(command), { code: "INVALID_ARGUMENT" }, JSON.stringify(command));
  }
});

test("operation and export data reject nested authority, scripts, unsafe keys and oversized inputs", async t => {
  const { call } = harness(t);
  const restricted = ["path", "URL", "endpoint", "fileHandle", "sessionId", "workspaceId", "approved",
    "conFirmed", "captionIntent", "intranetOnly", "script", "html", "__proto__", "constructor", "prototype", "a.b", "key".repeat(27)];
  let tooDeep = { value: true };
  for (let i = 0; i < 11; i++) tooDeep = { nested: tooDeep };
  const invalid = [
    ...restricted.map(key => ({ steps: [{ layers: [{ [key]: true }] }] })),
    tooDeep, { list: Array(2049).fill(0) }, { number: Infinity }, { number: NaN }, { number: 1e11 },
    { text: "a\0b" }, { text: "x".repeat(65537) }, { a: "a".repeat(65536), b: "b".repeat(65536) },
    { typed: new Map() }, { value: () => true },
  ];
  for (const command of [previewGrid, startExport]) {
    for (const params of invalid) {
      await assert.rejects(call({ ...command, params }), { code: "INVALID_ARGUMENT" });
    }
  }
});

test("broker distinguishes new media, reuse, view state, saved edits, and nonblocking job replies", async t => {
  const { call, panel } = harness(t);
  const editor = panel();
  async function deliver(args, reply, valid) {
    const pending = call(args);
    const { requestId, command } = await editor("pull");
    assert.deepEqual(command, args);
    const result = { action: args.action, ...(args.action === "operate" && { operation: args.operation }), ...reply };
    assert.equal(await editor("resolve", { requestId, result }), valid, JSON.stringify({ args, result }));
    if (valid) assert.deepEqual(await pending, result);
    else await assert.rejects(pending, { code: "openreel/result" });
  }
  await deliver(importInput, { revision: 9, mediaId: "m" }, true);
  const insert = { ...importInput, action: "insert", mediaId: "m" };
  await deliver(insert, { revision: 9, clipId: "clip" }, true);
  await deliver(insert, { revision: 8, clipId: "clip", reused: true }, true);
  await deliver(insert, { revision: 8, reused: true }, false);
  await deliver(insert, { revision: 9, clipId: "clip", reused: true }, false);
  await deliver(importInput, { revision: 8, reused: true, mediaId: "m" }, true);
  await deliver(importInput, { revision: 8, mediaId: "m" }, false);
  await deliver(importInput, { revision: 9, reused: true, mediaId: "m" }, false);
  await deliver(importInput, { revision: 9, reused: "false", mediaId: "m" }, false);
  for (const mediaId of [undefined, null, "\0", " ", "m".repeat(257)]) {
    await deliver(importInput, { revision: 9, mediaId }, false);
  }
  const caption = { revision: 8, kind: "caption", clipId: "video", jobId: "j", status: "awaiting_upload" };
  await deliver(startCaptions, caption, true);
  await deliver(batch, { ...caption, status: "running" }, true);
  await deliver(batch, { ...caption, clipId: "second" }, false);
  await deliver({ ...batch, clipIds: ["video"] }, caption, true);
  await deliver({ ...batch, clipIds: ["video", ...Array.from({ length: 99 }, (_, i) => String(i))] }, caption, true);
  for (const bad of [{ revision: 9 }, { jobId: undefined }, { clipId: "another" }, { kind: "export" }, { status: "idle" }]) {
    await deliver(startCaptions, { ...caption, ...bad }, false);
  }
  await deliver({ action: "job", jobId: "j", operation: "status" },
    { ...caption, status: "completed", revision: 9, savedRevision: 9, captionCount: 2 }, true);
  await deliver({ action: "job" }, { revision: 8, status: "idle" }, true);
  await deliver({ action: "job", jobId: "j" }, { revision: 8, status: "idle" }, false);
  await deliver({ action: "job", jobId: "j" }, { ...caption, status: "completed" }, false);
  await deliver({ action: "job", jobId: "other" }, caption, false);
  await deliver({ action: "job", operation: "resume" }, { ...caption, status: "loading", checkpoint: true }, true);
  await deliver({ action: "job", operation: "download" }, { ...caption, status: "review", download: "started" }, true);
  await deliver({ action: "job", jobId: "j", operation: "cancel" }, { ...caption, status: "cancelled" }, true);
  await deliver({ action: "inspect", operation: "controls", offset: 10, query: "title" },
    { revision: 8, items: [{ ref: "r", label: "Title" }] }, true);
  await deliver(previewGrid, { revision: 8, status: "view", preview: { showCompositionGrid: true } }, true);
  await deliver({ ...previewGrid, operation: "undo", params: {} }, { revision: 9, status: "saved" }, true);
  await deliver({ ...previewGrid, operation: "draft.reload", params: {} }, { revision: 12, status: "reloaded" }, true);
  await deliver({ ...previewGrid, operation: "draft.recovery", params: {} }, { revision: 8, status: "awaiting_user" }, true);
  await deliver(previewGrid, { revision: 8, status: "saved" }, false);
  await deliver(previewGrid, { revision: 8, status: "view", operation: "undo" }, false);
  await deliver(previewGrid, { revision: 8, status: "reloaded" }, false);
  for (const revision of [7, 9, 10, -1, 8.5]) await deliver(previewGrid, { revision, status: "view" }, false);
  await deliver({ action: "export", operation: "plan", preset: "wav" }, { revision: 8, status: "planned" }, true);
  const job = { revision: 8, jobId: "export-id", kind: "export", sourceRevision: 8, status: "running" };
  await deliver(startExport, job, true);
  await deliver(startExport, { ...job, status: "awaiting_confirmation" }, true);
  for (const bad of [{ revision: 9 }, { sourceRevision: 7 }, { jobId: "" }, { action: "job" }, { status: "planned" }]) {
    await deliver(startExport, { ...job, ...bad }, false);
  }
  await deliver({ action: "export", operation: "status" }, { revision: 8, status: "idle" }, true);
  await deliver({ action: "export", operation: "status", jobId: "another" }, job, false);
  await deliver({ action: "export", operation: "status", jobId: job.jobId }, { ...job, revision: 9 }, true);
  await deliver({ action: "job", operation: "status" }, { ...caption, revision: "8" }, false);
});

test("pending imports cannot be taken over, overlap a task, or acknowledge success after cancellation", async t => {
  const { call, panel } = harness(t);
  const editor = panel();
  const controller = new AbortController();
  const pending = call(importInput, "a", controller.signal);
  const { requestId } = await editor("pull");
  const result = { action: "import_media", revision: 9, mediaId: "m" };
  await assert.rejects(call(startCaptions), { code: "openreel/busy" });
  assert.equal(await panel("b")("resolve", { requestId, result }), false);
  assert.equal(await panel("a", "stale")("resolve", { requestId, result }), false);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(await editor("resolve", { requestId, result }), false);
  const retry = call(startCaptions);
  const next = await editor("pull");
  assert.notEqual(next.requestId, requestId);
  await editor("resolve", { requestId: next.requestId, error: "Clip is locked." });
  await assert.rejects(retry, { code: "openreel/edit", message: "Clip is locked." });
});
