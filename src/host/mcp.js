import { randomUUID } from "node:crypto";
import { failure } from "./broker.js";
import { createMcpTransport, expertScope } from "./mcp-transport.js";
import { createMcpStore } from "./mcp-store.js";
import { mcpServices, safeFailure } from "./mcp-services.js";
import { mcpTool } from "./mcp-policy.js";
import { mentionsExpert } from "./skill.js";

const forbidden = () => failure("mcp-session", "Select and send @剪辑专家 in the current visible editor.");
const main = (agent) => !!agent?.session?.id && !["side", "subagent"].includes(agent.session.header?.origin);
const owner = (m) =>
  m?.role === "user" &&
  m.source?.kind === "user" &&
  (m.source.principal === undefined || m.source.principal?.kind === "owner");
const valid = (value) => typeof value === "string" && /^[a-f\d-]{36}$/i.test(value);
const ticketPattern = /<!--openreel:([0-9a-f-]{36})-->/g;

// A marker is a one-use receipt for the composer, not a permission in text.
// A queued message claims it on insertion. Retiring or replaying that message
// cannot authorize another send. Strip receipts before model admission.
function strip(message) {
  if (!owner(message) || !message.content.some((b) => b.type === "text" && b.text.includes("<!--openreel:")))
    return message;
  return {
    ...message,
    content: message.content.map((b) =>
      b.type === "text" ? { ...b, text: b.text.replace(ticketPattern, "") } : b,
    ),
  };
}

export function createMcp(ctx, scopeOf, dependencies = {}) {
  const panels = new Map();
  let sequence = 0;
  let store, services;
  const changed = () => {
    sequence++;
    for (const panel of panels.values()) panel.wake?.();
  };
  function init() {
    if (!services) {
      const transport = dependencies.transport ?? createMcpTransport(ctx);
      store = dependencies.store ?? createMcpStore(ctx.get("credentials"), ctx.get("profileContext")?.dir);
      services = mcpServices(store, transport, changed);
    }
    return services;
  }
  function visible(p) {
    return (
      p &&
      panels.get(p.id) === p &&
      !p.peer.signal?.aborted &&
      !p.controller.signal.aborted &&
      p.until > Date.now() &&
      scopeOf(p.id).workspaceId === p.workspace
    );
  }
  function admits(p, agent) {
    return main(agent) && p?.agent === agent && agent.session.id === p.id && visible(p);
  }
  function clearRegistration(p) {
    const release = p.release;
    p.release = undefined;
    release?.();
  }
  function exit(p) {
    clearRegistration(p);
    p.agent = undefined;
    p.pending = undefined;
    p.tickets.clear();
    p.queued.clear();
    p.access?.abort();
    p.services?.reset();
    changed();
  }
  function stop(id) {
    const p = panels.get(id);
    if (!p) return;
    p.peer.signal?.removeEventListener("abort", p.disconnect);
    exit(p);
    p.controller.abort();
    clearTimeout(p.timeout);
    panels.delete(id);
  }
  function publishTool(p) {
    if (!p.agent || !visible(p) || p.release) return;
    const agent = p.agent;
    const access = new AbortController();
    p.access = access;
    const scope = (dependencies.scope ?? expertScope)(ctx, agent);
    const canSee = (viewer) => viewer === agent && !access.signal.aborted && admits(p, viewer);
    const tool = mcpTool(async (request, exec) => {
      const guard = () => {
        if (!canSee(exec.agent) || p.pending) throw forbidden();
      };
      try {
        guard();
        return await p.services.execute(request, AbortSignal.any([access.signal, exec.signal]), guard);
      } catch (error) {
        throw safeFailure(error);
      }
    });
    try {
      // Inclusions are inherited. Check the actual viewer even in a child
      // scope, and check it again for cached requests during execution.
      const unregister = scope.ctx.get("tools").include({
        get: (name, viewer) => (name === tool.name && canSee(viewer) ? tool : undefined),
        getAll: (viewer) => (canSee(viewer) ? [tool] : []),
      });
      p.release = () => {
        access.abort();
        unregister();
        void scope.dispose().catch(() => {});
      };
    } catch (error) {
      void scope.dispose().catch(() => {});
      throw error;
    }
  }
  function inserted({ agent, message }) {
    if (!main(agent) || !owner(message)) return;
    const p = panels.get(agent.session.id);
    if (!visible(p) || !message.id || !message.source.rpcId) return;
    let match = false;
    for (const block of message.content) {
      if (block.type !== "text") continue;
      for (const [, ticket] of block.text.matchAll(ticketPattern)) {
        if ((p.tickets.get(ticket) ?? 0) > Date.now()) match = true;
        p.tickets.delete(ticket);
      }
    }
    if (match && mentionsExpert(strip(message).content)) {
      p.queued.set(message.id, { agent, rpcId: message.source.rpcId, view: p.view });
    }
  }
  function claimed({ agent, message }) {
    if (!main(agent)) return;
    const p = panels.get(agent.session.id);
    if (!p) return;
    if (message.source?.kind === "user" && !owner(message)) {
      exit(p);
      return;
    }
    if (p.agent && p.agent !== agent) {
      exit(p);
      return;
    }
    if (!owner(message)) return;
    const entry = p.queued.get(message.id);
    p.queued.delete(message.id);
    if (
      !entry ||
      entry.agent !== agent ||
      entry.view !== p.view ||
      entry.rpcId !== message.source.rpcId ||
      !visible(p)
    )
      return;
    p.agent = agent;
    p.pending = message.id;
    try {
      publishTool(p);
    } catch {
      exit(p);
    }
  }
  function beforeStep({ agent, messages }, decision) {
    const p = panels.get(agent?.session?.id);
    if (p?.pending && p.agent === agent) {
      const admitted =
        decision.kind !== "reject" &&
        decision.messages.some(
          (m) =>
            m.id === p.pending &&
            owner(m) &&
            messages.some((original) => original.id === m.id && original.source.rpcId === m.source.rpcId) &&
            mentionsExpert(strip(m).content),
        );
      if (!admitted) exit(p);
      else {
        p.pending = undefined;
        changed();
      }
    }
    if (decision.kind === "reject") return decision;
    const clean = decision.messages.map(strip);
    return clean.some((m, i) => m !== decision.messages[i]) ? { ...decision, messages: clean } : decision;
  }
  if (ctx.tools.include) {
    ctx.on("agent/inbox/inserted", inserted);
    ctx.on("agent/inbox/claimed", claimed);
    ctx.on("agent/inbox/discarded", ({ agent, message }) =>
      panels.get(agent.session.id)?.queued.delete(message.id),
    );
    ctx.on("credentials/record-updated", (key) => {
      if (store?.key === key) services?.invalidate();
    });
  }

  function attach({ sessionId: id, workspaceId: workspace, panelId, viewId }, peer) {
    peer.signal?.throwIfAborted();
    const existing = panels.get(id);
    const same =
      existing && existing.panelId === panelId && existing.peer === peer && existing.workspace === workspace;
    if (existing && !same && visible(existing)) throw forbidden();
    const agent = same && !existing.pending ? existing.agent : undefined;
    stop(id);
    const p = {
      id,
      workspace,
      panelId,
      view: viewId,
      peer,
      agent,
      controller: new AbortController(),
      tickets: new Map(),
      queued: new Map(),
      until: Date.now() + 20000,
    };
    panels.set(id, p);
    p.disconnect = () => {
      if (panels.get(id) === p) stop(id);
    };
    peer.signal?.addEventListener("abort", p.disconnect, { once: true });
    try {
      p.services = init().attach(p.controller.signal, () => {
        if (!visible(p)) throw forbidden();
      });
      publishTool(p);
    } catch {
      stop(id);
      return;
    }
    changed();
    return p;
  }
  async function handle(msg, signal, peer) {
    try {
      const { sessionId: id, panelId, viewId, op } = msg;
      if (!valid(panelId) || scopeOf(id).workspaceId !== msg.workspaceId) throw forbidden();
      let p = panels.get(id);
      if (op === "close") {
        if (p?.panelId === panelId && p.peer === peer && (!viewId || viewId === p.view)) stop(id);
        return null;
      }
      if (!valid(viewId)) throw forbidden();
      if (op === "attach") {
        p = attach(msg, peer);
        if (!p) return { active: false, available: false, services: [], sequence, version: 0 };
      }
      if (!p || p.view !== viewId || p.panelId !== panelId || p.peer !== peer || !visible(p))
        throw forbidden();
      if (op === "pause") {
        if (p.pending) exit(p);
        clearRegistration(p);
        p.controller.abort();
        clearTimeout(p.timeout);
        p.tickets.clear();
        p.queued.clear();
        changed();
        return null;
      }
      if (op === "attach" || op === "watch") {
        // Loss of the connection also expires a view, even if close was lost.
        clearTimeout(p.timeout);
        p.until = Date.now() + 20000;
        p.timeout = setTimeout(() => stop(id), 20000);
        p.timeout.unref?.();
      }
      if (op === "prepare") {
        const ticket = randomUUID();
        if (p.tickets.size >= 32) p.tickets.delete(p.tickets.keys().next().value);
        p.tickets.set(ticket, Date.now() + 60000);
        return ticket;
      }
      if (op === "watch" && msg.sequence === sequence) {
        await new Promise((resolve) => {
          p.wake?.();
          const timer = setTimeout(wake, 4500);
          function wake() {
            clearTimeout(timer);
            signal.removeEventListener("abort", wake);
            if (p.wake === wake) p.wake = undefined;
            resolve();
          }
          p.wake = wake;
          signal.addEventListener("abort", wake, { once: true });
        });
        signal.throwIfAborted();
        if (msg.sequence === sequence && visible(p)) return { sequence };
      } else if (op === "exit") exit(p);
      else if (!["state", "attach", "watch"].includes(op)) await p.services.manage(msg, signal);
      signal.throwIfAborted();
      const stamp = sequence;
      const current = await p.services.state(!!p.agent && !p.pending);
      return { ...current, sequence: stamp };
    } catch (error) {
      throw safeFailure(error);
    }
  }
  return {
    handle,
    beforeStep,
    stop,
    authorized(agent) {
      const p = panels.get(agent?.session?.id);
      return !!p && admits(p, agent) && !p.pending;
    },
    dispose() {
      for (const id of panels.keys()) stop(id);
      services?.invalidate();
    },
  };
}
