// Renders every <name>.svg of a folder to <name>.png with Chromium (Playwright).
// usage: node render_svg.mjs <in_dir> <out_dir> <size_px>
import { createRequire } from "node:module";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  ({ chromium } = require(join(process.env.NODE_PATH ?? "/opt/node22/lib/node_modules", "playwright")));
}
const [inDir, outDir, size] = process.argv.slice(2);
const px = Number(size);
const browser = await chromium.launch({ args: ["--force-color-profile=srgb"] });
const page = await browser.newPage({ viewport: { width: px, height: px }, deviceScaleFactor: 1 });
for (const f of readdirSync(inDir).filter((n) => n.endsWith(".svg")).sort()) {
  const svg = readFileSync(join(inDir, f), "utf8");
  await page.setContent(
    `<!doctype html><html><body style="margin:0;background:#fff">${svg}</body></html>`,
    { waitUntil: "load" },
  );
  await page.evaluate(() => document.fonts.ready);
  const png = await page.screenshot({ type: "png", omitBackground: false });
  writeFileSync(join(outDir, f.replace(/\.svg$/, ".png")), png);
}
await browser.close();
