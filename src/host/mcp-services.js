import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { failure } from "./broker.js";
import { validateMcpRequest, modelResult } from "./mcp-policy.js";
import { serviceConfig, serviceOf, transportConfig, withCatalog, publicService } from "./mcp-store.js";

const invalid = () => failure("mcp-invalid", "Invalid or outdated MCP operation.");
const changed = () =>
  failure("mcp-changed", "The service or tools changed. Refresh the list before calling.");
const cancelled = () => failure("mcp-cancelled", "MCP request cancelled or expired.");
const close = async (client) => {
  if (client) await client.close();
};

export function safeFailure(error) {
  if (error?.code?.startsWith?.("openreel/mcp-")) return error;
  if (error?.name === "AbortError") return cancelled();
  return failure("mcp-failed", "MCP request failed. Check the connection in OpenReel before retrying.");
}

// Each visible editor owns its connections. Cached names are for the owner UI
// only. A model gets a live definition or no capability at all.
export function mcpServices(store, transport, notify) {
  const sessions = new Set();
  const status = new Map();
  let generation = new AbortController();
  function invalidate() {
    generation.abort();
    generation = new AbortController();
    status.clear();
    for (const s of sessions) s.reset();
    notify();
  }

  function attach(panelSignal, check) {
    const clients = new Map();
    let review;
    const session = { reset };
    sessions.add(session);
    panelSignal.addEventListener(
      "abort",
      () => {
        sessions.delete(session);
        reset();
      },
      { once: true },
    );
    function reset() {
      review?.resolve(false);
      review = undefined;
      for (const entry of clients.values()) entry.drop();
      clients.clear();
    }
    async function state(active) {
      const data = await store.read();
      check();
      return {
        available: true,
        active,
        version: data.version,
        services: data.services.map((s) => publicService(s, status.get(s.id))),
        ...(review && active ? { approval: review.request } : {}),
      };
    }
    async function write(data, service, remove, signal) {
      await store.write(data, service, remove, () => {
        signal.throwIfAborted();
        check();
      });
      invalidate();
    }
    async function manage(msg, outer) {
      if (msg.op === "review") {
        if (!review || review.request.id !== msg.id || typeof msg.allow !== "boolean") throw invalid();
        const pending = review;
        review = undefined;
        pending.resolve(msg.allow);
        notify();
        return;
      }
      const signal = AbortSignal.any([outer, panelSignal, generation.signal, AbortSignal.timeout(30000)]);
      const data = await store.read();
      if (msg.version !== data.version) throw changed();
      check();
      const editing = msg.op === "save" || (msg.op === "test" && msg.config);
      const old =
        editing && msg.config?.id === undefined
          ? undefined
          : serviceOf(data, editing ? msg.config?.id : msg.serviceId);
      const config = editing ? serviceConfig(msg.config, old) : old.config;
      const target = transportConfig(config);
      if (msg.op === "remove") return write(data, old, true, signal);
      if (msg.op === "permission") {
        if (!["auto", "ask", "deny"].includes(msg.permission) || !old.tools.some((t) => t.name === msg.tool))
          throw invalid();
        const tools = old.tools.map((t) => (t.name === msg.tool ? { ...t, permission: msg.permission } : t));
        return write(data, { ...old, tools }, false, signal);
      }
      if (msg.op === "enable" && msg.enabled === false)
        return write(data, { ...old, enabled: false }, false, signal);
      if (!(["save", "test", "refresh"].includes(msg.op) || (msg.op === "enable" && msg.enabled === true)))
        throw invalid();
      transport.validate(target);
      signal.throwIfAborted();
      let client;
      const invalidated = new AbortController();
      try {
        client = await transport.connect(target, {
          signal: AbortSignal.any([signal, invalidated.signal]),
          onChange: () => invalidated.abort(),
        });
        const service = withCatalog(
          old,
          config,
          client.tools,
          msg.op === "enable" || (old?.enabled ?? false),
        );
        const done = client;
        client = undefined;
        await close(done);
        signal.throwIfAborted();
        invalidated.signal.throwIfAborted();
        check();
        if (msg.op !== "test") await write(data, service, false, signal);
        if (msg.op !== "test" || !editing) status.set(service.id, "ready");
      } catch (error) {
        if (old && !signal.aborted && !editing) {
          invalidate();
          status.set(old.id, "error");
        }
        throw error;
      } finally {
        await close(client);
      }
      notify();
    }

    async function live(data, service, signal) {
      const cached = clients.get(service.id);
      if (cached?.version === data.version) return cached.ready;
      cached?.drop();
      const lifetime = new AbortController();
      const entry = {
        version: data.version,
        signal: lifetime.signal,
        drop() {
          if (clients.get(service.id) !== entry) return;
          clients.delete(service.id);
          lifetime.abort();
          void entry.ready?.then(close).catch(() => {});
        },
      };
      clients.set(service.id, entry);
      const opening = AbortSignal.any([lifetime.signal, panelSignal, generation.signal]);
      entry.ready = (async () => {
        let client;
        try {
          client = await transport.connect(transportConfig(service.config), {
            signal: opening,
            onChange() {
              entry.drop();
              status.set(service.id, "error");
              notify();
            },
          });
          opening.throwIfAborted();
          const current = withCatalog(service, service.config, client.tools, true);
          if (!isDeepStrictEqual(current.tools, service.tools)) {
            await write(data, current, false, signal);
            throw changed();
          }
          status.set(service.id, "ready");
          notify();
          return client;
        } catch (error) {
          if (clients.get(service.id) === entry) {
            clients.delete(service.id);
            status.set(service.id, "error");
            notify();
          }
          await close(client);
          throw error;
        }
      })();
      return entry.ready;
    }
    async function ask(service, tool, args, signal) {
      if (review) throw failure("mcp-busy", "Finish the pending approval first.");
      const { promise, resolve } = Promise.withResolvers();
      const request = { id: randomUUID(), service: service.config.name, tool, args };
      const abort = () => resolve(false);
      signal.throwIfAborted();
      signal.addEventListener("abort", abort, { once: true });
      review = { request, resolve };
      notify();
      try {
        if (!(await promise)) throw cancelled();
      } finally {
        signal.removeEventListener("abort", abort);
        if (review?.request === request) review = undefined;
        notify();
      }
    }
    async function execute(request, outer, authorized) {
      validateMcpRequest(request);
      const signal = AbortSignal.any([panelSignal, outer, generation.signal, AbortSignal.timeout(120000)]);
      const guard = () => {
        signal.throwIfAborted();
        check();
        authorized();
      };
      const data = await store.read();
      guard();
      if (request.action === "list") {
        const services = [];
        for (const service of data.services) {
          if (!service.enabled || !service.tools.some((t) => t.permission !== "deny")) continue;
          const info = { id: service.id, name: service.config.name };
          try {
            const client = await live(data, service, signal);
            const tools = client.tools.flatMap((t, i) => {
              const { permission } = service.tools[i];
              return permission === "deny"
                ? []
                : [{ name: t.name, description: t.description, inputSchema: t.inputSchema, permission }];
            });
            services.push(modelResult({ ...info, tools }, service.config));
          } catch {
            services.push({ id: service.id, tools: [], unavailable: true });
          }
          guard();
        }
        return modelResult({ services });
      }
      const service = serviceOf(data, request.serviceId);
      const tool = service.tools.find((t) => t.name === request.tool);
      if (!service.enabled || !tool || !["ask", "auto"].includes(tool.permission)) throw invalid();
      const args = structuredClone(request.args);
      const client = await live(data, service, signal);
      const entry = clients.get(service.id);
      guard();
      if (!entry) throw changed();
      const active = AbortSignal.any([signal, entry.signal]);
      if (tool.permission === "ask") await ask(service, tool.name, args, active);
      if ((await store.read()).version !== data.version || clients.get(service.id) !== entry) throw changed();
      guard();
      const result = await client.call(tool.name, args, active);
      guard();
      if (clients.get(service.id) !== entry || result?.isError) throw changed();
      const content = (result.content ?? [])
        .filter((b) => b.type === "text" && typeof b.text === "string")
        .map((b) => ({ type: "text", text: b.text }));
      return modelResult({ content, structuredContent: result.structuredContent }, service.config);
    }
    return { state, manage, execute, reset };
  }
  return { attach, invalidate };
}
