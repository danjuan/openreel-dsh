import type { HistoryEntry, TimelineAction, Track } from "@openreel/core";
import { piEditorLabel, usesChinesePiEditorCopy as zh } from "./editor-copy-runtime";

const trackNames = {
  video: "视频轨", audio: "音轨", image: "图片轨", text: "文字轨", graphics: "图形轨",
};

// Generate names only when creating tracks. Existing names are editable data.
export function defaultMediaTrackName(type: Track["type"], count: number) {
  return `${zh() ? trackNames[type] : type} ${count}`;
}

export function nextStandardTrackName(tracks: readonly Track[]) {
  return `${piEditorLabel("Track")} ${tracks.filter(track => track.mode === "standard").length + 1}`;
}

export function clipMenuTitle(type: string) {
  if (!type) return piEditorLabel("Clip");
  return zh() ? piEditorLabel(type) + "片段" : type + " Clip";
}

const properties: Record<string, string> = {
  "position.x": "X 轴位置", "position.y": "Y 轴位置", position: "位置",
  "scale.x": "X 轴缩放", "scale.y": "Y 轴缩放", scale: "缩放",
  "anchor.x": "X 轴锚点", "anchor.y": "Y 轴锚点", anchor: "锚点",
  rotation: "旋转", opacity: "不透明度", borderRadius: "圆角半径", volume: "音量", pan: "声像",
  "effect.brightness": "亮度", "effect.contrast": "对比度",
  "effect.saturation": "饱和度", "effect.blur": "模糊",
};

export function keyframePropertyLabel(property: string, english = property) {
  if (!zh()) return english;
  return Object.hasOwn(properties, property) ? properties[property] : "关键帧";
}

const chatActions: Record<string, string> = {
  insert: "插入片段", move: "移动片段", trim: "裁剪片段", split: "拆分片段",
  delete: "删除片段", ripple_delete: "波纹删除",
};

export function chatEditLabel(action?: string) {
  if (!zh()) return action ? "Chat edit · " + action : "Chat edit";
  return action && Object.hasOwn(chatActions, action) ? "对话剪辑 · " + chatActions[action] : "对话剪辑";
}

// Track edits store a stage label shared by manual, chat and older drafts.
const trackEdits: Record<string, string> = {
  "Timeline edit": "编辑时间线", "Trim clip": "裁剪片段", "Move clips": "移动片段",
  "Move linked audio and video": "移动关联音画", "Remove template": "移除剪辑方案",
  "Set audio ducking": "设置自动压低音量", "Clear audio ducking": "清除自动压低音量",
  "Smooth slow motion": "平滑慢动作", "Ripple trim": "裁短并接上", "Group tracks": "轨道分组",
};

// History contains stable action IDs even when an old client persisted an English description.
const actions: Record<string, string> = {
  "project/create": "创建草稿",
  "project/updateSettings": "更新项目设置",
  "project/setCanvasBackground": "更改画布背景",
  "project/rename": "重命名草稿",
  "project/registerGeneratedShader": "添加生成的着色器",
  "project/removeGeneratedShader": "移除生成的着色器",
  "media/import": "导入素材",
  "media/restore": "导入素材",
  "media/delete": "删除素材",
  "media/replace": "替换素材",
  "media/rename": "重命名素材",
  "track/add": "添加轨道",
  "track/duplicate": "复制轨道",
  "track/remove": "删除轨道",
  "track/rename": "重命名轨道",
  "track/reorder": "调整轨道顺序",
  "track/lock": "锁定轨道",
  "track/hide": "隐藏轨道",
  "track/mute": "轨道静音",
  "track/solo": "轨道独奏",
  "track/consolidate": "移除轨道间隙",
  "track/restorePositions": "恢复片段位置",
  "clip/add": "添加片段",
  "clip/remove": "删除片段",
  "clip/move": "移动片段",
  "clip/trim": "裁剪片段",
  "clip/split": "拆分片段",
  "clip/duplicate": "复制片段",
  "clip/rippleDelete": "波纹删除",
  "clip/setBlendMode": "更改混合模式",
  "clip/setBlendOpacity": "调整混合不透明度",
  "clip/setEmphasisAnimation": "设置强调动画",
  "clip/setColorGrading": "调色",
  "clip/restore": "恢复片段",
  "clip/merge": "合并片段",
  "clip/rippleRestore": "恢复波纹删除",
  "clip/slip": "滑移片段内容",
  "clip/slide": "滑动片段",
  "clip/roll": "滚动剪辑",
  "clip/trimToPlayhead": "裁剪至播放头",
  "clip/closeGapBefore": "移除片段前的间隙",
  "clip/setSpeed": "更改播放速度",
  "clip/setReverse": "设置倒放",
  "clip/setPitchCorrection": "设置音高校正",
  "clip/setStabilization": "设置防抖",
  "clip/setChromaKey": "设置色度抠像",
  "speed/setKeyframes": "调整变速关键帧",
  "speed/setFreezeFrames": "调整定格帧",
  "speed/setRampData": "调整速度曲线",
  "effect/add": "添加效果",
  "effect/remove": "移除效果",
  "effect/update": "调整效果",
  "effect/toggle": "切换效果开关",
  "effect/reorder": "调整效果顺序",
  "effect/setOrder": "调整效果顺序",
  "effect/setStack": "替换效果组合",
  "transform/update": "变换片段",
  "keyframe/add": "添加关键帧",
  "keyframe/remove": "移除关键帧",
  "keyframe/update": "调整关键帧",
  "keyframe/move": "移动关键帧",
  "keyframe/setAll": "更新关键帧",
  "transition/add": "添加转场",
  "transition/set": "设置转场",
  "transition/remove": "移除转场",
  "transition/update": "调整转场",
  "audio/setVolume": "调整音量",
  "audio/setFade": "调整音频淡入淡出",
  "audio/addAutomation": "添加音量自动化",
  "audio/addEffect": "添加音频效果",
  "audio/removeEffect": "移除音频效果",
  "audio/updateEffect": "调整音频效果",
  "audio/toggleEffect": "切换音频效果开关",
  "subtitle/import": "导入字幕",
  "subtitle/add": "添加字幕",
  "subtitle/update": "编辑字幕",
  "subtitle/remove": "删除字幕",
  "subtitle/setStyle": "设置字幕样式",
  "subtitle/replace": "替换字幕",
  "subtitle/setAll": "更新字幕",
  "marker/add": "添加标记",
  "marker/remove": "删除标记",
  "marker/update": "编辑标记",
  "text/create": "创建文字片段",
  "text/update": "编辑文字片段",
  "text/remove": "删除文字片段",
  "shape/create": "添加形状",
  "shape/update": "编辑形状",
  "shape/remove": "删除形状",
  "svg/create": "导入 SVG",
  "svg/update": "编辑 SVG",
  "svg/remove": "删除 SVG",
  "sticker/create": "添加贴纸",
  "sticker/update": "编辑贴纸",
  "sticker/remove": "删除贴纸",
  "motion/createComposition": "创建动效合成",
  "motion/upsertComposition": "编辑动效合成",
  "motion/removeComposition": "删除动效合成",
  "motion/insertInstance": "插入动效",
  "motion/removeInstance": "移除动效",
  "adjustment/setAll": "调整图层",
  "mask/setAll": "编辑蒙版",
  "nested/setAll": "编辑嵌套序列",
} satisfies Record<TimelineAction["type"], string> & Record<string, string>;

export function historyTitle({ action, description }: Pick<HistoryEntry, "action" | "description">): string {
  if (!zh()) return description;
  const { type, params } = action;
  if (type === "timeline/restoreTracks") {
    const label = String(params.label ?? description);
    const chat = /^(?:Chat edit|对话剪辑) · ([a-z_]+)$/.exec(label);
    if (chat) return chatEditLabel(chat[1]);
    if (Object.hasOwn(trackEdits, label)) return trackEdits[label];
    const translated = piEditorLabel(label);
    return /\p{Script=Han}/u.test(translated) ? translated : "编辑时间线";
  }
  if (type === "track/add" && params.mode !== "standard") {
    const kind = params.trackType as Track["type"];
    if (Object.hasOwn(trackNames, kind)) return "添加" + trackNames[kind];
  }
  if (type === "track/lock" && params.locked === false) return "解锁轨道";
  if (type === "track/hide" && params.hidden === false) return "显示轨道";
  if (type === "track/mute" && params.muted === false) return "取消轨道静音";
  if (type === "track/solo" && params.solo === false) return "取消轨道独奏";
  return Object.hasOwn(actions, type) ? actions[type] : "编辑时间线";
}
