// This state is private to the mounted workbench. It never goes through the
// draft store, serialization, timeline history or generic control inspector.
export type Permission = "ask" | "auto" | "deny";
export type McpConfig = {
  id?: string;
  name: string;
  type: "streamable-http" | "stdio";
  url?: string;
  command?: string;
  args?: string[];
  secretKey?: string;
  secret?: string;
};
export type McpService = Omit<McpConfig, "id" | "secret"> & {
  id: string;
  enabled: boolean;
  hasSecret: boolean;
  status: "ready" | "error" | "disabled" | "idle";
  tools: { name: string; description: string; permission: Permission }[];
};
export type McpState = {
  active: boolean;
  available: boolean;
  version: number;
  services: McpService[];
  approval?: { id: string; service: string; tool: string; args: object };
};
type Intent =
  | { op: "test" | "refresh" | "remove"; serviceId: string }
  | { op: "permission"; serviceId: string; tool: string; permission: Permission }
  | { op: "enable"; serviceId: string; enabled: boolean };
type Change = (Intent | { op: "save" | "test"; config: McpConfig }) & { version: number };
type Request = Change | { op: "state" | "exit" } | { op: "review"; id: string; allow: boolean };
export interface McpBridge {
  signal: AbortSignal;
  subscribe(listener: (value: McpState) => void): () => void;
  request(payload: Request, signal?: AbortSignal): Promise<McpState>;
}

type Panel = {
  host?: McpState;
  open: boolean;
  form?: { service?: McpService; version: number };
  confirm?: Change;
  agentPending?: boolean;
  pending?: Request["op"];
  success?: Request["op"];
  error?: "changed" | "failed" | "cancelled" | "secret" | "config";
};
export type McpController = ReturnType<typeof createMcpController>;

export function createMcpController() {
  let state: Panel = { open: false };
  const listeners = new Set<() => void>();
  let bridge: McpBridge | undefined;
  let detach: (() => void) | undefined;
  let controller: AbortController | undefined;
  const update = (next: Panel) => {
    state = next;
    listeners.forEach(fn => fn());
  };

  function incoming(host: McpState) {
    if (state.host && host.version < state.host.version) return;
    // Clear pending owner proposals on authority changes. A new connection,
    // even for the same workspace, must never inherit an old confirmation.
    if ((state.host?.active && !host.active) || !host.available) {
      // The watch can report a successful exit before its RPC resolves.
      // Revoke access now, but keep the exit cancellable until the reply.
      if (host.available && state.pending === "exit") {
        update({ host, open: false, pending: "exit" });
        return;
      }
      controller?.abort();
      controller = undefined;
      update({ host, open: state.open && !host.available });
    } else if (!state.pending && (state.form || state.confirm) && state.host?.version !== host.version) {
      update({ host, open: true, error: "changed" });
    } else {
      update({ ...state, host });
    }
  }
  function attach(value: McpBridge) {
    detach?.();
    if (value.signal.aborted) return;
    bridge = value;
    const off = value.subscribe(host => { if (bridge === value) incoming(host); });
    const disconnect = () => {
      value.signal.removeEventListener("abort", disconnect);
      off();
      bridge = undefined;
      detach = undefined;
      controller?.abort();
      controller = undefined;
      update({ open: false });
    };
    detach = disconnect;
    value.signal.addEventListener("abort", disconnect, { once: true });
  }

  async function send(request: Request, signal?: AbortSignal) {
    if (!bridge || controller) throw new Error("MCP connection unavailable or busy.");
    const action = new AbortController();
    controller = action;
    const stop = () => action.abort();
    signal?.addEventListener("abort", stop, { once: true });
    update({ ...state, pending: request.op, error: undefined, success: undefined });
    try {
      if (signal?.aborted) throw new Error("Expired request.");
      const host = await bridge.request(request, action.signal);
      if (action.signal.aborted) throw new Error("Expired request.");
      if (controller !== action) return;
      incoming(host);
      if (request.op === "exit" && (!state.host?.available || state.host.active))
        throw new Error("Exit not acknowledged.");
      if (controller !== action) return;
      const keep = request.op === "review" || request.op === "state";
      update({
        ...(keep ? state : { open: request.op !== "exit", host: state.host }),
        ...(request.op === "test" && { form: state.form }),
        success: request.op, pending: undefined,
      });
    } catch (error) {
      if (controller === action) {
        const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
        const conflict = code === "openreel/mcp-changed" || code === "openreel/mcp-conflict";
        update({ ...state, pending: undefined, confirm: undefined, agentPending: false,
          ...(conflict && { form: undefined }),
          error: action.signal.aborted ? "cancelled" : conflict ? "changed" :
            code === "openreel/mcp-secret" ? "secret" : code === "openreel/mcp-config" ? "config" : "failed" });
      }
      // Server errors can contain the URL, process invocation or headers.
      throw new Error("Could not complete the MCP request. Check the editor.");
    } finally {
      signal?.removeEventListener("abort", stop);
      if (controller === action) controller = undefined;
    }
  }

  function ready() {
    const { host, pending, confirm, form } = state;
    if (!host?.available || host.approval || pending || confirm || form) {
      throw new Error("MCP settings unavailable or awaiting the owner.");
    }
    return host;
  }
  function lookup(host: McpState, id: string) {
    const service = host.services.find(s => s.id === id);
    if (!service) throw new Error("Service changed. Read the MCP list again.");
    return service;
  }

  return {
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    getState: () => state,
    active: () => !!(state.host?.active && state.host.available && bridge && !bridge.signal.aborted),
    attach,
    dispose() { detach?.(); listeners.clear(); },
    // Explicit allowlist for readback. Never spread service / confirmation
    // objects into the Agent result, not even on error.
    readback() {
      const active = this.active();
      return {
        active, open: state.open,
        awaitingUser: !!(state.form || state.confirm || state.host?.approval),
        ...(state.pending && { pending: state.pending }),
        ...(state.success && { success: state.success }),
        ...(state.error && { error: state.error }),
        services: active ? state.host!.services.map(({ id, name, type, enabled, status, tools }) => ({
          id, name, type, enabled, status,
          tools: tools.map(tool => ({ name: tool.name, permission: tool.permission })),
        })) : [],
      };
    },
    open() {
      if (!bridge) throw new Error("Open MCP settings while connected.");
      update({ ...state, open: true });
    },
    close() {
      if (state.pending || state.host?.approval || state.form || state.confirm)
        throw new Error("Resolve the pending MCP request first.");
      update({ host: state.host, open: false });
    },
    list(signal?: AbortSignal) { return send({ op: "state" }, signal); },
    exit(signal?: AbortSignal) {
      if (!state.host?.active) throw new Error("Editing expert is not active.");
      controller?.abort();
      controller = undefined;
      return send({ op: "exit" }, signal);
    },
    edit(id?: string, agentPending = false) {
      const host = ready();
      const service = id ? lookup(host, id) : undefined;
      update({ host, open: true, form: { version: host.version, service }, agentPending });
    },
    ownerInput() {
      if (state.agentPending) update({ ...state, agentPending: false });
    },
    propose(intent: Intent, agentPending = false) {
      const host = ready();
      const service = lookup(host, intent.serviceId);
      if (intent.op === "permission" && !service.tools.some(t => t.name === intent.tool))
        throw new Error("Unknown tool. Read the MCP list again.");
      update({ host, open: true, confirm: { ...intent, version: host.version }, agentPending });
    },
    async configure(op: "save" | "test", config: McpConfig) {
      const { host, form } = state;
      if (!form || !host || state.pending || state.confirm || form.version !== host.version || host.approval) return;
      const request = { op, config, version: form.version };
      // Even the connection test can launch a program on the desktop.
      if (config.type === "stdio") update({ ...state, confirm: request, agentPending: false });
      else await send(request);
    },
    cancel(agent = false) {
      if (agent && (!state.agentPending || state.pending || state.host?.approval))
        throw new Error("No unedited Agent proposal to cancel.");
      if (state.pending) {
        controller?.abort();
        controller = undefined;
      }
      const form = state.confirm ? state.form : undefined;
      update({ host: state.host, open: state.open, form, ...(state.pending && { error: "cancelled" as const }) });
    },
    async confirm(request: Change) {
      if (state.confirm !== request || state.host?.approval || request.version !== state.host?.version) return;
      await send(request);
    },
    async review(id: string, allow: boolean) {
      if (id !== state.host?.approval?.id || !state.host.active) return;
      await send({ op: "review", id, allow });
    },
  };
}
