// One source for discovery and validation. No reflective access to store methods.
export type Args = Record<string, unknown>;
export type Spec = Record<string, string>;
export type Mode = "view" | "edit" | "review" | "control";
export type Operation = {
  mode: Mode;
  params: Spec;
  run: (data: Args) => unknown;
};

export function checkParams(spec: Spec, data: Args) {
  for (const key of Object.keys(data)) {
    if (!Object.hasOwn(spec, key)) throw new Error("Unexpected parameter: " + key);
  }
  for (const [key, format] of Object.entries(spec)) {
    const value = data[key];
    if (format.endsWith("?") && value === undefined) continue;
    const type = format.replace(/\?$/, "");
    if (type === "string" && typeof value === "string" && value.trim()) continue;
    if (type === "boolean" && typeof value === "boolean") continue;
    if (type === "object" && value && typeof value === "object" && !Array.isArray(value)) continue;
    if (type === "array" && Array.isArray(value)) continue;
    if (type === "ids" && Array.isArray(value) && value.every(v => typeof v === "string" && v.trim())) continue;
    if (type.includes("|") && typeof value === "string" && type.split("|").includes(value)) continue;
    if (type === "value" && ["boolean", "number", "string"].includes(typeof value)) continue;
    if (typeof value === "number" && Number.isFinite(value)) {
      const [kind, min, max] = type.split(" ");
      if ((kind === "number" || (kind === "integer" && Number.isInteger(value))) &&
          value >= Number(min) && value <= Number(max)) continue;
    }
    throw new Error("Expected " + key + " (" + format + "). Inspect operations for allowed parameters.");
  }
}

export function operation(mode: Mode, params: Spec, run: Operation["run"]): Operation {
  return { mode, params, run };
}

export function pick<T extends string>(value: unknown, values: readonly T[]): T {
  const item = values.find(v => v === value);
  if (item === undefined) throw new Error("Choose one of " + values.join(", "));
  return item;
}

export function string(data: Args, key: string) { return data[key] as string; }
export function number(data: Args, key: string) { return data[key] as number; }

export const seconds = "number 0 86400";
export const duration = "number 0.001 86400";
export const flag = { enabled: "boolean" };
export const target = { clipId: "string" };
export const track = { trackId: "string" };
