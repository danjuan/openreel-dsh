import type { VideoEffectType } from "../bridges/effects-bridge";
import { piEditorError, piEditorLabel, usesChinesePiEditorCopy } from "./editor-copy";

// Only for built-in display values. IDs, user labels and saved parameters stay unchanged.
const labels: Readonly<Record<string, string>> = {
  "Soft Dissolve": "柔和溶解", "Explosion Burst": "爆炸迸发", "Implode Gather": "向心聚拢",
  "Celebration Confetti": "庆祝彩纸", "Ambient Dust": "漂浮尘埃", "Magic Sparkles": "魔法星光",
  "Disintegration": "粒子分解", "Pixel Break": "像素破碎", "Glass Shatter": "玻璃碎裂",
  "Shape Morph": "形状变换", "Fire Trail": "火焰拖尾", "Snowfall": "飘雪",
  dissolve: "溶解", explode: "爆炸", implode: "聚拢", confetti: "彩纸", dust: "尘埃",
  sparkle: "闪烁", disintegrate: "分解", pixelate: "像素化", shatter: "碎裂", morph: "变形",
  Flash: "瞬间加速", "Smooth Slow-Mo": "平滑慢动作", "Jump Cut": "跳切",
  Montage: "蒙太奇", "Hero Moment": "高光时刻", "Bullet Time": "子弹时间",
  Correlation: "相关性匹配", "Optical Flow": "光流法", "Feature Match": "特征匹配",
  Disable: "禁用", Attention: "吸引注意", Distortion: "扭曲", "Zoom & Pan": "缩放与平移", Emphasis: "强调",
  entrance: "入场", exit: "退场", emphasis: "强调", transition: "转场",
  linear: "线性", bezier: "贝塞尔曲线", "catmull-rom": "平滑曲线",
  none: "无", tint: "着色", replace: "替换", Inversion: "反相", Component: "分量",
  rectangle: "矩形", circle: "圆形", ellipse: "椭圆", triangle: "三角形", star: "星形",
  arrow: "箭头", polygon: "多边形", line: "直线", path: "路径",
  "No animation": "无动画", "Characters appear one by one": "字符逐个出现",
  "Smooth opacity transition": "透明度平滑变化", "Slides in from below": "从下方滑入",
  "Slides in from above": "从上方滑入", "Slides in from the right": "从右侧滑入",
  "Slides in from the left": "从左侧滑入", "Grows from small to full size": "由小放大至原始大小",
  "Fades in while unblurring": "从模糊状态逐渐变清晰并淡入", "Bounces into place": "弹跳至目标位置",
  "Rotate In": "旋转入场", "Spins while appearing": "旋转着出现", Pop: "弹出",
  "Pops in with overshoot": "弹出后轻微回弹", "Flips into view": "翻转入场",
  "Characters split from center": "字符从中心向两侧分开", "Words appear one at a time": "词语依次出现",
  Rise: "上浮", "Soft blurred rise with a subtle scale settle": "文字由模糊变清晰，轻轻上浮并缩放至原始大小",
  Drop: "落下", "Characters drop in and land with a soft bounce": "字符落下后轻微回弹",
  "Springy scale entrance with a controlled overshoot": "文字放大后回弹至原始大小",
  "Alternating hinged letters swing into place": "字符交替摆动至目标位置",
  "Zoom Blur": "缩放模糊", "Sharpens from a cinematic forward zoom": "文字向前推进并逐渐变清晰",
  Cascade: "依次滑入", "Staggered diagonal character entrance": "字符沿对角线依次滑入",
  "Continuous wave motion": "持续波浪起伏", "Continuous shaking": "持续抖动",
  Glitch: "故障", "Digital glitch effect": "数字故障效果", Rainbow: "彩虹",
  "Cycling rainbow colors": "循环变换彩虹色",
  // Material names, groups and parameters supplied by the rendering engine.
  fill: "填充", text: "文字", effect: "特效", Paper: "纸张",
  Dither: "抖色", Levels: "色阶", "Gradient Map": "渐变映射", Mix: "混合",
  Halftone: "半色调", "Dot Size": "网点大小", Jitter: "抖动", Highlight: "高光",
  Density: "密度", "Glow Color": "发光颜色", "Liquid Metal": "液态金属",
  Watercolor: "水彩", Bleed: "晕染", "Gradient Noise": "渐变噪声", Warp: "扭曲变形",
  "Mesh Gradient": "网格渐变", "Static Mesh Gradient": "静态网格渐变",
  "Static Radial Gradient": "静态径向渐变", "Smoke Ring": "烟圈", "Neuro Noise": "神经纹理噪声",
  Metaballs: "融合球", "God Rays": "体积光束", Spiral: "螺旋", Swirl: "漩涡",
  Voronoi: "泰森多边形", "Simplex Noise": "单纯形噪声", "Perlin Noise": "柏林噪声",
  "Grain Gradient": "颗粒渐变", "Pulsing Border": "脉冲边框", "Dot Orbit": "环绕光点",
  "Dot Grid": "点阵网格", "Color Panels": "彩色面板", Dithering: "抖色处理", Water: "水波",
  "Paper Texture": "纸张纹理", "Fluted Glass": "长虹玻璃", "Image Dithering": "图像抖色",
  "Halftone Dots": "半色调网点", "Halftone CMYK": "四色半色调", Heatmap: "热力图",
  "Gem Smoke": "宝石烟雾", "Glyph Dissolve": "文字溶解", "Edge Width": "边缘宽度",
  "Glyph Glow Wave": "文字光波", "Chromatic Cascade": "色彩层叠",
  "Scanline Materialize": "扫描线显现", Lines: "线条数", Grain: "颗粒",
  Positions: "位置", "Wave X": "水平波动", "Wave Y": "垂直波动", Falloff: "衰减",
  Mixing: "混合程度", Thickness: "厚度", "Noise Scale": "噪声缩放", Front: "前景",
  Mid: "中间色", Count: "数量", "Size Range": "大小范围", Spotty: "斑点",
  "Stroke Width": "描边宽度", Bands: "条带数", Twist: "扭转", Proportion: "比例",
  Gap: "间隙", "Gap Width": "间隙宽度", Steps: "步数", Octaves: "倍频数",
  Noise: "噪声", Spreading: "扩散", "Gap X": "水平间隙", "Gap Y": "垂直间隙",
  Spacing: "间距", "Angle 1": "角度 1", "Pixel Size": "像素大小", Type: "类型",
  Caustic: "焦散", "Texture Color": "纹理颜色", "Paper Color": "纸张颜色",
  Crumples: "褶皱", Folds: "折痕", Fiber: "纤维", Shift: "偏移", "Color Steps": "颜色级数",
  Yellow: "黄色", Key: "黑版", "Min Dot": "最小网点", Contour: "轮廓", "Inner Glow": "内发光",
  "Outer Glow": "外发光", Repetition: "重复次数", "Shift Red": "红色偏移",
};

export function inspectorLabel(text: string): string {
  if (!usesChinesePiEditorCopy()) return text;
  if (Object.hasOwn(labels, text)) return labels[text];
  if (/^Color \d+$/.test(text)) return text.replace("Color", "颜色");
  return piEditorLabel(text);
}

const messages: Readonly<Record<string, string>> = {
  "No overlapping trigger clips were found for this clip.": "未找到与此片段时间重叠的触发片段。",
  "No decodable trigger audio was found on the selected source track.": "所选源轨道中没有可解码的触发音频。",
  "No speech crossed the trigger threshold. Lower the threshold or choose a louder source track.": "语音未达到触发阈值。请降低阈值或选择音量更高的源轨道。",
  "Failed to persist ducking on this clip.": "未能保存此片段的自动压低音量设置。",
  "LUT size not specified in file": "文件未指定颜色查找表的尺寸。",
  "Could not determine LUT size from data": "无法从数据确定颜色查找表的尺寸。",
  "No valid LUT data found in file": "文件中没有有效的颜色查找表数据。",
  "Unsupported file format. Please use .cube or .3dl files.": "不支持该格式，请选择 .cube 或 .3dl 文件。",
  "Please upload a .ttf, .otf, .woff, or .woff2 font file.": "请选择 .ttf、.otf、.woff 或 .woff2 格式的字体文件。",
  "Custom font upload is not supported in this environment.": "当前环境不支持上传自定义字体。",
  "Could not load this font file.": "无法加载此字体文件。",
  "No audio data available for this clip": "此片段没有可用的音频数据。",
  "Failed to decode audio for analysis": "音频解码失败，无法分析。",
  "Clip audio range is empty": "片段中没有可分析的音频。",
  "Failed to update noise reduction": "无法更新降噪设置。",
  "AudioBridgeEffects not initialized": "音频效果功能尚未就绪。",
};

// Use the panel's recovery message for unknown native errors. Never display raw exception details in Chinese.
export function inspectorMessage(text: string, fallback: string): string {
  if (!usesChinesePiEditorCopy()) return text;
  if (Object.hasOwn(messages, text)) return messages[text];
  const limit = /^(Insufficient handle frames|Transition duration exceeds clip length)\. Maximum (?:transition )?duration is ([\d.]+)s$/.exec(text);
  if (limit) {
    const reason = limit[1].startsWith("Insufficient") ? "可用的衔接帧不足" : "转场时长超过片段长度";
    return `${reason}，转场最长可设为 ${limit[2]} 秒。`;
  }
  if (text.startsWith("Invalid LUT size:")) return "颜色查找表的尺寸无效，请使用 2 至 256 之间的整数。";
  const size = /^Invalid LUT data: expected (\d+) values, got (\d+)$/.exec(text);
  if (size) return `颜色查找表应包含 ${size[1]} 个数值，实际有 ${size[2]} 个。`;
  return piEditorError(text, fallback);
}

export function noiseProgressMessage(text: string): string {
  if (!usesChinesePiEditorCopy()) return text;
  const sample = /^Sampling clip audio \((\d+\/\d+)\)$/.exec(text);
  if (sample) return `正在采样片段音频（${sample[1]}）`;
  const count = /^(Analyzing|Analyzed) (\d+) clip samples$/.exec(text);
  if (count) return `${count[1] === "Analyzing" ? "正在分析" : "已分析"} ${count[2]} 段音频样本`;
  return inspectorMessage(text, "正在分析片段音频…");
}

export function appliedNoiseMessage(label: string, learned: boolean): string {
  if (!usesChinesePiEditorCopy()) return `${label}${learned ? " learned and" : ""} applied to this clip.`;
  return learned ? `已学习噪声特征，并将「${label}」应用到此片段。` : `已将「${label}」应用到此片段。`;
}

const effectLabels: Record<string, string> = {
  brightness: "Brightness",
  contrast: "Contrast",
  saturation: "Saturation",
  grayscale: "Grayscale",
  sepia: "Sepia",
  invert: "Invert",
  hue: "Hue",
  blur: "Blur",
  sharpen: "Sharpen",
  vignette: "Vignette",
  grain: "Grain",
  temperature: "Temperature",
  tint: "Tint",
  tonal: "Tonal",
  chromaKey: "Chroma Key",
  shadow: "Drop Shadow",
  glow: "Glow",
  "motion-blur": "Motion Blur",
  "radial-blur": "Radial Blur",
  "chromatic-aberration": "Chromatic Aberration",
  shader: "Shader",
} satisfies Record<VideoEffectType, string>;

export function videoEffectLabel(type: string, english?: string): string {
  const known = Object.hasOwn(effectLabels, type);
  if (!usesChinesePiEditorCopy()) return english ?? (known ? effectLabels[type] : type);
  return known ? inspectorLabel(effectLabels[type]) : "视频效果";
}
