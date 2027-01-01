// Shared by the Harness tool boundary and the editor. Never accept an approval
// bit, an arbitrary project patch or a filesystem path from the model.
const fields = {
  read: [],
  insert: ["mediaId", "inputId", "trackId", "startTime", "duration", "inPoint", "outPoint"],
  trim: ["clipId", "duration", "inPoint", "outPoint", "requireSelected"],
  split: ["clipId", "time", "requireSelected"],
  move: ["clipId", "startTime", "trackId", "requireSelected"],
  delete: ["clipId", "requireSelected"],
  ripple_delete: ["clipId", "requireSelected"],
  auto_caption: ["clipId", "language"],
  inputs: [],
  import_media: ["inputId"],
  caption_start: ["clipId", "clipIds", "language"],
  job: ["jobId", "operation", "index"],
  export: ["jobId", "operation", "preset", "params"],
  inspect: ["operation", "offset", "query", "clipId", "trackId"],
  operate: ["operation", "params", "requireSelected"],
};

export const ACTIONS = Object.freeze(Object.keys(fields));
export const MAX_RESULT_BYTES = 512 * 1024;

export function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function invalid(message) {
  fail("INVALID_ARGUMENT", message);
}

function checkId(key, value) {
  if (typeof value !== "string" || !value.trim() || value.length > 256 || value.includes("\0")) {
    invalid(`Provide a valid ${key} from the latest draft.`);
  }
}

// UI commands are data, never property paths, event handlers or project patches.
function parameters(value, depth = 0) {
  if (depth > 10) invalid("Parameters are too deeply nested.");
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1e10) return;
  if (typeof value === "string" && value.length <= 65536 && !value.includes("\0")) return;
  if (Array.isArray(value) && value.length <= 2048) {
    for (const v of value) parameters(v, depth + 1);
    return;
  }
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    for (const [key, v] of Object.entries(value)) {
      if (!/^[a-zA-Z0-9_-]{1,80}$/.test(key) ||
          /^(?:__proto__|constructor|prototype|path|url|endpoint|fileHandle|sessionId|workspaceId|approved|confirmed|captionIntent|intranetOnly|script|html)$/i.test(key)) {
        invalid("Unexpected or restricted parameter.");
      }
      parameters(v, depth + 1);
    }
    return;
  }
  invalid("Invalid operation parameter.");
}

export function validateRequest(request) {
  if (!request || typeof request !== "object" || Array.isArray(request) ||
      !Object.hasOwn(request, "action") || !ACTIONS.includes(request.action)) {
    invalid("Choose a supported OpenReel action.");
  }
  const { action, expectedRevision } = request;
  const needsRevision = !["read", "inputs", "inspect", "job"].includes(action) &&
    (action !== "export" || request.operation === "start");
  for (const [key, value] of Object.entries(request)) {
    if (key === "action" || (needsRevision && key === "expectedRevision")) continue;
    if (!fields[action].includes(key)) invalid(`Unexpected field for ${action}.`);
    if (key === "requireSelected") {
      if (typeof value !== "boolean") invalid("requireSelected must be a boolean.");
      if (value && action === "operate") checkId("params.clipId", request.params?.clipId);
    } else if (key === "params") {
      if (!value || Array.isArray(value) || typeof value !== "object") invalid("Use named parameters.");
      parameters(value);
      if (JSON.stringify(value).length > 131072) invalid("Oversized parameters.");
    } else if (key === "index" || key === "offset") {
      if (!Number.isSafeInteger(value) || value < (key === "index" ? 1 : 0)) invalid("Invalid index or offset.");
    } else if (key === "operation" || key === "query") checkId(key, value);
    else if (key === "preset") {
      if (!["mp4", "4k", "1080p-high", "1080p-60", "wav", "custom"].includes(value)) invalid("Unknown preset.");
    } else if (key === "language") {
      if (!["auto", "zh", "en"].includes(value)) invalid("Choose auto, zh or en for captions.");
    } else if (key === "clipIds") {
      if (Object.hasOwn(request, "clipId") || !Array.isArray(value) || !value.length || value.length > 100 ||
          new Set(value).size !== value.length) invalid("Provide clipId or 1–100 distinct clipIds, never both.");
      for (const clipId of value) checkId("clipId", clipId);
    } else if (key.endsWith("Id")) checkId(key, value);
    // The timeline allocates display resources in proportion to its duration.
    else if (!Number.isFinite(value) || value < 0 || value > 86400 || (key === "duration" && value === 0)) {
      invalid(`${key} must be finite seconds within one day. Duration must be positive.`);
    }
  }
  if (action === "job" && !["status", "cancel", "listen", "download", "resume", "clear", "settings"].includes(request.operation ?? "status")) invalid("Invalid job operation.");
  if (action === "job" && (request.operation === "listen") !== (request.index !== undefined)) invalid("Supply a 1-based index only for listen.");
  if (action === "export" && !["plan", "start", "status", "cancel"].includes(request.operation)) invalid("Choose an export operation.");
  if (action === "export" && (["plan", "start"].includes(request.operation) ? request.jobId !== undefined :
      request.params !== undefined || request.preset !== undefined)) invalid("Supply job IDs only for status and cancel, and settings only for plan and start.");
  if (action === "inspect" && !["state", "operations", "controls", "items", "history", "shortcuts", "media", "tracks", "markers"].includes(request.operation ?? "state")) invalid("Unknown inspection.");
  if (!needsRevision) return;
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER) {
    invalid("Provide expectedRevision from the latest draft.");
  }
  if (action === "export") return;
  if (action === "caption_start" && Object.hasOwn(request, "clipIds")) return;
  if (action === "operate") {
    checkId("operation", request.operation);
    if (request.operation.startsWith("mcp.")) {
      const args = request.params ?? {};
      const allowed = ["serviceId","tool","permission","enabled"];
      if (request.requireSelected !== undefined || Object.keys(args).some(key => !allowed.includes(key)) ||
          (args.permission !== undefined && !["auto","ask","deny"].includes(args.permission)) ||
          (args.enabled !== undefined && typeof args.enabled !== "boolean")) invalid("Use the advertised MCP operation parameters.");
      for (const key of ["serviceId","tool"]) if (args[key] !== undefined) checkId(key,args[key]);
    }
    return;
  }
  if (action === "import_media") return checkId("inputId", request.inputId);
  if (action === "insert") checkId("mediaId", request.mediaId);
  else checkId("clipId", request.clipId);
  if (action === "move" && request.startTime === undefined) invalid("Specify startTime for move.");
  if (action === "split" && request.time === undefined) invalid("Specify time for split.");
  if (action === "trim" && request.duration === undefined &&
      request.inPoint === undefined && request.outPoint === undefined) {
    invalid("Specify a duration or source trim points.");
  }
  if (request.duration !== undefined && request.outPoint !== undefined) {
    invalid("Choose duration or outPoint, not both.");
  }
}
