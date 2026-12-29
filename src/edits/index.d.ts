import type { Clip, MediaItem, Project, TextClip } from "../../editor/packages/core/src/index";
export type Review = {
  action: string;
  clipId: string;
  name: string;
  trackName: string;
  startTime: number;
  duration: number;
  removedCaptions?: number;
  shiftedCaptions?: number;
  shifted: { id: string; name: string; from: number; to: number }[];
};
export function planEdit(project: Project, revision: number, command: unknown, options?: {
  id?: () => string;
  now?: () => number;
  placementId?: (inputId: string, media: MediaItem) => string;
  splitRetimed?: (clip: Clip, time: number, rightId: string) => [Clip, Clip] | undefined;
}): {
  project?: Project;
  review?: Review;
  inputId?: string;
  captionEdit?: { removed: ReadonlySet<string>; added: TextClip[] };
  caption?: { clipId: string; language: "auto" | "zh" | "en" };
  result: { revision: number; action?: string; clipId?: string; reused?: boolean };
};
