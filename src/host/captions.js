import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { failure } from "./broker.js";
import { normalizeEndpoint, transcribe } from "./caption-service.js";

function readEndpoint(file) {
  try {
    const { endpoint } = JSON.parse(readFileSync(file, "utf8"));
    return endpoint === null ? null : normalizeEndpoint(endpoint);
  } catch (error) {
    return error.code === "ENOENT" ? undefined : null;
  }
}

// Only the authenticated owner's settings UI can change the upload destination.
// Never embed a deployment's private address in a build, draft or model result.
export function createCaptions(scope, home = homedir(), dir = process.env.DSH_HOME || join(home, ".dsh")) {
  const file = join(dir, "openreel-caption-service.json");
  const original = join(home, ".pi-desktop-openreel-preview", "openreel-caption-service.json");
  let settings;
  let job;

  function stop(sessionId) {
    if (job && (!sessionId || sessionId === job.sessionId)) job.abort.abort();
  }

  function configure(endpoint) {
    const temp = file + "." + randomUUID();
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(temp, JSON.stringify({ endpoint }), { flag: "wx", mode: 0o600 });
      renameSync(temp, file);
    } catch {
      try { unlinkSync(temp); } catch { /* No temporary file. */ }
      throw failure("caption-settings", "Could not save caption service settings.");
    }
    stop();
    settings = { endpoint, version: randomUUID() };
  }

  async function handle(data, signal) {
    const { sessionId, workspaceId, op, version } = data;
    function check() {
      signal.throwIfAborted();
      if (scope(sessionId).workspaceId !== workspaceId) {
        throw failure("workspace-changed", "OpenReel workspace changed. Reopen the editor.");
      }
      if (op !== "settings" && (!settings || version !== settings.version)) {
        throw failure("caption-changed", "The caption service settings changed. Reopen cloud captions.");
      }
    }
    check();
    if (op === "settings") {
      if (!settings) {
        const endpoint = readEndpoint(file);
        settings = { endpoint: endpoint ?? null, version: randomUUID(),
          suggestedEndpoint: endpoint === undefined ? readEndpoint(original) ?? null : null };
      }
      return settings;
    }
    if (op === "configure") {
      configure(data.endpoint === null ? null : normalizeEndpoint(data.endpoint));
      return settings;
    }
    if (op !== "transcribe" || !settings.endpoint || typeof data.audio !== "string" ||
        (data.intranetOnly !== undefined && typeof data.intranetOnly !== "boolean") ||
        data.audio.length > 4 * Math.ceil(16 * 1024 * 1024 / 3)) {
      throw failure("invalid", "Invalid caption request.");
    }
    if (job) throw failure("caption-busy", "Another caption request is running.");
    const abort = new AbortController();
    job = { sessionId, abort };
    try {
      const result = await transcribe(settings.endpoint, Buffer.from(data.audio, "base64"),
        data.language, AbortSignal.any([signal, abort.signal]), data.intranetOnly);
      check();
      abort.signal.throwIfAborted();
      return result;
    } finally {
      job = undefined;
    }
  }

  return { handle, stop };
}
