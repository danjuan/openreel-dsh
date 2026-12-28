import { afterEach, describe, expect, it, vi } from "vitest";
import fontWeights from "@/bundled-fonts.json";
import { getCustomFonts, getFontOptions, registerCustomFont, removeCustomFont } from "./font-options";

describe("text and subtitle font menus", () => {
  afterEach(async () => {
    for (const name of getCustomFonts()) await removeCustomFont(name);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("offers the bundled families and system fonts without advertising missing fonts", () => {
    const groups = getFontOptions("Inter", []);
    expect(groups).toHaveLength(2);
    expect(groups[0].options.map((font) => font.value)).toEqual(Object.keys(fontWeights));
    expect(groups[1].options.map((font) => font.value)).toEqual([
      "Arial", "Helvetica", "Times New Roman", "Georgia", "Verdana",
    ]);
  });

  it("keeps the selected family from an old draft even when it is not bundled", () => {
    const saved = "Bebas Neue";
    const options = getFontOptions(saved, ["My font"]);
    expect(options[1].options).toContainEqual({ label: saved, value: saved });
    expect(options[2].options).toEqual([{ label: "My font", value: "My font" }]);
    const uploaded = getFontOptions(saved, [saved]);
    expect(uploaded[1].options.map((font) => font.value)).not.toContain(saved);
    expect(uploaded[2].options).toEqual([{ label: saved, value: saved }]);
  });

  it("keeps uploaded and bundled namesakes selectable when storage is unavailable", async () => {
    const add = vi.fn();
    vi.spyOn(indexedDB, "open").mockImplementation(() => {
      const request = {} as IDBOpenDBRequest;
      queueMicrotask(() => request.onerror?.call(request, new Event("error")));
      return request;
    });
    vi.stubGlobal("document", { fonts: { add } });
    vi.stubGlobal("FontFace", class { async load() { return this; } });
    const file = new File([], "Inter.woff2");
    file.arrayBuffer = async () => new ArrayBuffer(4);
    expect(await registerCustomFont(file)).toEqual({ success: true, fontFamily: "Inter 2" });
    expect(add).toHaveBeenCalledOnce();
    const groups = getFontOptions("Inter 2", getCustomFonts());
    expect(groups[0].options).toContainEqual({ label: "Inter", value: "Inter" });
    expect(groups[2].options).toEqual([{ label: "Inter 2", value: "Inter 2" }]);
  });
});
