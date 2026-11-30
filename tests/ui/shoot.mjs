#!/usr/bin/env node
/**
 * Builds a UI demo and takes screenshots of it in headless Chromium.
 *
 *   node tests/ui/shoot.mjs charts
 *       four images: night and daylight, at 1440x900 and at phone width (400x860)
 *   node tests/ui/shoot.mjs atlas --theme night --size desktop --wait 1500
 *   node tests/ui/shoot.mjs app --hash timeline --reduced --tag reduced
 *   node tests/ui/shoot.mjs app --query empty --tag firstrun    the app on a vault with no imports
 *   node tests/ui/shoot.mjs charts --eval "window.demo.scrubTo(0.4)" --tag scrub
 *   node tests/ui/shoot.mjs kit --full            whole page, not just the first screen
 *   node tests/ui/shoot.mjs atlas --fps 3000      also measure frames per second for 3 s
 *
 * Images go to dist/shots/<name>-<theme>-<size>[-<tag>].png. The script prints every console
 * error and page error from the demo and exits with status 1 if there were any, so a
 * screenshot run doubles as a smoke test.
 *
 * A demo that needs time to settle sets `document.documentElement.dataset.ready = "1"` when
 * it is ready; otherwise the script waits `--wait` milliseconds (default 600).
 *
 * WebGL runs on SwiftShader (software) here, so frame rates measured in this container are a
 * floor, not what a Mac shows.
 */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildPreview, root } from "./lib/build-preview.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const has = (name) => argv.includes(`--${name}`);
const valueFlags = new Set(["theme", "size", "wait", "hash", "query", "eval", "tag", "dpr", "out", "fps", "width", "height"]);
const names = argv.filter((a, i) => !a.startsWith("--") && !(i > 0 && argv[i - 1].startsWith("--") && valueFlags.has(argv[i - 1].slice(2))));

if (names.length !== 1) {
  console.error("usage: node tests/ui/shoot.mjs <demo> [--theme night|daylight|both] [--size desktop|phone|both] [--wait ms]");
  console.error("       [--hash route] [--query text] [--eval js] [--tag label] [--reduced] [--contrast] [--full] [--dpr 1|2] [--fps ms] [--no-build]");
  process.exit(2);
}
const name = names[0];
const themeArg = flag("theme", "both");
const sizeArg = flag("size", "both");
const themes = themeArg === "both" ? ["night", "daylight"] : [themeArg];
const sizes = sizeArg === "both" ? ["desktop", "phone"] : [sizeArg];
const waitMs = Number(flag("wait", "600"));
const tag = flag("tag", "");
const dpr = Number(flag("dpr", "1"));
const outDir = flag("out", join(root, "dist/shots"));
const fpsMs = Number(flag("fps", "0"));
const viewports = {
  desktop: { width: Number(flag("width", "1440")), height: Number(flag("height", "900")) },
  phone: { width: 400, height: 860 },
};

let file = join(root, "dist/preview", `${name}.html`);
if (!has("no-build")) {
  const built = await buildPreview(name);
  file = built.file;
  console.log(`built ${name}: ${(built.bytes / 1024).toFixed(0)} KB`);
}
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"],
});
let problems = 0;
try {
  for (const theme of themes) {
    for (const size of sizes) {
      const context = await browser.newContext({
        viewport: viewports[size],
        deviceScaleFactor: dpr,
        colorScheme: theme === "daylight" ? "light" : "dark",
        reducedMotion: has("reduced") ? "reduce" : "no-preference",
        forcedColors: "none",
        hasTouch: size === "phone",
        isMobile: size === "phone",
      });
      const page = await context.newPage();
      if (has("contrast")) await page.emulateMedia({ contrast: "more" });
      const label = `${name} ${theme} ${size}`;
      page.on("console", (m) => {
        if (m.type() === "error") {
          problems++;
          console.error(`[${label}] console error: ${m.text()}`);
        } else if (has("verbose")) console.log(`[${label}] ${m.type()}: ${m.text()}`);
      });
      page.on("pageerror", (e) => {
        problems++;
        console.error(`[${label}] page error: ${e.message}`);
      });
      const hash = flag("hash", "");
      const query = flag("query", "");
      await page.goto(pathToFileURL(file).href + (query ? `?${query}` : "") + (hash ? `#${hash}` : ""));
      await page
        .waitForFunction(() => document.documentElement.dataset.ready === "1", null, { timeout: 4000 })
        .catch(() => {});
      await page.waitForTimeout(waitMs);
      const js = flag("eval", "");
      if (js) {
        await page.evaluate(js);
        await page.waitForTimeout(Math.min(waitMs, 400));
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (overflow > 1) {
        problems++;
        console.error(`[${label}] the page scrolls sideways by ${overflow} px`);
      }
      if (fpsMs > 0) {
        const fps = await page.evaluate(
          (ms) =>
            new Promise((resolve) => {
              let frames = 0;
              let worst = 0;
              let prev = performance.now();
              const start = prev;
              const loop = (now) => {
                frames++;
                worst = Math.max(worst, now - prev);
                prev = now;
                if (now - start < ms) requestAnimationFrame(loop);
                else resolve({ fps: (frames * 1000) / (now - start), worstFrameMs: worst });
              };
              requestAnimationFrame(loop);
            }),
          fpsMs,
        );
        console.log(`[${label}] ${fps.fps.toFixed(1)} frames per second, worst frame ${fps.worstFrameMs.toFixed(1)} ms (software WebGL)`);
      }
      const out = join(outDir, `${name}-${theme}-${size}${tag ? `-${tag}` : ""}.png`);
      await page.screenshot({ path: out, fullPage: has("full") });
      console.log(out);
      await context.close();
    }
  }
} finally {
  await browser.close();
}
if (problems > 0) {
  console.error(`${problems} problem(s) found`);
  process.exit(1);
}
