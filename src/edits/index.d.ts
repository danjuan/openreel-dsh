import type { Project } from "../../editor/packages/core/src/index";
export type Review = {
  action: string;
  clipId: string;
  name: string;
  trackName: string;
  startTime: number;
  duration: number;
  shifted: { id: string; name: string; from: number; to: number }[];
};
export function planEdit(project: Project, revision: number, command: unknown): {
  project?: Project;
  review?: Review;
  result: { revision: number; action?: string };
};
