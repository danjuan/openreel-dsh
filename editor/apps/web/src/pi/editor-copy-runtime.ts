import catalog from "../../vite-plugins/pi-editor-zh-CN.json";
import presetCatalog from "../../vite-plugins/pi-editor-presets-zh-CN.json";

type Locale = "zh-CN" | "en";
const translations: Readonly<Record<string, string>> = { ...catalog, ...presetCatalog };
let locale: Locale = "zh-CN";
const listeners = new Set<() => void>();

export const piEditorLocale = () => locale;
export const usesChinesePiEditorCopy = () => locale === "zh-CN";

export function subscribePiEditorLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setPiEditorLocale(value: unknown): void {
  if (typeof value !== "string" || !value.trim()) return;
  const next = /^zh(?:[-_]|$)/i.test(value) ? "zh-CN" : "en";
  if (next === locale) return;
  locale = next;
  listeners.forEach(listener => listener());
}

export function piEditorLabel(text: string): string {
  return usesChinesePiEditorCopy() && Object.hasOwn(translations, text) ? translations[text] : text;
}
