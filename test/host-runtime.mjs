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
  host.provide("workspaceRegistry", { resolveBySession: id => id === "test" ? { id: "project" } : undefined });
  host.provide("webServer", { register(route) {
    routes.set(route.path, route);
    return () => routes.delete(route.path);
  } });
  await host.plugin((await load("dsh-tools")).default);
  await host.plugin(await load("dsh-tool-registry-native"));
  await host.plugin(await load("dsh-client-connection"));
  const plugin = host.plugin(openreel);
  await plugin;
  const channel = routes.get("/openreel");
  assert.equal(channel?.auth, "required");
  const agent = { id: "agent", session: { id: "test", header: {} } };
  const declarations = declaration({ scope: agent });
  assert.equal(declarations.schemas[0].name, "openreel");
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
  const live = serveEditor(client.connection, scope, {
    async execute(command, options) {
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
  const run = async args => {
    const calls = [{ type: "tool_call", name: "openreel", id: crypto.randomUUID(), arguments: JSON.stringify(args) }];
    const { results } = await host.tools.execute({ calls, agent, signal });
    return results[0].result;
  };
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
  opened.abort();
  await live;

  await plugin.dispose();
  assert.equal(routes.has("/openreel"), false);
  assert.equal(host.tools.get("openreel"), undefined);
});
