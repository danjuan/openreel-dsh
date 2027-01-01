import "../test/install-local-storage-mock";
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createClip, createTrack, type MediaItem, type TextClip } from "@openreel/core";
import { HistoryPanel } from "../components/editor/inspector/HistoryPanel";
import { useClipContextMenuItems } from "../components/editor/timeline/ClipContextMenu";
import { useGraphicsClipContextMenuItems } from "../components/editor/timeline/GraphicsClipContextMenu";
import { KeyframeTrack } from "../components/editor/timeline/KeyframeTrack";
import { createSession } from "../dsh/session";
import { openStorage } from "../dsh/storage";
import { useEngineStore } from "../stores/engine-store";
import { useProjectStore } from "../stores/project-store";
import { createEmptyProject } from "../stores/project/project-helpers";
import { setPiEditorLocale } from "./editor-copy-runtime";
import { keyframePropertyLabel } from "./timeline-copy";

vi.mock("../dsh/storage", () => ({ openStorage: vi.fn() }));
const store = useProjectStore.getState;
let editor: Awaited<ReturnType<typeof createSession>> | undefined;

beforeEach(() => {
  setPiEditorLocale("zh-CN");
  vi.spyOn(useEngineStore.getState(), "initialize").mockResolvedValue(undefined);
  store().createNewProject("Test");
});
afterEach(() => {
  cleanup();
  editor?.dispose();
  editor = undefined;
  vi.restoreAllMocks();
  setPiEditorLocale("zh-CN");
});

it.each([
  ["video", "视频轨 1"], ["audio", "音轨 1"], ["image", "图片轨 1"],
] as const)("names a newly inserted %s track consistently in the chat result, draft, history and manual editor", async (type, expected) => {
  const media: MediaItem = {
    id: "media", name: "User file", type, blob: new Blob(["x"]),
    metadata: { duration: 3, width: 320, height: 180, channels: 2, sampleRate: 48000, frameRate: 30, codec: "h264", fileSize: 1 },
    fileHandle: null, thumbnailUrl: null, waveformData: null,
  };
  await store().addTrack(type);
  expect(store().project.timeline.tracks[0].name).toBe(expected);
  const project = createEmptyProject("User draft");
  project.mediaLibrary.items.push(media);
  const commit = vi.fn(async (_project: unknown, revision: number) => revision + 1);
  vi.mocked(openStorage).mockResolvedValue({
    load: async () => ({ version: 2, revision: 3, project }), loadRecovery: vi.fn(),
    loadCaptionTasks: async () => [], commit, close: vi.fn(), backup: vi.fn(),
  } as unknown as Awaited<ReturnType<typeof openStorage>>);
  editor = await createSession({ workspaceId: "local", sessionId: "chat", locale: "zh-CN" });
  const result = await editor.execute({ action: "insert", mediaId: media.id, expectedRevision: 3 }, {
    signal: new AbortController().signal, deadline: Date.now() + 30000, isActive: async () => true,
  });
  expect(result).toMatchObject({ action: "insert", tracks: [{ name: expected, type }], revision: 4 });
  expect(commit.mock.calls[0][0]).toMatchObject({ timeline: { tracks: [{ name: expected, type }] } });
  expect(store().project.timeline.tracks[0].name).toBe(expected);
  expect(store().project.mediaLibrary.items[0].name).toBe("User file");
  render(<HistoryPanel />);
  expect(screen.getByText("对话剪辑 · 插入片段")).toBeTruthy();
});

it("retains custom names and replays localized duplicate names after a locale change", async () => {
  await store().addTrack("video", undefined, { name: "Main Copy" });
  const source = store().project.timeline.tracks[0];
  for (let i = 0; i < 2; i++) expect((await store().duplicateTrack(source.id)).success).toBe(true);
  const names = () => store().project.timeline.tracks.map(track => track.name);
  const before = ["Main Copy", "Main Copy 副本 2", "Main Copy 副本"];
  expect(names()).toEqual(before);
  expect((await store().undo()).success).toBe(true);
  expect(names()).toEqual(["Main Copy", "Main Copy 副本"]);
  setPiEditorLocale("en");
  expect((await store().redo()).success).toBe(true);
  expect(names()).toEqual(before);
  expect((await store().duplicateTrack(source.id)).success).toBe(true);
  expect(names()[1]).toBe("Main Copy Copy");
});

it("translates stored history entries at display time without rewriting old descriptions", () => {
  const history = store().actionHistory;
  const push = (type: string, params = {}) => history.push({ type, id: type, timestamp: Date.now(), params });
  push("media/import");
  push("track/add", { trackType: "video" });
  push("clip/add");
  push("text/create");
  push("timeline/restoreTracks", { label: "对话剪辑 · ripple_delete" });
  push("timeline/restoreTracks", { label: "Chat edit · trim" });
  push("track/lock", { locked: false });
  const before = structuredClone(history.getHistoryEntries());
  render(<HistoryPanel />);
  for (const text of ["导入素材", "添加视频轨", "添加片段", "创建文字片段", "对话剪辑 · 波纹删除", "对话剪辑 · 裁剪片段", "解锁轨道"]) {
    expect(screen.getByText(text)).toBeTruthy();
  }
  act(() => setPiEditorLocale("en"));
  for (const text of ["Import media", "Add video track", "Add clip", "text: create", "Chat edit · trim"]) {
    expect(screen.getByText(text)).toBeTruthy();
  }
  expect(history.getHistoryEntries()).toEqual(before);
});

it("uses localized titles in both rows of media and graphics context menus", () => {
  const track = createTrack("video", "Track A");
  const clip = createClip("source", track.id, 0, 5);
  const menu = renderHook(() => useClipContextMenuItems({ clip, track }));
  expect(menu.result.current[0]).toMatchObject({ title: "视频片段", items: [{ label: "视频片段" }] });
  const title = { id: "title", trackId: track.id, text: "Heading" } as TextClip;
  const textMenu = renderHook(() => useGraphicsClipContextMenuItems({ clip: title, clipType: "text" }));
  expect(textMenu.result.current[0]).toMatchObject({ title: "文字片段", items: [{ label: "文字片段" }] });
  expect(title.text).toBe("Heading");
});

it("shows translated property names while retaining the keyframe IDs and raw properties", () => {
  const clip = createClip("source", "main", 0, 5);
  const keyframes = ["effect.brightness", "rotation", "pan"].map((property, i) =>
    ({ property, time: i, value: 0, id: "key-" + i, easing: "linear" as const }));
  render(<KeyframeTrack clip={{ ...clip, keyframes }} pixelsPerSecond={50} selectedKeyframeIds={[]}
    onKeyframeSelect={vi.fn()} onKeyframeMove={vi.fn()} onKeyframeDelete={vi.fn()} />);
  for (const text of ["亮度", "旋转", "声像"]) expect(screen.getByText(text)).toBeTruthy();
  expect(keyframes[0]).toMatchObject({ property: "effect.brightness", id: "key-0" });
  expect(keyframePropertyLabel("effect.saturation")).toBe("饱和度");
});
