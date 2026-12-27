import { describe, expect, it } from "vitest";
import { updatePiDraftJobs } from "./pi-draft-jobs";

const progress = {
  sessionId: "a", jobId: "export-1", kind: "export", phase: "rendering", progress: 0.4,
};

describe("OpenReel job progress", () => {
  it("shows only jobs that belong to the selected session", () => {
    const jobs = updatePiDraftJobs([], "a", progress);
    expect(jobs).toEqual([{ id: "export-1", kind: "export", phase: "rendering", progress: 0.4 }]);
    expect(updatePiDraftJobs(jobs, "a", { ...progress, sessionId: "b", done: true })).toBe(jobs);
    expect(updatePiDraftJobs([], "b", progress)).toEqual([]);
    expect(updatePiDraftJobs([], undefined, progress)).toEqual([]);
  });

  it("updates the same job, then removes it after the host finishes", () => {
    const caption = { sessionId: "a", jobId: "caption-1", kind: "caption", phase: "recognizing" };
    let jobs = updatePiDraftJobs([], "a", progress);
    jobs = updatePiDraftJobs(jobs, "a", caption);
    jobs = updatePiDraftJobs(jobs, "a", { ...progress, phase: "encoding", progress: 0.9 });
    expect(jobs).toEqual([
      { id: "export-1", kind: "export", phase: "encoding", progress: 0.9 },
      { id: "caption-1", kind: "caption", phase: "recognizing" },
    ]);
    expect(updatePiDraftJobs(jobs, "a", { ...progress, phase: "complete", done: true })).toEqual([
      { id: "caption-1", kind: "caption", phase: "recognizing" },
    ]);
  });

  it("ignores invalid payloads and leaves unknown completion percentages indeterminate", () => {
    expect(updatePiDraftJobs([], "a", { ...progress, kind: "other" })).toEqual([]);
    expect(updatePiDraftJobs([], "a", { ...progress, progress: 10 })).toEqual([
      { id: "export-1", kind: "export", phase: "rendering" },
    ]);
  });
});
