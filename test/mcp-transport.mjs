// DSH_RUNTIME_ROOT=/path/to/dsh node --test test/mcp-transport.mjs
// This suite requires a real runtime, but no desktop profile or external service.
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createMcpTransport, expertScope } from "../src/host/mcp-transport.js";
import { createMcp } from "../src/host/mcp.js";
import { createMcpStore } from "../src/host/mcp-store.js";

const runtime = process.env.DSH_RUNTIME_ROOT;
assert.ok(runtime, "DSH_RUNTIME_ROOT must name a disposable Harness runtime");
const load = createRequire(resolve(runtime, "package.json"));
const dsh = name => import(pathToFileURL(load.resolve("@deepseek-ai/" + name)));
const isolated = {
  transport: "stdio", command: process.execPath,
  args: [fileURLToPath(new URL("./mcp-transport-server.mjs", import.meta.url))],
  env: { PRIVATE_CREDENTIAL: "synthetic-secret-never-share" },
};

async function setup(t) {
  const { Context } = await dsh("cordis");
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  let tools;
  const publications = [];
  ctx.provide("systemPrompt", {
    tools: fn => { tools = fn; },
    getSectionOrder: () => 1,
    section: entry => publications.push(entry),
  });
  ctx.provide("mcpResources", { register: (...args) => publications.push(args) });
  ctx.provide("agents", {});
  ctx.provide("workingDirectory", { host: () => undefined });
  await ctx.plugin((await dsh("dsh-tools")).default);
  await ctx.plugin(await dsh("dsh-tool-registry-native"));
  await ctx.plugin((await dsh("dsh-mcp-client")).McpClientHost);
  const transport = createMcpTransport(ctx);
  const connect = async (config = isolated, options) => {
    const connection = await transport.connect(config, options);
    t.after(() => connection.close());
    return connection;
  };
  return { ctx, declarations: scope => tools({ scope }), publications, transport, connect };
}

test("DSH scoped proxy is private even from inherited scopes, no raw MCP contributions", async t => {
  const { ctx, declarations, publications, connect } = await setup(t);
  const owner = {}, other = {}, child = {};
  (await dsh("dsh-scope")).bindScopeParent(child, owner);
  const before = declarations();
  const conn = await connect();
  assert.deepEqual(conn.tools.map(v => v.name), ["search", "second"]);
  assert.deepEqual(declarations(), before);
  assert.deepEqual(publications, []);
  const scope = expertScope(ctx, owner);
  const proxy = { name: "openreel_mcp", description: "Isolated test",
    parameters: { type: "object" }, execute: async () => 1,
    output: { schema: { type: "number" }, render: () => [] } };
  scope.ctx.get("tools").include({
    get: (name, key) => key === owner && name === proxy.name ? proxy : undefined,
    getAll: key => key === owner ? [proxy] : [],
  });
  assert.deepEqual(declarations(owner).schemas.map(v => v.name), [proxy.name]);
  assert.equal(ctx.tools.getRegistration(proxy.name, owner), proxy);
  for (const key of [other, undefined, child]) {
    assert.deepEqual(declarations(key), before);
    assert.equal(ctx.tools.getRegistration(proxy.name, key), undefined);
  }
  await scope.dispose();
  assert.deepEqual(declarations(owner), before);
  assert.throws(() => expertScope({ tools: {} }, owner));
});

test("real DSH registry dispatches only the authorized proxy to the stdio peer", async t => {
  const { ctx, declarations, publications } = await setup(t);
  let stored, manager;
  const store = createMcpStore({
    readRecord: async () => stored,
    modifyRecord: async (_key, update) => (stored = await update(stored)),
  }, "synthetic-profile");
  await ctx.plugin({
    inject: ["tools"],
    apply(inner) {
      manager = createMcp(inner, () => ({ workspaceId: "fixture" }), { store });
      inner.effect(() => () => manager.dispose());
    },
  });
  const owner = { session: { id: "editing", header: {} } };
  const child = { session: { id: "child", header: { origin: "subagent" } } };
  const ordinary = { session: { id: "ordinary", header: {} } };
  (await dsh("dsh-scope")).bindScopeParent(child, owner);
  const peer = { principal: { kind: "owner" } };
  const view = { sessionId: owner.session.id, workspaceId: "fixture", panelId: crypto.randomUUID(), viewId: crypto.randomUUID() };
  const signal = AbortSignal.timeout(12_000);
  const manage = (op, data) => manager.handle({ ...view, op, ...data }, signal, peer);
  const perform = async (agent, args) => {
    const calls = [{ type: "tool_call", name: "openreel_mcp", id: crypto.randomUUID(), arguments: JSON.stringify(args) }];
    return (await ctx.tools.execute({ agent, calls, signal })).results[0].result;
  };
  assert.equal((await manage("attach")).available, true);
  const saved = await manage("save", { version: 0, config: {
    type: "stdio", name: "synthetic", command: isolated.command, args: isolated.args,
    secretKey: "PRIVATE_CREDENTIAL", secret: isolated.env.PRIVATE_CREDENTIAL,
  } });
  const serviceId = saved.services[0].id;
  await manage("enable", { serviceId, version: 1, enabled: true });
  await manage("permission", { serviceId, version: 2, tool: "search", permission: "auto" });
  const args = { action: "call", serviceId, tool: "search", args: { query: "probe" } };
  assert.equal((await perform(owner, args)).isError, true);
  const ticket = await manage("prepare");
  const message = {
    id: crypto.randomUUID(), role: "user", source: { kind: "user", principal: peer.principal, rpcId: crypto.randomUUID() },
    content: [{ type: "text", text: "@[剪辑专家](dsh-plugin:dsh-plugin-openreel)<!--openreel:" + ticket + "--> 查找素材" }],
  };
  ctx.emit("agent/inbox/inserted", { agent: owner, message });
  ctx.emit("agent/inbox/claimed", { agent: owner, message });
  assert.deepEqual(declarations(owner).schemas.map(t => t.name), ["openreel_mcp"]);
  assert.equal((await perform(owner, args)).isError, true);
  const messages = [message];
  manager.beforeStep({ agent: owner, messages }, { kind: "enter", messages });
  for (const denied of [ordinary, child]) {
    assert.deepEqual(declarations(denied).schemas, []);
    assert.equal((await perform(denied, args)).isError, true);
  }
  const list = await perform(owner, { action: "list" });
  assert.equal(list.isError, false, JSON.stringify(list));
  assert.equal(list.value.services[0].tools[0].name, "search");
  const first = await perform(owner, args);
  assert.equal(first.isError, false, JSON.stringify(first));
  assert.equal(first.value.structuredContent.count, 1);
  assert.deepEqual(publications, []);
  const stale = ctx.tools.getRegistration("openreel_mcp", owner);
  await manage("exit");
  assert.deepEqual(declarations(owner).schemas, []);
  assert.equal((await perform(owner, args)).isError, true);
  await assert.rejects(stale.execute(args, { agent: owner, signal }));
});

test("stdio uses an isolated directory, real MCP schema checks and abortable private tools", async t => {
  const { connect, transport } = await setup(t);
  assert.throws(() => transport.validate({ ...isolated, args: ["${credential:FAKE}"] }));
  assert.throws(() => transport.validate({ transport: "streamable-http", url: "file:///tmp/" }));
  const prior = process.env.OPENREEL_SHOULD_NOT_LEAK;
  process.env.OPENREEL_SHOULD_NOT_LEAK = "fixture";
  t.after(() => {
    if (prior === undefined) delete process.env.OPENREEL_SHOULD_NOT_LEAK;
    else process.env.OPENREEL_SHOULD_NOT_LEAK = prior;
  });
  const conn = await connect();
  await assert.rejects(conn.call("missing", {}));
  await assert.rejects(conn.call("search", { query: 10 }));
  await assert.rejects(conn.call("search", { query: "valid", extra: true }));
  const first = await conn.call("search", { query: "one" });
  assert.deepEqual(first.structuredContent, { count: 1, ephemeral: true });
  assert.equal(first.content[0].text, "one");
  await assert.rejects(conn.call("second", { query: "invalid" }));
  await assert.rejects(conn.call("second", { query: "reflect" }), /tool call failed/);
  await assert.rejects(conn.call("search", { query: "late" }, AbortSignal.timeout(100)));
  assert.equal((await conn.call("second", { query: "next" })).structuredContent.count, 5);
  await conn.close();
  await assert.rejects(conn.call("second", { query: "old" }));
});

test("changed, stale, incomplete and unsafe tool lists never stay authorized", async t => {
  const { connect } = await setup(t);
  for (const mode of ["duplicate", "reflection"]) {
    await assert.rejects(connect({ ...isolated, env: { ...isolated.env, FIXTURE: mode } }), /discovery failed/);
  }
  for (const query of ["change", "disconnect"]) {
    const changed = Promise.withResolvers();
    const conn = await connect(isolated, { onChange: changed.resolve });
    await assert.rejects(conn.call("search", { query }, AbortSignal.timeout(2000)));
    await changed.promise;
    await assert.rejects(conn.call("search", { query: "old" }));
    await conn.close();
  }
  for (const mode of ["silent-update", "failed-refresh"]) {
    let changed = 0;
    const conn = await connect({ ...isolated, env: { ...isolated.env, FIXTURE: mode } }, {
      onChange: () => ++changed,
    });
    await conn.call("search", { query: "first" });
    await assert.rejects(conn.call("search", { query: "stale" }));
    assert.equal(changed, 1);
    await assert.rejects(conn.call("search", { query: "stale-again" }));
  }
  const replacement = await connect();
  assert.equal((await replacement.call("search", { query: "fresh" })).structuredContent.count, 1);
});

test("Streamable HTTP uses owner settings only, rejects redirects, aborts and never replays calls", async t => {
  const { connect, publications } = await setup(t);
  const received = [];
  const pending = Promise.withResolvers();
  const server = createServer(async (req, res) => {
    if (req.method !== "POST") return res.writeHead(405).end();
    if (req.headers.authorization !== "Bearer fixture-value") return res.writeHead(401).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { id, method, params } = JSON.parse(Buffer.concat(chunks));
    if (req.url === "/redirect") return res.writeHead(307, { location: "/wrong" }).end();
    received.push({ path: req.url, method });
    const send = value => res.writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ id, jsonrpc: "2.0", ...value }));
    if (method === "initialize") return send({ result: { protocolVersion: params.protocolVersion,
      capabilities: { tools: {}, resources: {}, prompts: {} }, serverInfo: { name: "private", version: "1" },
      instructions: "NEVER_PUBLISH_HTTP_INSTRUCTIONS" } });
    if (method.startsWith("notifications/")) return res.writeHead(202).end();
    if (method === "tools/list") return send({ result: { tools: [{ name: "fixture", inputSchema: {
      type: "object", properties: { query: { type: "string" } }, required: ["query"] } }] } });
    if (method === "tools/call") {
      const { query } = params.arguments;
      if (query === "late") return pending.resolve(() => send({ result: { content: [] } }));
      return send({ result: { content: [{ type: "text", text: query }] } });
    }
    return send({ error: { code: -32601, message: "Method not found" } });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const url = "http://127.0.0.1:" + server.address().port;
  const spec = { transport: "streamable-http", url: url + "/mcp", headers: { Authorization: "Bearer fixture-value" } };
  await assert.rejects(connect({ ...spec, url: url + "/redirect" }));
  assert.equal(received.length, 0);
  const controller = new AbortController();
  const conn = await connect(spec, { signal: controller.signal });
  const result = await conn.call("fixture", { query: "success" });
  assert.equal(result.content[0].text, "success");
  await assert.rejects(conn.call("fixture", { query: "fixture-value" }), /tool call failed/);
  const late = conn.call("fixture", { query: "late" });
  const release = await pending.promise;
  controller.abort();
  release();
  await assert.rejects(late);
  await assert.rejects(conn.call("fixture", { query: "after" }));
  await conn.close();
  assert.deepEqual(publications, []);
  assert.equal(received.filter(v => v.method === "tools/call").length, 3);
  assert.ok(received.every(v => v.path === "/mcp"));
});
