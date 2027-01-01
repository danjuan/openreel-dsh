import type { EditingTemplate } from "@openreel/core";
import { usesChinesePiEditorCopy } from "./editor-copy-runtime";
import catalog from "./asset-copy-zh-CN.json";

const translations: Readonly<Record<string, string>> = catalog;

/** Only for bundled asset labels and initial sample text, never names or text from a draft. */
export function assetLabel(value: string): string {
  return usesChinesePiEditorCopy() && Object.hasOwn(translations, value) ? translations[value] : value;
}

/** Apply the locale before resolving control overrides, so user-provided text stays verbatim. */
export function localizeBuiltInRecipe(template: EditingTemplate): EditingTemplate {
  if (!usesChinesePiEditorCopy()) return template;
  return {
    ...template,
    name: assetLabel(template.name),
    description: assetLabel(template.description),
    // Keep searches for the original names and descriptions working as well.
    tags: [...template.tags, template.name, template.description],
    controls: template.controls?.map(control => ({
      ...control,
      label: assetLabel(control.label),
      defaultValue: control.type === "text" && typeof control.defaultValue === "string"
        ? assetLabel(control.defaultValue) : control.defaultValue,
      options: control.options?.map(option => ({ ...option, label: assetLabel(option.label) })),
    })),
    recipe: {
      ...template.recipe,
      overlays: template.recipe.overlays.map(overlay => overlay.type === "text"
        ? { ...overlay, content: { ...overlay.content, text: assetLabel(overlay.content.text) } }
        : overlay),
    },
  };
}
