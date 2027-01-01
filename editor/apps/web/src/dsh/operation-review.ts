import { usesChinesePiEditorCopy as zh } from "../pi/editor-copy-runtime";

// Human-readable labels are separate from the stable names dispatched by the host.
const labels: Readonly<Record<string, string>> = {
  "audio.remove": "移除音频效果",
  "color.copy": "将调色设置复制到所选片段",
  "color.removeLUT": "移除调色查找表",
  "draft.legacy": "保存为旧版草稿格式",
  "draft.reload": "重新载入草稿",
  "draft.save": "保存草稿",
  "effect.batch": "批量应用特效",
  "effect.remove": "移除视频特效",
  "marker.remove": "删除标记",
  "media.remove": "删除素材及引用它的片段",
  "media.replace": "替换素材",
  "motion.clearPath": "清除运动路径",
  "motion.removePreset": "移除动效预设",
  "overlay.remove": "删除叠加片段",
  "overlay.removeKeyframe": "删除叠加片段的关键帧",
  "recipe.remove": "移除剪辑方案",
  "speed.keyframeRemove": "删除变速关键帧",
  "speed.unfreeze": "移除定格",
  "track.remove": "删除轨道",
  "transition.remove": "删除转场",
  "editing.cut": "剪切所选片段",
  "editing.delete": "删除所选片段",
  "editing.rippleDelete": "波纹删除所选片段",
};

export function reviewTitle(name: string, action?: unknown) {
  if (!zh()) return "OpenReel · " + name;
  const key = name === "shortcut" ? String(action) : name;
  return "OpenReel · 确认" + (Object.hasOwn(labels, key) ? labels[key] : "执行此操作") + "？";
}

export function reviewMode(mode: unknown) {
  if (!zh()) return mode;
  switch (mode) {
    case "append": return "追加特效";
    case "replace": return "替换已有特效";
    case "clear": return "清空特效";
    default: return mode;
  }
}
