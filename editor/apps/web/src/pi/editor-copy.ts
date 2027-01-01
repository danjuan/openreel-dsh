import { useSyncExternalStore } from "react";
import { piEditorLabel, piEditorLocale, subscribePiEditorLocale, usesChinesePiEditorCopy } from "./editor-copy-runtime";

export { piEditorLabel, usesChinesePiEditorCopy };
export type PiEditorTranslator = (text: string) => string;

/** Subscribe without remounting the editor, including active draft operations. */
export function usePiEditorLocale() {
  return useSyncExternalStore(subscribePiEditorLocale, piEditorLocale, piEditorLocale);
}

const identity: PiEditorTranslator = text => text;

export function usePiEditorCopy(): PiEditorTranslator {
  const locale = usePiEditorLocale();
  return locale === "zh-CN" ? piEditorLabel : identity;
}

export function piEditorError(text: string, fallback: string): string {
  const translated = piEditorLabel(text);
  if (!usesChinesePiEditorCopy()) return translated || fallback;
  if (translated !== text) return translated;
  // Parser diagnostics may include the original subtitle line. Only display
  // the line number and the known reason, never echo arbitrary parser input.
  const line = /^Line (\d+): (.+)/.exec(text);
  if (line) {
    const reason = line[2].split(': "')[0];
    const message = piEditorLabel(reason);
    return `第 ${line[1]} 行：${message === reason ? "请检查字幕格式和时间码。" : message}`;
  }
  return /\p{Script=Han}/u.test(translated) ? translated : fallback;
}

const typeLabels: Readonly<Record<string, string>> = {
  audio: "Audio", clip: "Clip", image: "Image", shape: "Shape",
  sticker: "Sticker", svg: "SVG", text: "Text", video: "Video",
};

export function piEditorClipType(type: string, capitalize = false): string {
  if (usesChinesePiEditorCopy() && Object.hasOwn(typeLabels, type)) return piEditorLabel(typeLabels[type]);
  return capitalize ? type.charAt(0).toUpperCase() + type.slice(1) : type;
}
