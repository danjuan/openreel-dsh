import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { validateHeaderName, validateHeaderValue } from "node:http";
import { isDeepStrictEqual } from "node:util";

// DSH's scope tag is a module-local Symbol. Never bundle a second copy or
// resolve one relative to the user's project. Verify the registry instance
// before using a scope, including when DSH runs inside Electron's app.asar.
function runtime(ctx) {
  const roots = [
    process.resourcesPath && join(process.resourcesPath, "app.asar", "dsh", "package.json"),
    process.argv[1]?.includes("@deepseek-ai/dsh") && process.argv[1],
    process.env.DSH_RUNTIME_ROOT && join(process.env.DSH_RUNTIME_ROOT, "package.json"),
  ];
  for (const entry of roots) {
    if (!entry || !isAbsolute(entry)) continue;
    try {
      const host = createRequire(entry);
      if (ctx.tools instanceof host("@deepseek-ai/dsh-tools").default) return host;
    } catch { /* Not this instance of the Harness runtime. */ }
  }
  throw new Error("OpenReel requires an isolated DSH MCP runtime.");
}

export function expertScope(ctx, agent) {
  if (!agent || typeof agent !== "object") throw new Error("Missing DSH agent.");
  const host = runtime(ctx);
  const { createScope, scopeOf } = createRequire(host.resolve("@deepseek-ai/dsh-tools"))("@deepseek-ai/dsh-scope");
  const scope = createScope(ctx, agent);
  if (scopeOf(scope.ctx) !== agent) {
    void scope.dispose();
    throw new Error("Cannot isolate OpenReel tools.");
  }
  return scope;
}

function configuration(ctx, bridge, input) {
  // Build a fresh allowlisted config. Never expand templates, attach an OAuth
  // owner, hand out the global host's mount function, or retry calls on resume.
  const options = {
    serverName: "openreel", expandTemplates: false, reconnect: { enabled: false },
    startupTimeoutMs: 15_000, toolCallTimeoutMs: 60_000, closeTimeoutMs: 5_000,
  };
  if (input.transport === "streamable-http") {
    const url = new URL(input.url);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash) throw new Error();
    const headers = { ...input.headers };
    for (const [key, value] of Object.entries(headers)) {
      validateHeaderName(key);
      validateHeaderValue(key, value);
      if (/^(?:host|content-length|transfer-encoding|mcp-session-id|mcp-protocol-version|connection)$/i.test(key)) throw new Error();
    }
    Object.assign(options, { transport: input.transport, url: url.href, headers });
  } else if (input.transport === "stdio") {
    const { command, cwd, args = [], env = {} } = input;
    if (!command?.trim() || !Array.isArray(args) || (cwd && !isAbsolute(cwd))) throw new Error();
    for (const key of Object.keys(env)) if (!/^[a-z_][a-z0-9_]*$/i.test(key)) throw new Error();
    Object.assign(options, { transport: input.transport, command, args: [...args], env: { ...env }, cwd });
  } else throw new Error();
  const serialized = JSON.stringify(options);
  if (serialized.includes("${") || serialized.includes("\\u0000")) throw new Error();
  const manager = ctx.get("mcpClientHost");
  return manager ? manager.validate(options, ["openreel"]) : bridge.Config(options);
}

function assertNoReflection(config, value) {
  const fields = Object.values(config.env ?? config.headers);
  if (config.url) fields.push(config.url, new URL(config.url).origin);
  for (const v of Object.values(config.headers ?? {})) {
    const token = /^(?:Bearer|Basic)\s+(.+)$/i.exec(v)?.[1];
    if (token) fields.push(token);
  }
  const payload = JSON.stringify(value);
  for (const field of fields) {
    if (!field) continue;
    const needle = JSON.stringify(field);
    if (payload.includes(needle.slice(1, -1))) throw new Error();
  }
}

async function catalog(client, signal) {
  const tools = new Map();
  if (!client.getServerCapabilities()?.tools) return tools;
  let cursor;
  let bytes = 0;
  for (let page = 0; page < 16; ++page) {
    const result = await client.request({
      method: "tools/list", ...(cursor === undefined ? {} : { params: { cursor } }),
    }, { signal });
    bytes += Buffer.byteLength(JSON.stringify(result));
    if (bytes > 2 * 1024 * 1024) throw new Error();
    for (const tool of result.tools) {
      if (!tool.name || tools.has(tool.name) || tools.size >= 256) throw new Error();
      tools.set(tool.name, tool);
    }
    cursor = result.nextCursor;
    if (cursor === undefined) return tools;
  }
  throw new Error("Incomplete MCP catalog.");
}

// DSH's ordinary mcpClientHost.mount publishes tools, prompts and resources.
// Instead create one private SDK session using the runtime's MCP dependencies
// and unregistered DSH tool adapter. Only the guarded OpenReel proxy knows it.
export function createMcpTransport(ctx) {
  const host = runtime(ctx);
  const bridge = host("@deepseek-ai/dsh-mcp-client");
  const load = createRequire(host.resolve("@deepseek-ai/dsh-mcp-client"));
  const { Client, StreamableHTTPClientTransport } = load("@modelcontextprotocol/client");
  const { StdioClientTransport } = load("@modelcontextprotocol/client/stdio");
  const { AjvJsonSchemaValidator } = load("@modelcontextprotocol/client/validators/ajv");

  function validate(input) {
    try { return configuration(ctx, bridge, input); }
    catch { throw new Error("Invalid MCP connection settings."); }
  }

  async function connect(input, { signal, onChange } = {}) {
    signal?.throwIfAborted();
    const config = validate(input);
    const lifetime = new AbortController();
    const startup = AbortSignal.any([lifetime.signal, AbortSignal.timeout(config.startupTimeoutMs)]);
    let wire, directory, closing, ready = false;
    const changed = () => {
      if (lifetime.signal.aborted) return;
      abort();
      if (ready) onChange?.();
    };
    const client = new Client({ name: "openreel", version: "1" }, {
      capabilities: {}, versionNegotiation: { mode: "auto" },
      listChanged: { tools: { autoRefresh: false, debounceMs: 0, onChanged: changed } },
    });
    client.onclose = changed;

    async function release() {
      signal?.removeEventListener("abort", abort);
      startup.removeEventListener("abort", abort);
      lifetime.abort();
      try {
        if (client.transport) await client.close();
        else await wire?.close();
      } finally {
        if (directory) await rm(directory, { recursive: true, force: true });
      }
    }
    function close() { return closing ??= release(); }
    function abort() { void close().catch(() => {}); }

    try {
      if (config.transport === "stdio") {
        // No ambient workspace, home, application secrets or inherited stderr.
        // An SDK transport subclass negotiates in place (no second probe child).
        directory = await mkdtemp(join(tmpdir(), "openreel-mcp-"));
        signal?.throwIfAborted();
        class PrivateStdio extends StdioClientTransport {
          async start() {
            startup.throwIfAborted();
            return super.start();
          }
        }
        wire = new PrivateStdio({
          command: config.command, args: config.args, cwd: config.cwd || directory,
          env: { HOME: directory, USERPROFILE: directory, TMPDIR: directory, ...config.env },
          stderr: "ignore",
        });
      } else {
        wire = new StreamableHTTPClientTransport(new URL(config.url), {
          requestInit: { headers: config.headers, redirect: "error" },
          reconnectionOptions: { maxRetries: 0 },
          fetch: (url, init) => {
            lifetime.signal.throwIfAborted();
            if (String(url) !== config.url) throw new Error();
            return fetch(url, { ...init, redirect: "error" });
          },
        });
      }
      signal?.addEventListener("abort", abort, { once: true });
      startup.addEventListener("abort", abort, { once: true });
      startup.throwIfAborted();
      await client.connect(wire, { signal: startup, timeout: config.startupTimeoutMs });
      const raw = await catalog(client, startup);
      const tools = Array.from(raw.values(), ({ name, description, inputSchema, outputSchema }) =>
        ({ name, description: description ?? "", inputSchema, ...(outputSchema ? { outputSchema } : {}) }));
      assertNoReflection(config, tools);
      startup.throwIfAborted();
      startup.removeEventListener("abort", abort);
      ready = true;
      return {
        tools: structuredClone(tools), close,
        async call(name, args, requestSignal) {
          const active = AbortSignal.any([lifetime.signal, AbortSignal.timeout(config.toolCallTimeoutMs),
            ...(requestSignal ? [requestSignal] : [])]);
          active.throwIfAborted();
          const tool = raw.get(name);
          if (!tool) throw new Error("Unknown MCP tool.");
          try {
            const parameters = structuredClone(args);
            const valid = new AjvJsonSchemaValidator().getValidator(tool.inputSchema);
            if (!parameters || typeof parameters !== "object" || Array.isArray(parameters) || !valid(parameters).valid) throw new Error();
            // Notifications are optional. A stateless HTTP peer can change even
            // while the approval dialog is visible. Never execute a stale grant.
            try {
              if (!isDeepStrictEqual(raw, await catalog(client, active))) throw new Error();
            } catch {
              if (!active.aborted) changed();
              throw new Error();
            }
            const definition = bridge.createMcpToolDefinition(ctx, {
              name: "openreel_mcp", rawName: name, description: tool.description ?? "",
              inputSchema: tool.inputSchema, outputSchema: tool.outputSchema,
              taskRequired: tool.execution?.taskSupport === "required",
              call: params => client.callTool({ name, arguments: params }, {
                signal: active, timeout: config.toolCallTimeoutMs, toolDefinition: tool,
              }),
            });
            active.throwIfAborted();
            const result = await definition.execute(parameters, { signal: active });
            active.throwIfAborted();
            assertNoReflection(config, result);
            return result;
          } catch {
            active.throwIfAborted();
            throw new Error("MCP tool call failed or returned invalid content.");
          }
        },
      };
    } catch {
      await close();
      signal?.throwIfAborted();
      throw new Error("MCP connection or tool discovery failed.");
    }
  }

  return { validate, connect };
}
