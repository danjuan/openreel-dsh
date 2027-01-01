// This is a reviewed baseline, not a list derived from the tool's advertised
// coverage. UI or schema changes must produce a diff even if an action is reused.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { controlsIn } from "../editor/apps/web/vite-plugins/agent-controls.mjs";
import { ACTIONS } from "../src/edits/request.js";

const root = new URL("../", import.meta.url);
const web = "editor/apps/web/src/";
const ts = createRequire(new URL("../editor/apps/web/package.json", import.meta.url))("typescript");
const read = name => readFileSync(new URL(name, root), "utf8");
const ledger = new URL("docs/agent-coverage.tsv", root);
const header = "entry\tinvocation\tdefinition\ttest";
const hash = code => createHash("sha256").update(code).digest("hex").slice(0,16);
const modules = ["edit-operations", "view-operations", "overlay-operations", "audio-operations", "speed-operations",
  "agent-controls", "agent-editor", "agent-files", "mcp-operations"];
const key = n => (ts.isIdentifier(n) || ts.isStringLiteral(n)) ? n.text : "";

export function commands(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const out = [];
  function visit(n) {
    if (ts.isPropertyAssignment(n) && ts.isCallExpression(n.initializer) &&
        ["edit","view","bind","review","operation"].includes(key(n.initializer.expression))) {
      const mode = key(n.initializer.expression);
      const params = n.initializer.arguments[mode === "operation" ? 1 : 0];
      out.push({ name: key(n.name), mode: mode === "operation" ? key(n.initializer.arguments[0]) : mode,
        params: params.getText(tree).replace(/\s+/g," "), code:n.getText(tree).replace(/\s+/g," ") });
    }
    ts.forEachChild(n, visit);
  }
  visit(tree);
  return out;
}

export function checkCases(names, file, tests) {
  const errors = [];
  const runs = new Set();
  const tree = ts.createSourceFile(file, tests, ts.ScriptTarget.Latest, true);
  function walk(n) {
    if (ts.isCallExpression(n)) {
      const called = n.expression.getText(tree);
      if (/\b(it|test|describe)\.(skip|todo|only)\b/.test(called)) errors.push(file+" disabled test: "+called);
      if (["run","operate","roundTrip"].includes(called) && n.arguments.length && ts.isStringLiteral(n.arguments[0])) {
        runs.add(n.arguments[0].text);
      }
      if (called === "it.each" && /(?:roundTrip|run)\(name[,)]/.test(n.parent.expression === n ? n.parent.getText(tree) : "")) {
        let array = n.arguments[0];
        if (ts.isAsExpression(array)) array = array.expression;
        if (ts.isArrayLiteralExpression(array)) for (const entry of array.elements) {
          const first = ts.isArrayLiteralExpression(entry) ? entry.elements[0] : entry;
          if (ts.isStringLiteral(first)) runs.add(first.text);
        }
      }
    }
    ts.forEachChild(n, walk);
  }
  walk(tree);
  for (const name of names) if (!runs.has(name)) errors.push(name+" missing execution in "+file);
  if (!/\bexpect\s*\(/.test(tests)) errors.push(file+" missing assertions");
  return errors;
}

export function compare(existing, current) {
  const index = list => new Map(list.map(line => [line.split("\t")[0],line]));
  const old = index(existing), next = index(current);
  const errors = [];
  for (const [name,row] of next) {
    if (!old.has(name)) errors.push("Unregistered: "+row);
    else if (old.get(name) !== row) errors.push("Changed: "+row+"\n  was: "+old.get(name));
  }
  for (const [name,row] of old) if (!next.has(name)) errors.push("Removed: "+row);
  return errors;
}

export function collect() {
  const report = [], errors = [], names = new Set();
  const ids = new Map();
  function add(name, invocation, code, test) {
    const count = (ids.get(name) ?? 0)+1;
    ids.set(name,count);
    report.push([name+(count > 1 ? "#"+count : ""),invocation,hash(code),test].join("\t"));
  }
  for (const stem of modules) {
    const file = web+"dsh/"+stem+".ts";
    const ops = commands(file, read(file));
    const test = stem === "mcp-operations" ? "mcp-operations.test.tsx" : stem+".test.ts";
    // Include helpers used by operation bodies (target selection, validation,
    // UI readback). Their behavior can change without changing a call site.
    add("definition "+stem+".ts","editor",read(file),test);
    for (const op of ops) {
      if (names.has(op.name)) errors.push("Duplicate operation: "+op.name);
      names.add(op.name);
      add("operate "+op.name,op.mode+" "+op.params,op.code,test);
    }
    const cases = read(web+"dsh/"+test);
    errors.push(...checkCases(ops.map(op => op.name),test,cases));
    if (!cases.includes("requireOperations(") || !cases.includes("completed(")) errors.push(test+" missing runtime coverage ledger");
  }
  const editor = read(web+"dsh/agent-editor.ts");
  const catalog = read("docs/agent-operations.tsv").trimEnd().split("\n").slice(1);
  const expected = new Set(catalog.map(line => line.split("\t")[0]));
  for (const name of names) if (!expected.has(name)) errors.push(name+" is missing from inspect operations snapshot");
  for (const name of expected) if (!names.has(name)) errors.push(name+" has no implementation");
  if (expected.size !== catalog.length) errors.push("Duplicate operation in inspect operations snapshot");
  for (const link of ["...editOperations","...viewOperations","...controls.operations","...createFileOperations(",
    "...overlayOperations", "...audioOperations", "...speedOperations", "...createMcpOperations(", 'case "operate"', 'case "inspect"', "jobs.execute(", "editor.execute("]) {
    if (!editor.includes(link)) errors.push("Missing editor route "+link);
  }
  for (const path of ["operation-schema.ts","agent-export.ts","agent-jobs.ts","automatic-captions.ts"]) {
    add("definition "+path, "editor", read(web+"dsh/"+path), path === "operation-schema.ts" ? "agent-editor.test.ts" : "agent-jobs.test.tsx");
  }
  add("definition ripple-trim.ts", "editor", read(web+"dsh/ripple-trim.ts"), "edit-operations.test.ts");
  add("definition mcp.ts", "editor", read(web+"dsh/mcp.ts"), "mcp-operations.test.tsx");
  const jobs = read(web+"dsh/agent-jobs.test.tsx");
  for (const op of ["status","cancel","listen","download","resume","clear","settings","start","plan"]) {
    if (!jobs.includes('"'+op+'"')) errors.push("Missing job or export test: "+op);
  }
  for (const scenario of ["automatically captions two clips", "routes blocking direct caption commands",
    "preflights the whole selection", "preserves the timeline when a later service call fails", "stops automatic captions"]) {
    if (!jobs.includes(scenario)) errors.push("Missing automatic caption test: " + scenario);
  }
  if (/\b(it|test|describe)\.(skip|todo|only)\b/.test(jobs)) errors.push("Disabled job or export tests");
  const shortcuts = read(web+"dsh/agent-shortcuts.test.ts");
  if (!shortcuts.includes("it.each(keyboardShortcuts.getAllShortcuts())") ||
      !shortcuts.includes("expect(agent).toEqual(manual)") ||
      /\b(it|test|describe)\.(skip|todo|only)\b/.test(shortcuts)) errors.push("Missing keyboard comparison tests");
  const definitions = new Set([...read(web+"services/keyboard-shortcuts.ts")
    .matchAll(/\baction:\s*"([^"]+)"/g)].map(match => match[1]));
  for (const file of ["src/edits/request.js","src/host/index.js","src/host/skill.js"]) {
    add("definition "+file,"tool",read(file),"host-runtime.mjs");
  }
  for (const file of ["src/client/plugin.js", "src/client/tab.js", "src/client/mcp.js", "src/host/mcp.js",
    "src/host/mcp-services.js", "src/host/mcp-store.js", "src/host/mcp-policy.js", "src/host/mcp-transport.js"]) {
    const test = file.endsWith("transport.js") ? "mcp-transport.mjs" : "mcp.test.mjs";
    add("definition "+file,"openreel_mcp",read(file),test+" + accept-mcp.mjs");
  }
  for (const action of ["list","call"]) {
    add("tool openreel_mcp "+action,"expert",action,"mcp.test.mjs + accept-mcp.mjs");
  }
  for (const action of ACTIONS) {
    add("action "+action, "openreel",action, "host.test.mjs + host-runtime.mjs");
  }
  if (!read("editor/apps/web/vite.config.ts").includes("agentControlsPlugin()")) errors.push("Missing control metadata plugin");
  if (!read("package.json").includes("VITE_OPENREEL_VERIFY_OPERATIONS=1")) errors.push("Disabled execution checks");
  for (const dir of [web,"editor/packages/ui/src/"]) {
    for (const rel of readdirSync(new URL(dir,root),{recursive:true}).sort()) {
      if (!/\.[jt]sx?$/.test(rel) || /\.(?:spec|test|stories|d)\.[jt]sx?$/.test(rel) || /(^|\/)(__tests__|test)\//.test(rel)) continue;
      const path = dir+rel;
      const source = read(path);
      if (!/on[A-Z]|sectionId=|addEventListener|<button|<canvas|<select|<input|<textarea|role=|draggable=|registerHandler/.test(source)) continue;
      for (const { name,target,code } of controlsIn(path,source).rows) {
        if (target === "unmapped MCP control") errors.push(path+" "+name+" missing an MCP operation");
        for (const op of target.replace(/ \+ user$/, "").split(",")) {
          if (op.startsWith("mcp.") && !names.has(op)) errors.push(path+" "+name+" missing "+op);
        }
        for (const op of target.split(",")) if ((op === "shortcut" || op === "workspace.section" || op.startsWith("control.")) && !names.has(op)) {
          errors.push(path+" "+name+" missing "+op);
        }
        if (target === "shortcut" && !definitions.delete(name)) errors.push("Missing shortcut definition: "+name);
        const test = rel === "dsh/McpPanel.tsx" ? "mcp-operations" :
          target === "clip.rippleTrim" ? "agent-timeline-parity" :
          target === "workspace.section" ? "view-operations" :
          target === "shortcut" ? "agent-shortcuts" : target.includes("caption_start") ? "agent-jobs" :
          target.includes("draft.") ? "agent-editor" : target.includes("input +") ? "agent-files" : "agent-controls";
        add(path.slice(7)+" "+name,target,code,test+".test."+(["agent-jobs","agent-timeline-parity","mcp-operations"].includes(test) ? "tsx" : "ts"));
      }
    }
  }
  for (const name of definitions) errors.push("Shortcut not bound to editor and Agent: "+name);
  return { report:report.sort(), errors, count:names.size };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { report, errors, count } = collect();
  if (process.argv.includes("--write")) {
    writeFileSync(ledger, [header,...report,""].join("\n"));
  } else {
    errors.push(...compare(readFileSync(ledger,"utf8").trimEnd().split("\n").slice(1),report));
  }
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  }
  console.log(ACTIONS.length+" tool actions, "+count+" named operations, "+report.filter(s => s.startsWith("apps/") || s.startsWith("packages/")).length+
    " static bindings. This checks wiring. Run the behavior and browser tests separately.");
}
