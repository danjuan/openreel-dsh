import "../test/install-local-storage-mock";
import { createTrack, type Project } from "@openreel/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createEmptyProject } from "../stores/project/project-helpers";
import { useProjectStore } from "../stores/project-store";
import { useEngineStore } from "../stores/engine-store";
import { setPiEditorLocale } from "../pi/editor-copy-runtime";
import { reviewTitle, reviewMode } from "./operation-review";
import { createAgentEditor } from "./agent-editor";
import { createSession } from "./session";
import { openStorage } from "./storage";
import { editOperations } from "./edit-operations";
import { overlayOperations } from "./overlay-operations";
import { audioOperations } from "./audio-operations";
import { speedOperations } from "./speed-operations";
import { viewOperations } from "./view-operations";
import { createControls } from "./agent-controls";
import { createFileOperations } from "./agent-files";
import { createMcpOperations } from "./mcp-operations";
import { serializeDraft } from "./draft";
import { usePreviewOptions } from "./preview-options";
import { requireOperations } from "../test/agent-coverage";

const completed = requireOperations(["draft.reload","draft.legacy","draft.save","draft.recovery"]);

vi.mock("./storage", () => ({ openStorage: vi.fn() }));
const store = useProjectStore.getState;
const call = () => ({ signal:new AbortController().signal, deadline:Date.now()+30000, isActive:async () => true });
let session: Awaited<ReturnType<typeof createSession>>;
let agent: ReturnType<typeof createAgentEditor>;
let disk: Project, revision: number;
const commit = vi.fn(async (project: Project, before: number, active: () => boolean, _format = 2) => {
  if (revision !== before || !active()) throw new Error("Concurrent update");
  disk = structuredClone(project);
  return ++revision;
});
const confirm = vi.fn();
const send = (command: unknown) => agent.execute(command,call());
const inspect = (operation: string, args = {}) => send({ action:"inspect",operation,...args });
function operate(operation: string, params = {}, expectedRevision = revision) {
  return send({ action:"operate",operation,params,expectedRevision }).then(result => { completed(operation); return result; });
}
async function open(recover = false) {
  vi.mocked(openStorage).mockResolvedValue({
    load: async () => ({ version:2,revision,project:structuredClone(disk) }),
    loadCaptionTasks: async () => [],
    loadRecovery: async () => recover ? { savedAt:Date.now(), revision:revision+1,project:createEmptyProject("Unseen copy") } : undefined,
    backup:vi.fn(),discard:vi.fn(),commit,close:vi.fn(),
  } as unknown as Awaited<ReturnType<typeof openStorage>>);
  session = await createSession({ workspaceId:"workspace",sessionId:"chat",locale:"en" });
  agent = createAgentEditor(session);
}
function close() { agent.dispose(); session.dispose(); }
beforeEach(async () => {
  vi.spyOn(useEngineStore.getState(),"initialize").mockResolvedValue(undefined);
  vi.stubGlobal("confirm",confirm.mockReset().mockReturnValue(true));
  commit.mockClear();
  disk = createEmptyProject("Studio");
  disk.timeline.tracks.push({ ...createTrack("video","Take"),id:"video" });
  revision = 3;
  await open();
});
afterEach(() => {
  close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  usePreviewOptions.setState(usePreviewOptions.getInitialState(),true);
});

it("discovers the complete allowlist, with the parameters actually checked by each handler",async () => {
  expect(await inspect("operations", { query: "mcp." })).toMatchObject({ total: 0, entries: [] });
  session.mcp.attach({ signal: call().signal, request: vi.fn(), subscribe: receive => {
    receive({ active:true, available:true, version:1, services:[] });
    return () => {};
  } });
  const all = { ...editOperations,...viewOperations,...overlayOperations,...audioOperations,...speedOperations,
    ...createControls().operations,...createFileOperations(session,call),...createMcpOperations(session.mcp,call) };
  let offset: number | undefined = 0;
  const entries: unknown[] = [];
  while (offset !== undefined) {
    const page = await inspect("operations",{offset}) as { entries: unknown[]; nextOffset?:number };
    entries.push(...page.entries);
    offset = page.nextOffset;
  }
  expect(entries).toHaveLength(Object.keys(all).length+4);
  const rows = entries.map(entry => {
    const { operation, mode, params } = entry as {operation:string;mode:string;params:Record<string,string>};
    if (mode === "review") {
      setPiEditorLocale("zh-CN");
      expect(reviewTitle(operation)).not.toMatch(/执行此操作|[a-z]+\.[a-z]+/);
      setPiEditorLocale("en");
      expect(reviewTitle(operation)).toBe("OpenReel · " + operation);
    }
    return [operation,mode,JSON.stringify(params)].join("\t");
  }).sort();
  await expect(["operation\tmode\tparameters",...rows,""].join("\n"))
    .toMatchFileSnapshot("../../../../../docs/agent-operations.tsv");
  for (const [operation,{ mode,params }] of Object.entries(all)) {
    expect(entries).toContainEqual({ operation,mode,params,requiresRevision:true });
  }
  expect(await inspect("operations",{ query:"preview.rate" })).toMatchObject({
    entries:[{ operation:"preview.rate",params:{ rate:"number 0.1 4" } }],
  });
  await expect(operate("preview.rate",{rate:4.01})).rejects.toThrow();
  await expect(operate("toString")).rejects.toThrow();
  await expect(operate("track.add",{type:"video",approved:true})).rejects.toThrow();
  expect(commit).not.toHaveBeenCalled();
});

it("reads back rendered view state without saving or adding history",async () => {
  const before = serializeDraft(store().getFullProject());
  expect(await operate("preview.grid",{enabled:true})).toMatchObject({ status:"view",revision:3 });
  await operate("selection.set",{ids:["video"]});
  expect(await inspect("state")).toMatchObject({
    preview:{showCompositionGrid:true},selection:[{type:"track",id:"video"}],canUndo:false,
  });
  expect(await inspect("history")).toMatchObject({ total:0 });
  expect(await inspect("tracks")).toMatchObject({entries:[{id:"video",name:"Take"}]});
  expect(await inspect("markers")).toMatchObject({total:0});
  expect(await inspect("media")).toMatchObject({total:0});
  expect(serializeDraft(store().getFullProject())).toBe(before);
  expect(commit).not.toHaveBeenCalled();
});

it("saves a real track mutation, protects locked tracks, and persists undo and redo separately",async () => {
  const original = disk.timeline.tracks.length;
  await operate("track.add",{type:"audio",name:"Music"});
  expect(disk.timeline.tracks).toHaveLength(original+1);
  expect(disk.timeline.tracks.some(t=>t.name==="Music")).toBe(true);
  await operate("undo");
  expect(disk.timeline.tracks).toHaveLength(original);
  await operate("redo");
  expect(disk.timeline.tracks).toHaveLength(original+1);
  expect(commit).toHaveBeenCalledTimes(3);
  expect(await inspect("history")).toMatchObject({ total:1 });
  await operate("track.lock",{trackId:"video",enabled:true});
  expect(await inspect("operations",{trackId:"video",query:"track.remove"})).toMatchObject({
    entries:[{operation:"track.remove",disabledReason:expect.stringMatching(/locked/)}],
  });
  await expect(operate("track.remove",{trackId:"video"})).rejects.toThrow(/locked/);
  expect(confirm).not.toHaveBeenCalled();
  close();
  await open();
  expect(store().getTrack("video")?.locked).toBe(true);
  expect(store().project.timeline.tracks.some(t=>t.name==="Music")).toBe(true);
  expect(revision).toBe(7);
});

it("localizes a destructive review and keeps the exact target and cancellation boundary", async () => {
  const original = serializeDraft(store().getFullProject());
  setPiEditorLocale("zh-CN");
  try {
    confirm.mockReturnValue(false);
    await expect(operate("track.remove", { trackId:"video" })).rejects.toThrow(/cancel/);
    expect(confirm).toHaveBeenCalledWith("OpenReel · 确认删除轨道？\nvideo");
    expect(reviewTitle("shortcut", "editing.rippleDelete")).toContain("波纹删除所选片段");
    expect(["append","replace","clear"].map(reviewMode)).toEqual(["追加特效","替换已有特效","清空特效"]);
    expect(serializeDraft(store().getFullProject())).toBe(original);
    expect(commit).not.toHaveBeenCalled();
  } finally { setPiEditorLocale("en"); }
});

it("rejects cancelled, stale and offline commands without changing the real draft",async () => {
  const original = serializeDraft(store().getFullProject());
  confirm.mockReturnValue(false);
  await expect(operate("track.remove",{trackId:"video"})).rejects.toThrow(/cancel/);
  await expect(operate("draft.rename",{name:"No"},2)).rejects.toThrow(/changed/);
  await expect(agent.execute({ action:"operate",operation:"draft.rename",expectedRevision:3,params:{name:"No"} },
    { ...call(),isActive:async()=>false })).rejects.toThrow(/expired/);
  expect(serializeDraft(store().getFullProject())).toBe(original);
  expect(commit).not.toHaveBeenCalled();
});

it("restores the draft and history if a named operation fails storage",async () => {
  const before = serializeDraft(store().getFullProject());
  commit.mockRejectedValueOnce(new Error("Disk full"));
  await expect(operate("draft.rename",{name:"Lost"})).rejects.toThrow(/Disk full/);
  expect(serializeDraft(store().getFullProject())).toBe(before);
  expect(store().canUndo()).toBe(false);
  expect(session.getState()).toMatchObject({dirty:false,revision:3});
  expect(disk.name).toBe("Studio");
});

it("never reports an unchanged project as saved when a handler falsely returns success",async () => {
  vi.spyOn(editOperations["draft.rename"],"run").mockReturnValue({success:true});
  const result = await operate("draft.rename",{name:"Not really saved"});
  expect(result).toMatchObject({ status:"unchanged",revision:3 });
  expect(disk.name).toBe("Studio");
  expect(commit).not.toHaveBeenCalled();
});

it("respects manual edits, explicit draft.save, draft.reload and the legacy storage format",async () => {
  await store().renameProject("User edit");
  expect(await inspect("items")).toMatchObject({ status:"resolve_pending_edits" });
  await expect(operate("draft.rename",{name:"Overwrite"})).rejects.toThrow();
  confirm.mockReturnValueOnce(false);
  await expect(operate("draft.save")).rejects.toThrow(/cancel/);
  expect(disk.name).toBe("Studio");
  await operate("draft.save");
  expect(disk.name).toBe("User edit");
  await store().renameProject("Discard");
  expect(await operate("draft.reload")).toMatchObject({status:"reloaded"});
  expect(store().project.name).toBe("User edit");
  await operate("draft.legacy");
  expect(commit.mock.calls.at(-1)?.[3]).toBe(1);
  expect(revision).toBe(5);
});

it("draft.recovery leaves the choice and the local copy with the owner",async () => {
  close();
  await open(true);
  const prompt = await operate("draft.recovery");
  expect(prompt).toMatchObject({status:"awaiting_user",revision:3});
  expect(JSON.stringify(prompt)).not.toContain("Unseen copy");
  expect(session.getState().recoveryDetails).toBeTruthy();
  expect(store().project.name).toBe("Studio");
  expect(commit).not.toHaveBeenCalled();
});
