import { describe, expect, it } from "vitest";
import ts from "typescript";
import { findPiEditorCopy, localizePiEditor } from "./pi-editor-copy";

const fixturePath = "/checkout/apps/web/src/components/editor/Fixture.tsx";

describe("Pi editor copy compiler", () => {
  it("localizes visible copy and module-level labels at read time while preserving keys", () => {
    const input = [
      "const id = 'Export';",
      "const command = { type: 'Audio', value: 'Media', label: 'Media' };",
      'const View = (fileName: string) => <button title="Export" data-tip-bottom="Export"',
      '  data-testid="Export" aria-label={`Select clip ${fileName}`}>Export</button>;',
      'function draw() { ctx.fillText("Import media to get started", 0, 0); }',
    ].join("\n");

    const localized = localizePiEditor(fixturePath, input)!;
    expect(localized).toContain("const id = 'Export'");
    expect(localized).toContain('type: \'Audio\', value: \'Media\', get label() { return __piEditorLabel("Media"); }');
    expect(localized).toContain('title={__piEditorLabel("Export")} data-tip-bottom={__piEditorLabel("Export")}');
    expect(localized).toContain('data-testid="Export"');
    expect(localized).toContain('aria-label={(__piEditorChinese() ? `选择片段 ${fileName}` : `Select clip ${fileName}`)}');
    expect(localized).toContain('>{__piEditorLabel("Export")}</button>');
    expect(localized).toContain('ctx.fillText(__piEditorLabel("Import media to get started"), 0, 0)');
    expect(localized).toContain('const View = (fileName: string) => { __usePiEditorCopy(); return <button');
    const result = ts.transpileModule(localized, {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ESNext },
      fileName: fixturePath,
      reportDiagnostics: true,
    });
    expect(result.diagnostics).toEqual([]);
  });

  it("translates template expressions only for Chinese and subscribes a memoized component", () => {
    const input = [
      'export const Toast = React.memo(function Toast({ count }) {',
      '  toast.success(`${count} recording${count > 1 ? "s" : ""} imported!`);',
      '  return <div>Ready</div>;',
      '});',
    ].join("\n");
    const transformed = localizePiEditor(fixturePath, input)!;
    expect(transformed).toContain('toast.success((__piEditorChinese() ? `已导入 ${count} 段录制！` : `${count} recording${count > 1 ? "s" : ""} imported!`));');
    expect(transformed.match(/__usePiEditorCopy\(\);/g)).toHaveLength(1);
    expect(transformed).toContain('function Toast({ count }) {\n__usePiEditorCopy();');
  });

  it("retains SVG state transitions and inspector tab identifiers", () => {
    const importer = [
      'setStatus("loading");',
      'setStatus("error");',
      'setStatus("success");',
      'const status = "idle";',
      'const render = () => <span>{status === "idle" ? "Import" : "Cancel"}</span>;',
    ].join("\n");
    expect(localizePiEditor(fixturePath, importer)?.split("\n").slice(1).join("\n")).toBe(
      importer.replace('"Import"', '__piEditorLabel("Import")').replace('"Cancel"', '__piEditorLabel("Cancel")'),
    );

    const clipTabs = 'const tabs = { text: ["transform", "style", "effects", "animate"] };';
    const configId = "/checkout/apps/web/src/components/editor/inspector/clip-tabs.config.ts";
    expect(localizePiEditor(configId, clipTabs)).toBeNull();
  });

  it("leaves unrelated files and code identifiers outside translation lookup", () => {
    expect(localizePiEditor("/checkout/packages/core/src/types/exports.ts", 'const value = {label: "Export"}')).toBeNull();
    expect(findPiEditorCopy(fixturePath, 'const tool = { id: "Export", "title": "Export" };')
      .map(({ text }) => text)).toEqual(["Export"]);
  });
});
