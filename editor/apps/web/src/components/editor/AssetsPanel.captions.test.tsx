import "../../test/install-local-storage-mock";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { piEditorLocale, setPiEditorLocale } from "../../pi/editor-copy-runtime";
import { useProjectStore } from "../../stores/project-store";
import { useTimelineStore } from "../../stores/timeline-store";
import { useUIStore } from "../../stores/ui-store";
import { AssetsPanel } from "./AssetsPanel";

const store = useProjectStore.getState;
const initialLocale = piEditorLocale();
const contents = "WEBVTT\n\n00:00:02.000 --> 00:00:04.000\nOne two three four five six seven eight nine\n";

beforeEach(() => {
  setPiEditorLocale("en");
  store().createNewProject();
  useUIStore.getState().clearSelection();
  useTimelineStore.setState({ playheadPosition: 25 });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setPiEditorLocale(initialLocale);
  useTimelineStore.setState({ playheadPosition: 0 });
  store().createNewProject();
});

it("imports on project time without selection, splitting or grouping and offers undoable styles", async () => {
  render(<AssetsPanel />);
  const picker = screen.getByLabelText("Project caption file");
  const click = vi.spyOn(picker, "click");
  fireEvent.click(screen.getByRole("button", { name: /Import captions/ }));
  expect(click).toHaveBeenCalledOnce();
  fireEvent.change(picker, { target: { files: [{ text: async () => contents }] } });
  await waitFor(() => expect(store().getAllTextClips()).toHaveLength(1));
  const captions = store().getAllTextClips();
  expect(captions[0]).toMatchObject({
    startTime: 2, duration: 2, metadata: { captionSource: "vtt" },
  });
  expect(captions[0].metadata?.captionSourceClipId).toBeUndefined();
  const style = screen.getByRole("combobox", { name: "Style all captions" });
  fireEvent.change(style, { target: { value: "bold" } });
  await waitFor(() => expect(store().getAllTextClips()[0].style.fontFamily).toBe("Impact"));
  await act(async () => { await store().undo(); });
  expect(store().getAllTextClips()).toEqual(captions);
});

it("ignores a cancelled picker or delayed file read after loading another project", async () => {
  render(<AssetsPanel />);
  const picker = screen.getByLabelText("Project caption file");
  fireEvent.change(picker, { target: { files: [] } });
  expect(store().canUndo()).toBe(false);
  await act(async () => {
    fireEvent.change(picker, { target: { files: [{ text: async () => contents }] } });
    store().createNewProject();
  });
  expect(store().getAllTextClips()).toEqual([]);
  expect(store().canUndo()).toBe(false);
});
