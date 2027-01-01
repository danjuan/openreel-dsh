import "../test/install-local-storage-mock";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEngineStore } from "../stores/engine-store";
import { createEmptyProject } from "../stores/project/project-helpers";
import { useProjectStore } from "../stores/project-store";
import { recordEvidence, requireOperations } from "../test/agent-coverage";
import { createSession } from "./session";
import { createAgentEditor } from "./agent-editor";
import { openStorage } from "./storage";
import { createMcpController, type McpBridge, type McpState } from "./mcp";
import { createMcpOperations } from "./mcp-operations";
import { McpPanel } from "./McpPanel";

vi.mock("./storage", () => ({ openStorage: vi.fn() }));
const completed = requireOperations(createMcpOperations(createMcpController(), () => undefined));
const call = () => ({ signal:new AbortController().signal, deadline:Date.now()+30000, isActive:async () => true });
const el = (name: string) => screen.getByTestId("mcp-" + name);
const click = (name: string) => fireEvent.click(el(name));
const service = { serviceId:"service-id" };
const secretUrl = "https://private.invalid/mcp";

let session: Awaited<ReturnType<typeof createSession>>;
let agent: ReturnType<typeof createAgentEditor>;
let panel: AbortController;
let host: McpState;
let notify: (state: McpState) => void;
const request = vi.fn<Parameters<McpBridge["request"]>, ReturnType<McpBridge["request"]>>();
const commit = vi.fn();

function connect(active = true) {
  panel = new AbortController();
  host = { active, available:true, version:7, services:[{
    id:service.serviceId, name:"Studio", enabled:true, status:"ready", type:"streamable-http",
    url:secretUrl, hasSecret:true, secretKey:"PrivateHeader", tools:[
      { name:"search", permission:"ask", description:"Owner-only description" },
    ],
  }] };
  request.mockReset().mockImplementation(async data => {
    if (data.op === "exit") host = { ...host, active:false };
    if (data.op === "state") host = { ...host, services:host.services.map(s => ({ ...s, status:"idle" })) };
    if (data.op === "review") host = { ...host, approval:undefined };
    notify(host);
    return host;
  });
  session.mcp.attach({ signal:panel.signal, request, subscribe(cb){
    notify = cb;
    cb(host);
    return () => {};
  } });
}

beforeEach(async () => {
  vi.spyOn(useEngineStore.getState(),"initialize").mockResolvedValue(undefined);
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  commit.mockClear();
  vi.mocked(openStorage).mockResolvedValue({
    load:async () => ({ version:2, revision:3, project:createEmptyProject("Fresh") }),
    loadCaptionTasks:async () => [], loadRecovery:vi.fn(), backup:vi.fn(), discard:vi.fn(), commit, close:vi.fn(),
  } as unknown as Awaited<ReturnType<typeof openStorage>>);
  session = await createSession({ workspaceId:"test", sessionId:"isolated", locale:"en" });
  agent = createAgentEditor(session);
  connect();
  render(<main className="pi-draft-editor"><McpPanel mcp={session.mcp} /></main>);
});
afterEach(() => {
  cleanup();
  agent.dispose();
  session.dispose();
  vi.restoreAllMocks();
});

const dispatch = (operation: string, params = {}, expectedRevision = 3) =>
  agent.execute({ action:"operate", operation, params, expectedRevision }, call());
async function run(name: string, params = {}) {
  await act(async () => {
    const result = await dispatch(name,params);
    expect(result).toMatchObject({ operation:name, status:"view", revision:3, mcp:session.mcp.readback() });
    expect(JSON.stringify(result)).not.toMatch(/private\.invalid|PrivateHeader|Owner-only description|secret-value/);
  });
  completed(name);
}

function read() {
  const { form, confirm, pending, success } = session.mcp.getState();
  return {
    open:!!screen.queryByTestId("mcp-dialog"),
    active:el("open").getAttribute("data-mcp-active"),
    form:form?.service?.id ?? !!form, confirm, pending, success,
    name:screen.queryByTestId<HTMLInputElement>("mcp-name")?.value,
    status:screen.queryByTestId("mcp-service")?.getAttribute("data-status"),
    exit:!!screen.queryByTestId("mcp-exit"),
    title:screen.queryByRole("dialog")?.textContent,
  };
}

it.each([
  ["mcp.open", {}], ["mcp.close", {}], ["mcp.add", {}], ["mcp.cancel", {}],
  ["mcp.edit", service], ["mcp.test", service], ["mcp.list", {}], ["mcp.refresh", service],
  ["mcp.enable", { ...service, enabled:false }], ["mcp.remove", service],
  ["mcp.permission", { ...service, tool:"search", permission:"auto" }], ["mcp.exit", {}],
] as const)("%s matches the owner controls without changing the saved draft", async (name, params) => {
  async function prepare(manual: boolean) {
    if (name !== "mcp.open" && name !== "mcp.exit") click("open");
    if (name === "mcp.cancel") {
      if (manual) click("add");
      else await run("mcp.add");
    }
  }
  const history = useProjectStore.getState().actionHistory.getDisplayHistory();
  await prepare(true);
  const before = read();
  await act(async () => {
    if (name === "mcp.permission") fireEvent.change(el("permission"), { target:{ value:"auto" } });
    else click(name.slice(4));
  });
  const manual = read();
  expect(manual).not.toEqual(before);
  const sent = request.mock.calls.map(([data]) => data);
  act(() => { panel.abort(); connect(); });
  await prepare(false);
  expect(read()).toEqual(before);
  await run(name,params);
  expect(read()).toEqual(manual);
  expect(request.mock.calls.map(([data]) => data)).toEqual(sent);
  expect(session.getState()).toMatchObject({ revision:3, dirty:false });
  expect(useProjectStore.getState().actionHistory.getDisplayHistory()).toEqual(history);
  expect(commit).not.toHaveBeenCalled();
  recordEvidence("ui",name);
});

it("revokes access immediately when the exit notification beats the RPC response", async () => {
  request.mockImplementationOnce(async (_, signal) => {
    host = { ...host, active:false };
    notify(host);
    expect(session.mcp.active()).toBe(false);
    expect(session.mcp.readback().services).toEqual([]);
    await Promise.resolve();
    signal!.throwIfAborted();
    return host;
  });
  await run("mcp.exit");
  expect(read()).toMatchObject({ open:false, exit:false, pending:undefined });
  expect(session.mcp.getState().error).toBeUndefined();
});

it("rejects a late exit response after losing the editor connection", async () => {
  request.mockImplementationOnce(async () => {
    host = { ...host, active:false };
    notify(host);
    panel.abort();
    return host;
  });
  await act(async () => {
    await expect(session.mcp.exit()).rejects.toThrow(/Check the editor/);
  });
  expect(session.mcp.getState()).toEqual({ open:false });
  expect(screen.queryByTestId("mcp-open")).toBeNull();
});

it("withholds management commands outside expert mode and rechecks after going offline", async () => {
  act(() => notify({ ...host, active:false }));
  const inspect = () => agent.execute({ action:"inspect", operation:"operations", query:"mcp." },call());
  expect(await inspect()).toMatchObject({ total:0, entries:[] });
  await expect(dispatch("mcp.open")).rejects.toThrow(/Unknown/);
  click("open");
  expect(el("service")).toHaveTextContent("Studio");
  expect(session.mcp.readback().services).toEqual([]);
  act(() => notify(host));
  expect(await inspect()).toMatchObject({ total:12 });
  await expect(dispatch("mcp.edit",service,2)).rejects.toThrow(/changed/);
  await expect(dispatch("mcp.test",{ serviceId:"missing" })).rejects.toThrow(/changed/);
  await expect(dispatch("mcp.permission",{ ...service, tool:"fake", permission:"auto" })).rejects.toThrow(/Unknown/);
  await expect(dispatch("mcp.permission",{ ...service, tool:"search", permission:"allow" })).rejects.toThrow("Use the advertised MCP operation parameters.");
  await expect(dispatch("mcp.add",{ secret:"not-allowed" })).rejects.toThrow();
  await expect(dispatch("mcp.add",{ command:"not-allowed" })).rejects.toThrow();
  await expect(dispatch("mcp.add",{ url:secretUrl })).rejects.toThrow();
  await expect(dispatch("mcp.review",{ allow:true })).rejects.toThrow();
  await act(async () => {
    await expect(agent.execute({ action:"operate", operation:"mcp.remove", params:service, expectedRevision:3 },
      { ...call(), isActive:async () => { panel.abort(); return true; } })).rejects.toThrow(/ended/);
  });
  expect(await inspect()).toMatchObject({ total:0 });
  expect(screen.queryByTestId("mcp-open")).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

it("excludes all MCP controls and the user's changes from generic inspection and synthetic submission",async () => {
  vi.spyOn(HTMLElement.prototype,"getClientRects").mockReturnValue([new DOMRect(0,0,50,30)] as unknown as DOMRectList);
  const controls = () => agent.execute({ action:"inspect", operation:"controls" },call());
  expect(await controls()).toMatchObject({ total:0 });
  await run("mcp.edit",service);
  expect(el("credential")).toHaveValue("");
  expect(el("url")).toHaveValue(secretUrl);
  fireEvent.input(el("credential"),{ target:{ value:"secret-value" } });
  await expect(dispatch("mcp.cancel")).rejects.toThrow(/unedited/);
  await expect(dispatch("mcp.close")).rejects.toThrow(/pending/);
  expect(await controls()).toMatchObject({ total:0 });
  click("save");
  click("probe");
  expect(request).not.toHaveBeenCalled();
  click("cancel");
  await run("mcp.remove",service);
  click("confirm");
  expect(request).not.toHaveBeenCalled();
  act(() => notify({ ...host, version:8 }));
  expect(screen.queryByTestId("mcp-confirm")).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent("changed");
});

it("keeps one-shot approvals owner-only and invalidates them on disconnect",async () => {
  const approval = { id:"one-time-private", service:"Studio", tool:"search", args:{ query:"private search" } };
  act(() => notify({ ...host, approval }));
  expect(el("dialog")).toHaveTextContent("private search");
  expect(JSON.stringify(session.mcp.readback())).not.toMatch(/one-time-private|private search/);
  await expect(dispatch("mcp.cancel")).rejects.toThrow();
  await expect(dispatch("mcp.enable",{ ...service, enabled:false })).rejects.toThrow();
  click("approve");
  expect(request).not.toHaveBeenCalled();
  await act(async () => { click("reject"); });
  expect(request).toHaveBeenCalledWith({ op:"review", id:approval.id, allow:false }, expect.anything());
  expect(screen.queryByTestId("mcp-dialog")).toBeNull();
  act(() => { notify({ ...host, approval }); panel.abort(); });
  expect(screen.queryByTestId("mcp-dialog")).toBeNull();
  await session.mcp.review(approval.id,true);
  expect(request).toHaveBeenCalledTimes(1);
});

it("shows a local command before testing and never resubmits stale or cancelled proposals",async () => {
  await run("mcp.add");
  const config = { name:"Local", type:"stdio", command:"example", args:["--test"] } as const;
  await act(async () => session.mcp.configure("test",{ ...config, args:[...config.args] }));
  expect(el("dialog")).toHaveTextContent("example");
  expect(el("dialog")).toHaveTextContent("--test");
  expect(request).not.toHaveBeenCalled();
  const stale = session.mcp.getState().confirm!;
  click("cancel");
  await session.mcp.confirm(stale);
  expect(request).not.toHaveBeenCalled();
  click("cancel");
  await run("mcp.enable",{ ...service, enabled:false });
  const change = session.mcp.getState().confirm!;
  request.mockRejectedValueOnce(new Error(secretUrl));
  await act(async () => { await expect(session.mcp.confirm(change)).rejects.toThrow(/Check the editor/); });
  expect(screen.getByRole("alert")).not.toHaveTextContent(secretUrl);
  expect(el("service")).toHaveAttribute("data-enabled","true");
  expect(screen.queryByTestId("mcp-confirm")).toBeNull();
});
