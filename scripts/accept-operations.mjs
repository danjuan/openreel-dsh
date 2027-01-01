// Run with an unpacked DSH_RUNTIME_ROOT. No installation, live workspace,
// credential, network, provider or real recording is used by these tests.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ACTIONS } from "../src/edits/request.js";
import { commands } from "./agent-coverage.mjs";

// Run: DSH_RUNTIME_ROOT=<unpacked DSH> node scripts/accept-operations.mjs
// Replay the checks without executing tests: node scripts/accept-operations.mjs --verify
const root = fileURLToPath(new URL("../", import.meta.url));
const web = join(root, "editor/apps/web");
const out = resolve(root, process.env.OPENREEL_PACKAGE_RESULTS || "output/acceptance", "operations");
const raw = name => join(out, name);
const read = path => readFileSync(path, "utf8");
const save = (name, value) => writeFileSync(raw(name), value);
const json = (name, value) => save(name, JSON.stringify(value, null, 2) + "\n");
const lines = value => value.trimEnd().split(/\r?\n/).filter(Boolean);
const rows = name => lines(read(join(root, "docs", name))).slice(1).map(row => row.split("\t"));
const native = ["test/host-runtime.mjs", "test/inputs.test.mjs", "test/host.test.mjs", "test/edits-flow.test.mjs",
  "test/edits.test.mjs", "test/mcp.test.mjs"];
const actions = {
  inputs: "DSH 执行 inputs，核对消息附件与文件引用的分页读取、授权范围及返回字段",
  read: "读取空项目并核对版本和素材列表",
  import_media: "核对已提交草稿的素材 ID、文件名与字节数",
  insert: "核对已提交时间线中的素材 ID 和片段时长",
  caption_start: "核对单段与多段字幕任务、免确认保存及手动预览",
  job: "查询任务、取消并检查审核窗口已关闭及版本未增加",
  auto_caption: "核对直接请求与手动审核两条路径的保存版本、字幕数和时间",
  move: "核对绑定字幕随媒体片段移动后的时间",
  trim: "核对裁剪后的绑定字幕区间",
  split: "核对拆分后两段字幕的起点和时长",
  delete: "核对片段与关联字幕删除、总时长及已保存版本",
  ripple_delete: "核对右侧片段与关联字幕前移",
  export: "检查 MP4 导出计划、时长与编码设置，未在本测试中写出真实文件",
  inspect: "按片段 ID 查验返回条目与素材 ID",
  operate: "通过编辑器调度器操作构图网格，核对实际预览状态与版本",
};
const errors = [];
const operations = new Map();
const coverage = rows("agent-coverage.tsv");
const definitions = coverage.filter(row => row[0].startsWith("operate "));
const declaredActions = coverage.filter(row => row[0].startsWith("action ")).map(row => row[0].slice(7)).sort();
if (JSON.stringify(declaredActions) !== JSON.stringify([...ACTIONS].sort()) ||
    JSON.stringify(declaredActions) !== JSON.stringify(Object.keys(actions).sort())) errors.push("Action catalogue or verification descriptions changed.");
for (const [name, mode] of rows("agent-operations.tsv")) {
  if (operations.has(name)) errors.push("Duplicate operation " + name);
  const records = definitions.filter(row => row[0] === "operate " + name);
  if (records.length !== 1) errors.push("Missing or duplicate owner for " + name);
  operations.set(name, { mode, file: records[0]?.[3] });
}
for (const [key] of definitions) if (!operations.has(key.slice(8))) errors.push("Unlisted " + key);
if (operations.size < 153 || ACTIONS.length < 15) errors.push("Operation catalogue below baseline.");
const owners = [...new Set([...operations.values()].map(row => row.file).filter(Boolean))];
const sourceOf = file => join(web, "src/dsh", file.replace(/\.test\.tsx?$/, ".ts"));
for (const file of owners) {
  const source = sourceOf(file);
  const parsed = commands(source, read(source));
  const actual = parsed.map(item => item.name).sort();
  const expected = [...operations].filter(([, row]) => row.file === file).map(([name]) => name).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) errors.push("Runtime owner list changed " + file);
}
const targets = [...owners, "agent-acceptance.test.tsx", "agent-shortcuts.test.ts", "agent-jobs.test.tsx", "session.test.ts",
  "caption-audio.test.ts", "caption-batches.test.ts", "caption-merge.test.ts",
  "agent-workspace-parity.test.tsx", "agent-inspector-parity.test.tsx", "agent-overlay-parity.test.tsx",
  "agent-timeline-parity.test.tsx"]
  .map(file => "src/dsh/" + file);
const sources = [
  ...targets.map(file => join(web, file)), ...owners.map(sourceOf),
  ...["src/host", "src/client", "test"].flatMap(dir => readdirSync(join(root, dir)).sort()
    .filter(name => /^(?:accept-)?mcp(?:[.-].*)?\.m?js$/.test(name)).map(name => join(root, dir, name))),
  ...["src/client/plugin.js", "src/client/tab.js", "test/harness-ui.mjs", "scripts/accept-package.mjs",
    "scripts/accept-parity.mjs", "scripts/build.mjs"].map(file => join(root, file)),
  ...["pi/editor-copy.ts", "pi/editor-copy-runtime.ts", "pi/asset-copy.ts", "pi/asset-copy-zh-CN.json",
    "pi/inspector-copy.ts", "pi/timeline-copy.ts", "dsh/operation-review.ts"].map(file => join(web, "src", file)),
  ...["pi-editor-copy.ts", "pi-editor-zh-CN.json", "pi-editor-presets-zh-CN.json"].map(file => join(web, "vite-plugins", file)),
  ...["dsh/mcp.ts", "dsh/mcp.css", "dsh/McpPanel.tsx", "components/editor/Toolbar.tsx"].map(file => join(web, "src", file)),
  ...native.map(file => join(root, file)),
  ...["dsh/agent-jobs.ts", "dsh/automatic-captions.ts", "dsh/caption-error.ts", "dsh/main.tsx", "dsh/agent-export.ts", "dsh/session.ts", "dsh/operation-schema.ts", "test/agent-coverage.ts",
    "dsh/storage.ts", "dsh/draft-history.ts", "dsh/caption-batches.ts", "dsh/caption-script.ts", "dsh/opencc-ts.json", "dsh/caption-audio.ts",
    "dsh/CloudCaptions.tsx", "dsh/caption-merge.ts", "dsh/caption-limits.ts", "dsh/flac.ts",
    "stores/project-store.ts", "stores/project/clip-slice.ts", "stores/project/media-slice.ts", "stores/project/subtitle-slice.ts",
    "components/editor/Preview.tsx", "components/editor/ProjectSwitcher.tsx", "components/editor/dialogs/DraftPropertyDialog.tsx",
    "components/editor/timeline/TimelineSettings.tsx", "components/editor/timeline/timeline-loop.ts",
    "components/editor/timeline/ClipContextMenu.tsx", "components/editor/timeline/ClipComponent.tsx",
    "components/editor/timeline/RippleTrimDialog.tsx", "dsh/ripple-trim.ts",
    "components/editor/inspector/AudioEffectsSection.tsx",
    "components/editor/ProjectCaptionControls.tsx", "components/editor/timeline/TrackHeader.tsx", "components/editor/AssetsPanel.tsx",
    "hooks/useKeyboardShortcuts.ts", "services/keyboard-shortcuts.ts", "stores/project/smooth-slow-motion.ts",
    "components/editor/inspector/KeyframesSection.tsx", "components/editor/inspector/SpeedSection.tsx",
    "bridges/audio-bridge-effects.ts"].map(file => join(web, "src", file)),
  ...["action-executor", "inverse-action-generator", "action-history"].map(file => join(root, "editor/packages/core/src/actions", file+".ts")),
  ...["export/aac-timing", "export/webcodecs-backend", "export/export-engine", "export/encoder-backend", "audio/realtime-audio-graph",
    "audio/audio-engine", "media/aac-preroll", "media/extract-audio", "media/mediabunny-engine"]
    .map(file => join(root, "editor/packages/core/src", file+".ts")),
  ...["test/chat-workflow.mjs", "test/loopback-model.mjs", "test/accept-desktop.mjs", "test/accept-live.mjs",
    "test/accept-fixture.mjs", "test/harness-browser.mjs", "test/accept-ripple-resume.mjs", "test/accept-ripple-transitions.mjs",
    "test/accept-audio-sync.mjs", "test/accept-long.mjs", "test/accept-speech.mjs", "test/accept-timeline.mjs",
    "test/accept-inspector.mjs", "test/accept-localization.mjs", "test/accept-caption-replay.mjs", "test/caption-replay.json",
    "test/caption-varied-fixture.mjs"].map(file => join(root, file)),
  ...["editor/packages/core/src/video/video-engine.ts","editor/packages/core/src/video/transition-engine.ts",
    "editor/apps/web/src/components/editor/preview/native-playback.ts", "editor/apps/web/src/components/editor/preview/transition-composition.ts",
    "src/edits/index.js", "src/edits/linked-captions.js", "src/edits/request.js", "src/host/index.js",
    "src/host/broker.js", "src/host/captions.js", "src/host/caption-service.js", "src/host/skill.js", "src/client/captions.js", "src/client/connection.js", "src/host/inputs.js", "scripts/agent-coverage.mjs", "scripts/accept-operations.mjs"].map(file => join(root, file)),
  join(root, "docs/agent-operations.tsv"), join(root, "docs/agent-coverage.tsv"),
];
const fingerprint = () => createHash("sha256").update(sources.map(file => relative(root, file) + "\n" + read(file)).join("\0")).digest("hex");
const hashes = () => Object.fromEntries(["native.tap", "vitest.json", "calls.jsonl"].map(file =>
  [file, createHash("sha256").update(readFileSync(raw(file))).digest("hex")]));
const digest = fingerprint();
const run = (args, cwd, env) => spawnSync(process.execPath, args, {
  cwd, encoding: "utf8", env: { ...process.env, ...env }, maxBuffer: 32 * 1024 * 1024,
});
const verifyOnly = process.argv.includes("--verify");
mkdirSync(out, { recursive: true });
if (!verifyOnly) {
  if (!process.env.DSH_RUNTIME_ROOT || !existsSync(join(process.env.DSH_RUNTIME_ROOT, "node_modules/@deepseek-ai/dsh/lib/bin.js"))) {
    throw new Error("Set DSH_RUNTIME_ROOT to an unpacked Harness runtime. A skipped native test is not acceptance evidence.");
  }
  json("run.json", { status: "started", digest });
  json("summary.json", { ok: false, errors: ["Acceptance run not yet completed."] });
  save("calls.jsonl", "");
  save("vitest.json", "{}\n");
  save("native.tap", "");
  const child = run(["node_modules/vitest/vitest.mjs", "run", ...targets, "--reporter=json",
    "--outputFile=" + raw("vitest.json"), "--maxWorkers=2", "--minWorkers=1"], web, {
    OPENREEL_OPERATIONS_EVIDENCE: raw("calls.jsonl"), VITE_OPENREEL_VERIFY_OPERATIONS: "1", CI: "1",
  });
  if (child.status !== 0) console.error((child.stderr + child.stdout).slice(-1200));
  const node = run(["--test", "--test-reporter=tap", ...native], root);
  save("native.tap", node.stdout ?? "");
  if (node.status !== 0) console.error((node.stderr + node.stdout).slice(-1200));
  json("run.json", { status: "finished", digest, hashes: hashes(), node: process.version, vitestExit: child.status,
    nativeExit: node.status, targets, native });
}

const runInfo = JSON.parse(read(raw("run.json")));
if (runInfo.status !== "finished" || runInfo.digest !== fingerprint()) errors.push("Stale or incomplete run. Repeat acceptance.");
for (const [file, hash] of Object.entries(hashes())) {
  if (hash !== runInfo.hashes?.[file]) errors.push("Changed test evidence: " + file);
}
if (runInfo.vitestExit !== 0 || runInfo.nativeExit !== 0) errors.push("A test runner failed.");
const report = JSON.parse(read(raw("vitest.json")));
const tap = read(raw("native.tap"));
const passed = new Map();
const key = (file, test) => basename(file) + "\0" + test;
for (const suite of report.testResults ?? []) {
  if (suite.status !== "passed") errors.push("Suite not passed " + basename(suite.name));
  for (const test of suite.assertionResults) {
    const id = key(suite.name, test.title);
    if (test.status !== "passed") errors.push("Incomplete test " + test.title);
    else if (passed.has(id)) errors.push("Ambiguous test name " + test.title);
    else passed.set(id, { file: relative(web, suite.name), test: test.title, result: test.status });
  }
}
if (!report.success || passed.size !== report.numTotalTests) errors.push("Not every Vitest case passed.");
for (const file of targets) {
  if (![...passed.values()].some(test => test.file === file)) errors.push("No executed case in " + file);
}
const tapPassed = [...tap.matchAll(/^ok \d+ - (.+)$/gm)].map(match => match[1]);
if (!tap.includes("# fail 0\n") || !tap.includes("# skipped 0\n") || !tap.includes("# todo 0\n") ||
    !tap.includes("# cancelled 0\n") || tapPassed.length !== Number(tap.match(/^# tests (\d+)/m)?.[1])) {
  errors.push("Missing, skipped or failed Node tests.");
}
const records = lines(read(raw("calls.jsonl"))).map(line => JSON.parse(line));
const evidence = new Map();
const item = (kind, name) => {
  const id = kind + " " + name;
  if (!evidence.has(id)) evidence.set(id, []);
  return evidence.get(id);
};
const seen = new Set();
for (const entry of records) {
  const id = key(entry.file, entry.test);
  const checked = passed.get(id);
  if (!checked || checked.file !== entry.file || seen.has(id) || !Number.isInteger(entry.assertions) || entry.assertions < 1) {
    errors.push("No unique passed test with assertions for " + entry.file + " " + entry.test);
    continue;
  }
  seen.add(id);
  for (const { kind, name, checks } of entry.calls) {
    const declared = kind === "action" ? ACTIONS.includes(name) : kind === "operation" ? operations.has(name) :
      kind === "ui" && (operations.has(name) || ACTIONS.includes(name));
    if (!declared || !Number.isInteger(checks) || checks < 0 || checks > entry.assertions) {
      errors.push("Invalid execution record " + kind + " " + name);
      continue;
    }
    if (kind === "ui" && !entry.calls.some(call => call.name === name && call.kind !== "ui")) {
      errors.push("Unpaired UI comparison " + name);
      continue;
    }
    const list = item(kind, name);
    const existing = list.find(test => test.file === checked.file && test.test === checked.test);
    if (existing) existing.calls++;
    else list.push({ ...checked, testAssertions: entry.assertions, calls: 1 });
  }
}
// These two existing tests perform direct comparisons without writing a
// separate UI marker. Check both the test outcome and the comparison itself.
const duck = item("operation", "audio.duck").find(test => test.test === "produces the inspector's exact podcast ducking envelope, undo and redo");
const duckSource = read(join(web, "src/dsh/audio-operations.test.ts"));
if (duck && duckSource.includes("render(createElement(AudioDuckingSection") && duckSource.includes("toEqual(manual.automation)")) {
  item("ui", "audio.duck").push(duck);
} else errors.push("Missing audio ducking panel comparison.");
const shortcuts = [...passed.values()].filter(test => test.file.endsWith("agent-shortcuts.test.ts") && test.test.includes("matches its actual shortcut"));
const shortcutSource = read(join(web, "src/dsh/agent-shortcuts.test.ts"));
const expectedShortcuts = Array.from(read(join(web, "src/services/keyboard-shortcuts.ts")).matchAll(/\baction:\s*"([^"]+)"/g), m => m[1]);
if (shortcuts.length !== expectedShortcuts.length || expectedShortcuts.some(name =>
  shortcuts.filter(item => item.test.split(" matches its actual shortcut ")[0].replace(/^'|'$/g, "") === name).length !== 1)) {
  errors.push("Incomplete keyboard comparison set.");
}
if (shortcuts.length && shortcutSource.includes("expect(agent).toEqual(manual)") && shortcutSource.includes("fireEvent.keyDown")) {
  item("ui", "shortcut").push(...shortcuts);
} else errors.push("Missing shortcut comparisons.");
const inputsTest = "DSH native tool batch crosses the authenticated Connection RPC transport";
if (tapPassed.includes(inputsTest) && read(join(root, "test/host-runtime.mjs")).includes('await run({ action: "inputs" })')) {
  item("action", "inputs").push({ file: "test/host-runtime.mjs", test: inputsTest, result: "passed" });
} else errors.push("The native inputs invocation did not pass.");

const entries = [];
function collect(kind, name, mode, owner) {
  const tests = item(kind, name);
  const ui = item("ui", name);
  const ownerPassed = tests.some(test => basename(test.file) === owner);
  if (!ownerPassed) errors.push("No successful call in " + owner + " for " + kind + " " + name);
  entries.push({
    kind, name, mode, owner, result: ownerPassed ? "passed" : "missing",
    comparison: ui.length ? "direct" : "not_demonstrated",
    verified: kind === "action" ? actions[name] : [...new Set(tests.map(test => test.test))].join(" | "),
    tests, ui,
  });
}
for (const [name, { mode, file }] of operations) collect("operation", name, mode, file);
for (const name of ACTIONS) collect("action", name, "tool", name === "inputs" ? "host-runtime.mjs" : "agent-acceptance.test.tsx");
const tally = kind => {
  const relevant = entries.filter(item => item.kind === kind);
  return { expected: relevant.length, passed: relevant.filter(item => item.result === "passed").length,
    directUI: relevant.filter(item => item.comparison === "direct").length };
};
const summary = { ok: !errors.length, operations: tally("operation"), actions: tally("action"),
  vitest: passed.size, node: tapPassed.length, shortcuts: shortcuts.length, digest: runInfo.digest, errors,
  notes: [
    "测试通过表示对应调用已完成且所属测试断言通过。断言计数以测试为单位，多次调用可能共享断言。",
    "direct 表示在相同夹具下独立触发 React 控件、键盘事件或编辑器处理函数并对比指定结果。[handler] 标出处理函数。其余未证明独立界面对照。",
    "使用 jsdom 和隔离 DSH 测试上下文，素材解码、存储、转录结果和批准为测试替身。未评估实际浏览器画面、用户授权或生产服务。",
  ] };
json("summary.json", summary);
json("evidence.json", { summary, entries });
const reportRows = entries.map(row => [row.kind, row.name, row.mode, row.result, row.comparison, row.verified,
  row.tests.map(t => t.file + " / " + t.test).join(" | "), row.ui.map(t => t.file + " / " + t.test).join(" | ")]);
save("operations.tsv", [["kind", "name", "mode", "result", "direct_ui", "verified", "passed_tests", "ui_tests"], ...reportRows]
  .map(row => row.map(field => String(field).replace(/[\t\r\n]+/g, " ")).join("\t")).join("\n") + "\n");
console.log(JSON.stringify(summary));
if (errors.length) process.exitCode = 1;
