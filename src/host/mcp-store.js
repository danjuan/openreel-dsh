import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { failure } from "./broker.js";
import { modelResult } from "./mcp-policy.js";

// A single profile-specific DSH record gives us a locked compare-and-swap for
// both service data and secrets. Never reference a user's ambient credentials.
const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const conflict = () => failure("mcp-conflict", "Service settings changed. Reload them and retry.");
const invalid = () => failure("mcp-config", "Check the MCP connection settings.");
const unavailable = () => failure("mcp-unavailable", "Private MCP storage is unavailable.");
const text = (value, max) =>
  typeof value === "string" && value.length <= max && !/[\x00-\x1f\x7f]/u.test(value);
const required = (value, max) => text(value, max) && !!value.trim();

export function serviceConfig(input, previous) {
  if (!input || !required(input.name, 80) || !["streamable-http", "stdio"].includes(input.type))
    throw invalid();
  const config = { name: input.name.trim(), type: input.type };
  if (config.type === "streamable-http") {
    if (!required(input.url, 2048) || !URL.canParse(input.url)) throw invalid();
    const url = new URL(input.url);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.hash ||
      [...url.searchParams.keys()].some((k) => /token|secret|key|password|auth/i.test(k))
    )
      throw invalid();
    config.url = url.href;
    config.secretKey = input.secretKey || "Authorization";
    if (
      !required(config.secretKey, 128) ||
      !/^[A-Za-z][A-Za-z0-9_-]*$/.test(config.secretKey) ||
      /^(?:host|content-length|transfer-encoding|connection|cookie|constructor|proxy-authorization)$/i.test(
        config.secretKey,
      )
    )
      throw invalid();
  } else {
    if (
      !required(input.command, 1024) ||
      !Array.isArray(input.args ?? []) ||
      (input.args ?? []).length > 128 ||
      !(input.args ?? []).every((v) => text(v, 4096))
    )
      throw invalid();
    config.command = input.command.trim();
    config.args = input.args ?? [];
    config.secretKey = input.secretKey || "";
    if (
      !text(config.secretKey, 128) ||
      (config.secretKey && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(config.secretKey))
    )
      throw invalid();
  }
  const sameTarget = previous && isDeepStrictEqual(target(previous.config), target(config));
  // Never replay a saved credential to a changed URL, command or header.
  if (input.secret === undefined && previous?.config.secret && !sameTarget) {
    throw failure("mcp-secret", "Re-enter or clear the credential for the changed target.");
  }
  const secret = input.secret === undefined ? previous?.config.secret : input.secret;
  if (secret !== undefined && !text(secret, 8192)) throw invalid();
  if (secret) {
    if (!config.secretKey || ["constructor", "__proto__", "prototype"].includes(config.secretKey))
      throw invalid();
    config.secret = secret;
  }
  if (JSON.stringify(config).includes("${") || JSON.stringify(config).length > 32768) throw invalid();
  // The display name appears in management readback even while disabled.
  try {
    if (/[:/\\]/.test(config.name)) throw invalid();
    modelResult(config.name, config);
  } catch {
    throw invalid();
  }
  return config;
}

function target({ name, secret, ...connection }) {
  return connection;
}

export function transportConfig({ type, url, command, args, secretKey, secret }) {
  const field = secret ? { [secretKey]: secret } : {};
  return type === "stdio"
    ? { transport: type, command, args, env: field }
    : { transport: type, url, headers: field };
}

export function serviceOf(data, id) {
  const match = data.services.find((s) => s.id === id);
  if (!match) throw conflict();
  return match;
}

export function withCatalog(previous, config, definitions, enabled) {
  if (!Array.isArray(definitions) || definitions.length > 256) throw invalid();
  const prior = new Map(previous?.tools.map((t) => [t.name, t]));
  const same = previous && isDeepStrictEqual(transportConfig(previous.config), transportConfig(config));
  const names = new Set();
  const tools = definitions.map(({ name, description, inputSchema, outputSchema }) => {
    if (!required(name, 128) || names.has(name) || !/^[A-Za-z0-9_.-]+$/.test(name)) throw invalid();
    names.add(name);
    const signature = hash([name, description, inputSchema, outputSchema]);
    const rule = prior.get(name);
    const permission =
      (same && rule?.signature === signature) || rule?.permission === "deny" ? rule.permission : "ask";
    return { name, description: String(description ?? "").slice(0, 512), signature, permission };
  });
  return { id: previous?.id ?? randomUUID(), config, enabled, tools };
}

export function publicService(service, status) {
  const { id, enabled, config, tools } = service;
  const { secret, ...fields } = config;
  return {
    id,
    enabled,
    ...fields,
    hasSecret: !!secret,
    status: enabled ? (status ?? "idle") : "disabled",
    tools: tools.map(({ name, description, permission }) => ({ name, description, permission })),
  };
}

export function createMcpStore(credentials, profile) {
  if (!credentials || !profile) throw unavailable();
  const key = "openreel/mcp-" + hash(profile);
  function decode(record) {
    if (!record) return { version: 0, services: [] };
    const data = record.payload;
    if (record.kind !== "grant" || !Number.isSafeInteger(data?.version) || !Array.isArray(data.services))
      throw unavailable();
    return data;
  }
  return {
    key,
    async read() {
      return decode(await credentials.readRecord(key));
    },
    async write(current, service, remove, check) {
      const record = await credentials.modifyRecord(key, async (stored) => {
        const data = decode(stored);
        if (data.version !== current.version) throw conflict();
        const services = data.services.filter((s) => s.id !== service.id);
        if (!remove) {
          if (services.length >= 64 || services.some((s) => s.config.name === service.config.name))
            throw invalid();
          const index = data.services.findIndex((s) => s.id === service.id);
          services.splice(index < 0 ? services.length : index, 0, service);
        }
        check();
        return { kind: "grant", payload: { version: data.version + 1, services } };
      });
      return decode(record);
    },
  };
}
