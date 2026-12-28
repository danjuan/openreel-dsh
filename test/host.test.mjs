import { test } from "node:test";
import assert from "node:assert/strict";
import { apply } from "../src/host/index.js";

const owner = { principal: { kind: "owner" } };
const read = { action: "read" };
const trim = { action: "trim", clipId: "second", duration: 5, expectedRevision: 4 };
const remove = { action: "delete", clipId: "first", expectedRevision: 5 };

// The only stubs are the DSH plugin entry points and its authenticated RPC transport.
function harness(t) {
  let tool, rpc, dispose, stop;
  const workspaces = new Map([["a", "alpha"], ["b", "alpha"], ["c", "beta"]]);
  apply({
    tools: { register(value) { tool = value; } },
    connection: { rpc: { handle(channel, handler) {
      assert.equal(channel, "/openreel");
      rpc = handler;
    } } },
    workspaceRegistry: { resolveBySession: id => ({ id: workspaces.get(id) }) },
    effect(fn) { dispose = fn(); },
    on(event, fn) {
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
  return { tool, rpc, call, panel, dispose, stop, workspaces };
}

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

test("auto_caption is reviewed by the owner without model control of uploads or service settings", async t => {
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
  const result = { revision: 6, action: "auto_caption", captionCount: 2 };
  await editor("resolve", { requestId: review.requestId, result });
  assert.deepEqual(await pending, result);
});
