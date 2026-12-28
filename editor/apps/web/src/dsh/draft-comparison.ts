import type { Project } from "@openreel/core";
import { usesChinesePiEditorCopy as zh } from "../pi/editor-copy-runtime";

function describe(project: Project) {
  const clips = project.timeline.tracks.flatMap(track => track.clips);
  const titles = project.textClips ?? [];
  const shapes = project.shapeClips ?? [];
  const duration = [...clips, ...titles, ...shapes]
    .reduce((max, clip) => Math.max(max, clip.startTime + clip.duration), 0).toFixed(2);
  const media = project.mediaLibrary.items.length;
  return zh()
    ? `${project.name} · ${duration} 秒 · ${clips.length} 段 · ${titles.length} 条文字 · ${media} 份素材`
    : `${project.name} · ${duration}s · ${clips.length} clips · ${titles.length} titles · ${media} media`;
}

export function compareDrafts(saved: Project, revision: number, local: Project) {
  const before = new Map(saved.timeline.tracks.flatMap(t => t.clips.map(c => [c.id, c] as const)));
  let added = 0;
  let edited = 0;
  for (const track of local.timeline.tracks) {
    for (const clip of track.clips) {
      const old = before.get(clip.id);
      if (!old) added++;
      else if (JSON.stringify(old) !== JSON.stringify(clip)) edited++;
      before.delete(clip.id);
    }
  }
  return [
    (zh() ? `已保存 v${revision}  ` : `Saved v${revision}  `) + describe(saved),
    (zh() ? "本地修改  " : "Local changes  ") + describe(local),
    zh() ? `时间线片段新增 ${added}，变更 ${edited}，移除 ${before.size}`
      : `Timeline clips added ${added}, changed ${edited}, removed ${before.size}`,
  ].join("\n");
}
