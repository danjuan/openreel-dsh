import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";
import fontWeights from "../src/bundled-fonts.json";
import { isCuratedFamily, pruneFontsCss } from "./prune-fonts";

const SAMPLE = `@font-face {
  font-family: 'Inter';
  font-style: normal;
  src: url(./inter-1.woff2) format('woff2');
}
@font-face {
  font-family: 'Bebas Neue';
  font-style: normal;
  src: url(./bebas-1.woff2) format('woff2');
}
@font-face {
  font-family: 'Roboto';
  font-style: normal;
  src: url(./roboto-1.woff2) format('woff2');
}
@font-face {
  font-family: 'Geist';
  font-style: normal;
  src: url(./geist-1.woff2) format('woff2');
}`;

describe("prune-fonts", () => {
  it("ships exactly the local font files declared by the shared catalog", () => {
    const dir = resolve(__dirname, "../public/fonts");
    const css = readFileSync(resolve(dir, "google-fonts.css"), "utf8");
    const families = new Set([...css.matchAll(/font-family:\s*'([^']+)'/g)].map((m) => m[1]));
    expect(families).toEqual(new Set(Object.keys(fontWeights)));
    const files = new Set([...css.matchAll(/url\(\.\/([^()]+\.woff2)\)/g)].map((m) => m[1]));
    expect(files.size).toBe(69);
    expect(files).toEqual(new Set(readdirSync(dir).filter((file) => file.endsWith(".woff2"))));
    expect(css).not.toMatch(/https?:/);
  });

  it("keeps curated families, drops others", () => {
    expect(isCuratedFamily("Inter")).toBe(true);
    expect(isCuratedFamily("Geist")).toBe(true);
    expect(isCuratedFamily("Bebas Neue")).toBe(false);
    expect(isCuratedFamily("Geist Mono")).toBe(false);
  });

  it("pruneFontsCss keeps curated @font-face + reports dropped woff2", () => {
    const removed: string[] = [];
    const out = pruneFontsCss(SAMPLE, (file) => removed.push(file));
    expect(out).toContain("Inter");
    expect(out).toContain("Roboto");
    expect(out).toContain("Geist");
    expect(out).not.toContain("Bebas Neue");
    expect(removed).toContain("bebas-1.woff2");
    expect(removed).not.toContain("inter-1.woff2");
    expect(removed).not.toContain("geist-1.woff2");
    expect(removed).toHaveLength(1);
  });
});
