import { randomUUID } from "node:crypto";
import { MAX_RESULT_BYTES } from "../edits/request.js";

const PULL_MS = 8_000;
const CONNECT_MS = 4_000;
const REVIEW_MS = 90_000;
const EXECUTION_MS = 30_000;

export function failure(code, message) {
  return Object.assign(new Error(message), { code: "openreel/" + code });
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
    reader.finish({ requestId: call.requestId, command: call.command, deadline: call.deadline });
  }

  function execute(sessionId, command, signal) {
    signal.throwIfAborted();
    const workspaceId = check(sessionId);
    if (calls.has(sessionId)) {
      throw failure("busy", "Finish the pending OpenReel action before starting another.");
    }
    const timeout = command.action === "auto_caption" ? 600_000 + REVIEW_MS * 2 :
      ["delete", "ripple_delete"].includes(command.action) ? REVIEW_MS : EXECUTION_MS;
    const call = parked(calls, sessionId, signal, {
      workspaceId, command, requestId: randomUUID(), deadline: Date.now() + timeout,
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
    if (!Number.isSafeInteger(result?.revision) || result.revision < 0 ||
        (call.command.action !== "read" && result.revision !== call.command.expectedRevision + 1) ||
        Buffer.byteLength(JSON.stringify(result)) > MAX_RESULT_BYTES) {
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
