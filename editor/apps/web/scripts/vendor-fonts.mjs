import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import fontWeights from "../src/bundled-fonts.json" with { type: "json" };

const FONT_CSS_URL = new URL("https://fonts.googleapis.com/css2");
for (const [family, weights] of Object.entries(fontWeights).sort()) {
  FONT_CSS_URL.searchParams.append("family", `${family}:wght@${weights}`);
}
FONT_CSS_URL.searchParams.set("display", "swap");

const OUT_DIR = path.resolve(process.cwd(), "public/fonts");

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const css = await (
    await fetch(FONT_CSS_URL, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
      },
    })
  ).text();

  const urls = [...css.matchAll(/url\((https:\/\/[^)]+\.woff2)\)/g)].map((m) => m[1]);
  let rewritten = css;
  for (const url of urls) {
    const file = url.split("/").pop();
    const buf = Buffer.from(await (await fetch(url)).arrayBuffer());
    await writeFile(path.join(OUT_DIR, file), buf);
    rewritten = rewritten.replaceAll(url, `./${file}`);
  }
  await writeFile(path.join(OUT_DIR, "google-fonts.css"), rewritten, "utf8");
  console.log(`vendored ${urls.length} font files`);
}
main();
