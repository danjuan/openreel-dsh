// Shared by the Harness tool boundary and the editor. Never accept an approval
// bit, an arbitrary project patch or a filesystem path from the model.
const fields = {
  read: [],
  insert: ["mediaId", "trackId", "startTime", "duration", "inPoint", "outPoint"],
  trim: ["clipId", "duration", "inPoint", "outPoint"],
  split: ["clipId", "time"],
  move: ["clipId", "startTime", "trackId"],
  delete: ["clipId"],
  ripple_delete: ["clipId"],
  auto_caption: ["clipId", "language"],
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
  if (typeof value !== "string" || !value.trim() || value.length > 256) {
    invalid(`Provide a valid ${key} from the latest draft.`);
  }
}

export function validateRequest(request) {
  if (!request || typeof request !== "object" || Array.isArray(request) ||
      !Object.hasOwn(request, "action") || !ACTIONS.includes(request.action)) {
    invalid("Choose a supported OpenReel action.");
  }
  const { action, expectedRevision } = request;
  for (const [key, value] of Object.entries(request)) {
    if (key === "action" || (action !== "read" && key === "expectedRevision")) continue;
    if (!fields[action].includes(key)) invalid(`Unexpected field for ${action}.`);
    if (key === "language") {
      if (!["auto", "zh", "en"].includes(value)) invalid("Choose auto, zh or en for captions.");
    } else if (key.endsWith("Id")) checkId(key, value);
    // The timeline allocates display resources in proportion to its duration.
    else if (!Number.isFinite(value) || value < 0 || value > 86400 || (key === "duration" && value === 0)) {
      invalid(`${key} must be finite seconds within one day. Duration must be positive.`);
    }
  }
  if (action === "read") return;
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER) {
    invalid("Provide expectedRevision from the latest draft.");
  }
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
