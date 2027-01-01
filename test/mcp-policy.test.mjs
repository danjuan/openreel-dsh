import test from "node:test";
import assert from "node:assert/strict";
import { modelResult, validateMcpRequest } from "../src/host/mcp-policy.js";

const call = (args) => validateMcpRequest({ action: "call", serviceId: "demo", tool: "search.assets", args });
const invalid = { code: "openreel/mcp-arguments" };
const privateResult = { code: "openreel/mcp-output" };

test("MCP accepts ordinary search filters and editing metadata without rewriting them", () => {
  validateMcpRequest({ action: "list" });
  call({});
  const args = {
    query: "黄昏的城市，寻找光影 4K / 24fps，A/B 对比",
    caption: "Basic animation — 16:9\n30% fade",
    filters: [
      { type: "video/mp4", frameRate: "30000/1001", time_code: "00:00:20.125", languageCode: "zh-CN" },
    ],
    profile: { duration: 0.5, tags: ["夜景", "半透明", "3.5"], preview: false, cursor: null },
  };
  const original = structuredClone(args);
  call(args);
  assert.deepEqual(args, original);
});

test("MCP checks nested aliases for local files, destinations, scripts, credentials and approvals", () => {
  for (const field of [
    "file",
    "files",
    "inputFile",
    "file_name",
    "workingDirectory",
    "source.path",
    "output-path",
    "host",
    "serverAddress",
    "baseURL",
    "api_endpoint",
    "redirectUri",
    "webhook",
    "code",
    "sourceCode",
    "js_code",
    "shellCommand",
    "scriptBody",
    "bash",
    "cmd",
    "exec",
    "allow",
    "isAllowed",
    "userApproval",
    "approve",
    "auto_approve",
    "approvedByUser",
    "skip-confirmation",
    "confirm",
    "userConsent",
    "grant",
    "bypassReview",
    "authorized",
    "clientSecret",
    "api_key",
    "accessToken",
    "password",
    "requestHeaders",
    "authorization",
    "constructor",
    "__proto__",
    "prototype",
    "sessionId",
    "workspaceId",
  ]) {
    assert.throws(() => call({ filters: [{ options: { [field]: true } }] }), invalid, field);
  }
  assert.throws(() => validateMcpRequest({ action: "list", args: {} }), invalid);
  assert.throws(() => call({ rows: new Array(513).fill(1) }), invalid);
  assert.throws(() => call({ text: "a".repeat(16385) }), invalid);
  assert.throws(() => call({ count: NaN }), invalid);
});

test("MCP rejects path, network and executable data in free-text filters", () => {
  for (const text of [
    "assets/demo.mp4",
    "a/b.mp4",
    "assets\\demo.mp4",
    "../media",
    "~/cache",
    "C:\\test",
    "\\\\host\\share",
    "打开 /tmp/demo",
    "素材／文件.mp4",
    "assets%2Fvideo",
    "file:demo",
    "https://example.invalid",
    "demo.invalid:1234",
    "localhost",
    "server:8080",
    "[::1]:8000",
    "127.0.0.1",
    "javascript:void(0)",
    "<script>1</script>",
    "bash -c echo",
    "eval(1)",
    "$(echo)",
    "Authorization: value",
    "Bearer DEMO_VALUE",
    "data:audio/wav;base64,YQ==",
  ]) {
    assert.throws(() => call({ filters: [{ query: text }] }), invalid, text);
  }
});

test("MCP screens echoed credentials, service origins and private stdio options in model output", () => {
  const http = { secret: "Bearer test-only-value", url: "https://demo.invalid/private/mcp" };
  const stdio = { command: "/opt/demo-cli", args: ["/private/fixture.js", "--token=fixture-value"] };
  const text = (value) => ({ content: [{ type: "text", text: value }] });
  for (const [config, echo] of [
    [http, http.secret],
    [http, "test-only-value"],
    [http, http.url],
    [http, "https://demo.invalid/other"],
    [http, "demo.invalid"],
    [stdio, stdio.command],
    [stdio, stdio.args[0]],
    [stdio, "fixture-value"],
    [http, "Authorization: OTHER_VALUE"],
  ]) {
    assert.throws(() => modelResult(text(echo), config), privateResult);
    assert.throws(() => modelResult({ tools: [{ description: echo }] }, config), privateResult);
  }
  assert.throws(
    () => modelResult({ content: [], structuredContent: { records: [{ apiKey: "test-only" }] } }, http),
    privateResult,
  );
  assert.throws(() => modelResult(text("中".repeat(65536)), http), privateResult);
  const result = { ...text("搜到 2 个结果"), structuredContent: { count: 2, items: [{ id: "demo" }] } };
  assert.deepEqual(modelResult(result, http), result);
});
