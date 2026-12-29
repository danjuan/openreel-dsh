import { appendFileSync } from "node:fs";
import { afterAll, afterEach, expect } from "vitest";

// The acceptance runner joins this record to Vitest's independent verdict for
// the same test. Never record arguments, clip data, addresses or tool results.
const output = process.env.OPENREEL_OPERATIONS_EVIDENCE;
type Kind = "operation" | "action" | "ui";
const calls: { kind: Kind; name: string; checks: number }[] = [];
export function recordEvidence(kind: Kind, name: string) {
  if (output) calls.push({ kind, name, checks: expect.getState().assertionCalls });
}
if (output) {
  afterEach(({ task }) => {
    if (!calls.length) return;
    const entry = { file: task.file?.name, test: task.name, assertions: expect.getState().assertionCalls,
      calls: calls.splice(0) };
    appendFileSync(output, JSON.stringify(entry) + "\n");
  });
}

// A reference in the AST is insufficient if a branch never ran or was skipped.
// Keep targeted vitest -t runs usable. The full check enables the run ledger.
export function requireOperations(operations: Record<string,unknown> | string[]) {
  const missing = new Set(Array.isArray(operations) ? operations : Object.keys(operations));
  if (import.meta.env.VITE_OPENREEL_VERIFY_OPERATIONS === "1") {
    afterAll(() => expect([...missing], "Agent operations without a completed test call").toEqual([]));
  }
  return (name:string) => {
    missing.delete(name);
    recordEvidence("operation", name);
  };
}
