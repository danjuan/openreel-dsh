import { randomUUID } from "node:crypto";
import { MAX_RESULT_BYTES } from "../edits/request.js";

const PULL_MS = 8_000;
const CONNECT_MS = 4_000;
const REVIEW_MS = 90_000;
const EXECUTION_MS = 30_000;

export function failure(code, message) {
  return Object.assign(new Error(message), { code: "openreel/" + code });
}

const validRevision = n => Number.isSafeInteger(n) && n >= 0;
const validId = id => typeof id === "string" && id.length <= 256 && !!id.trim() && !id.includes("\0");

function validResult(command, result) {
  if (!validRevision(result?.revision)) return false;
  const { action, operation, expectedRevision, jobId } = command;
  const { revision, status } = result;
  const delta = revision - expectedRevision;
  switch (action) {
    case "read":
      return result.action === undefined || result.action === action;
    case "inspect":
      return result.action === action;
    case "insert":
      if (result.action !== undefined && result.action !== action) return false;
      if (command.inputId === undefined) return delta === 1 && result.reused === undefined;
      return validId(result.clipId) && (result.reused === undefined || typeof result.reused === "boolean") &&
        delta === (result.reused ? 0 : 1);
    case "import_media":
      return result.action === action && validId(result.mediaId) &&
        (result.reused === undefined || typeof result.reused === "boolean") && delta === (result.reused ? 0 : 1);
    case "operate":
      if (result.action !== action || result.operation !== operation) return false;
      // Reload reads the version on disk, which another panel may have advanced.
      if (operation === "draft.reload") return status === "reloaded";
      if (operation === "draft.recovery") return status === "awaiting_user" && delta === 0;
      return status === "saved" ? delta === 1 : ["view", "unchanged", "dispatched"].includes(status) && delta === 0;
    case "caption_start":
    case "job":
      if (result.action !== action) return false;
      if (status === "idle") return action === "job" && (!operation || operation === "status") && !jobId && !result.jobId;
      if (action === "caption_start" && (delta !== 0 || result.clipId !== (command.clipId ?? command.clipIds[0]))) return false;
      return result.kind === "caption" && validId(result.clipId) && validId(result.jobId) && (!jobId || result.jobId === jobId) &&
        ["starting", "loading", "settings_required", "awaiting_upload", "running", "review", "retry", "preview_ready",
          "saving", "cancelled", "failed", "completed", "paused", "expired"].includes(status) &&
        (status !== "completed" || (validRevision(result.savedRevision) && Number.isSafeInteger(result.captionCount) && result.captionCount > 0));
    case "export":
      if (result.action !== action) return false;
      if (operation === "plan") return status === "planned";
      if (status === "idle") return operation !== "start" && !jobId && !result.jobId;
      // A later poll can see newer draft edits. Only the start must name the
      // current revision as the exact input to the export.
      if (operation === "start" && (delta !== 0 || result.sourceRevision !== expectedRevision)) return false;
      return result.kind === "export" && validRevision(result.sourceRevision) && validId(result.jobId) &&
        (!jobId || result.jobId === jobId) &&
        ["awaiting_confirmation", "running", "cancelling", "download_started", "cancelled", "failed"].includes(status);
    default:
      return (result.action === undefined || result.action === action) && delta === 1;
  }
}

// One parked reader and at most one unpublished or dispatched call per session.
// Timers, aborts, close and plugin disposal share the same idempotent cleanup.
function parked(registry, key, signal, data, waitMs, expired) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const abort = () => finish(null, signal.reason || failure("cancelled", "OpenReel request cancelled."));
  const timer = setTimeout(expired, waitMs);
  function finish(value, error) {
    if (registry.get(key) !== entry) return;
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    registry.delete(key);
    if (error) reject(error);
    else resolve(value);
  }
  const entry = { ...data, promise, finish };
  registry.set(key, entry);
  signal.addEventListener("abort", abort, { once: true });
  return entry;
}

export function createBroker(workspaceOf) {
  const readers = new Map();
  const calls = new Map();
  let disposed = false;

  function stop(sessionId, error) {
    readers.get(sessionId)?.finish(null);
    calls.get(sessionId)?.finish(null, error);
  }

  function check(sessionId) {
    if (disposed) throw failure("offline", "OpenReel has been disabled.");
    const workspaceId = workspaceOf(sessionId);
    for (const entry of [readers.get(sessionId), calls.get(sessionId)]) {
      if (entry && entry.workspaceId !== workspaceId) {
        stop(sessionId, failure("workspace-changed", "OpenReel workspace changed. Reopen the editor."));
        break;
      }
    }
    return workspaceId;
  }

  function dispatch(sessionId) {
    const reader = readers.get(sessionId);
    const call = calls.get(sessionId);
    if (!reader || !call || call.clientId) return;
    call.clientId = reader.clientId;
    reader.finish({ requestId: call.requestId, command: call.command, deadline: call.deadline,
      ...(call.captionIntent && { captionIntent: call.captionIntent }) });
  }

  function execute(sessionId, command, signal, captionIntent) {
    signal.throwIfAborted();
    const workspaceId = check(sessionId);
    if (calls.has(sessionId)) {
      throw failure("busy", "Finish the pending OpenReel action before starting another.");
    }
    const timeout = command.action === "auto_caption" ? 600_000 + REVIEW_MS * 2 :
      command.action === "import_media" ? 600_000 :
      ["delete", "ripple_delete", "operate"].includes(command.action) ? REVIEW_MS : EXECUTION_MS;
    const call = parked(calls, sessionId, signal, {
      workspaceId, command, captionIntent, requestId: randomUUID(), deadline: Date.now() + timeout,
    }, timeout, () => call.finish(null, failure("expired", "OpenReel action timed out. Read the timeline before retrying.")));
    const connect = setTimeout(() => {
      if (!call.clientId) call.finish(null, failure("offline", "Open Video Editing in this session, then retry."));
    }, CONNECT_MS);
    dispatch(sessionId);
    return call.promise.finally(() => clearTimeout(connect));
  }

  function exchange(message, signal) {
    signal.throwIfAborted();
    const { sessionId, workspaceId, clientId, op, requestId } = message;
    if (workspaceId !== check(sessionId)) {
      throw failure("workspace-changed", "OpenReel workspace changed. Reopen the editor.");
    }
    const reader = readers.get(sessionId);
    const call = calls.get(sessionId);
    if (op === "pull") {
      if (call?.clientId || (reader && reader.clientId !== clientId)) {
        throw failure("busy", "Another panel is already editing this session.");
      }
      reader?.finish(null);
      const next = parked(readers, sessionId, signal, { workspaceId, clientId }, PULL_MS, () => next.finish(null));
      dispatch(sessionId);
      return next.promise;
    }
    if (op === "close") {
      if (reader?.clientId === clientId) reader.finish(null);
      if (call?.clientId === clientId) {
        call.finish(null, failure("closed", "OpenReel editor closed. Read the timeline before retrying."));
      }
      return true;
    }
    if (!call || call.requestId !== requestId || call.clientId !== clientId) return false;
    if (Date.now() >= call.deadline) {
      call.finish(null, failure("expired", "OpenReel action expired. Read the current timeline."));
      return false;
    }
    if (op === "active") return true;
    if (op !== "resolve") throw failure("invalid", "Invalid OpenReel operation.");
    if (typeof message.error === "string" && message.error.trim()) {
      call.finish(null, failure("edit", message.error.slice(0, 1024)));
      return true;
    }
    const result = message.result;
    if (!validResult(call.command, result) || Buffer.byteLength(JSON.stringify(result)) > MAX_RESULT_BYTES) {
      call.finish(null, failure("result", "Invalid or oversized editor response. Verify the current timeline."));
      return false;
    }
    call.finish(result);
    return true;
  }

  return {
    execute, exchange,
    scope: sessionId => ({ sessionId, workspaceId: check(sessionId) }),
    stop(sessionId) { stop(sessionId, failure("stopped", "OpenReel session stopped.")); },
    dispose() {
      disposed = true;
      for (const key of new Set([...readers.keys(), ...calls.keys()])) {
        stop(key, failure("offline", "OpenReel has been disabled."));
      }
    },
  };
}
