import type { Clip, Project } from "../../editor/packages/core/src/index";
export type Review = {
  action: string;
  clipId: string;
  name: string;
  trackName: string;
  startTime: number;
  duration: number;
  shifted: { id: string; name: string; from: number; to: number }[];
};
export function planEdit(project: Project, revision: number, command: unknown, options?: {
  id?: () => string;
  now?: () => number;
  splitRetimed?: (clip: Clip, time: number, rightId: string) => [Clip, Clip] | undefined;
}): {
  project?: Project;
  review?: Review;
  caption?: { clipId: string; language: "auto" | "zh" | "en" };
  result: { revision: number; action?: string };
};
