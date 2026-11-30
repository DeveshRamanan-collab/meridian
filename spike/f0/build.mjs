// Builds Meridian Lab, the F0 feasibility page (PLAN.md section 3).
//
//   node spike/f0/build.mjs        (npm run f0)
//
// Writes spike/f0/dist/meridian-lab.html, a page fragment for the Artifact tool, and the two
// supporting files test 6 fetches, f0-probe.wasm and f0-probe-base64.txt (see probe.mjs).
// Publish all three, with the capabilities
// {desktop: {}, sample: {}, tts: {}, dictation: {}, downloads: true}.
//
// The page follows the same fragment shape as scripts/build.mjs (title, style, mount point,
// manifest tag, one module script) but is not minified, so it can be read line by line
// before it is published. Workers (`?worker` imports) are bundled separately and embedded
// as template literals, so their code reads as code too; the page starts them from Blob
// URLs with src/workers/spawn.ts, exactly as the app will.

import * as esbuild from "esbuild";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeProbe, PROBE_BASE64, PROBE_WASM, toBase64, wrapWasm } from "./probe.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const outDir = path.join(here, "dist");
const PAGE_FILE = "meridian-lab.html";
const TITLE = "Meridian Lab";
const MANIFEST = { permissions: ["full-access", "notifications", "menu-bar", "shortcuts"] };
// The style sheet pads both sides with max(16px, env(safe-area-inset-*)), which this tag promises.
const SIDES_META = '<meta name="claude:viewport-fit-sides" content="cover">';

const common = {
  bundle: true,
  target: ["es2022", "safari17"],
  platform: "browser",
  minify: false,
  sourcemap: false,
  legalComments: "none",
  charset: "utf8",
  alias: { "@": path.join(root, "src") },
  define: { "import.meta.env.DEV": "false", "process.env.NODE_ENV": '"production"' },
  logLevel: "silent",
  write: false,
};

/** Text that can sit inside a template literal unchanged in meaning. */
function templateLiteral(text) {
  return "`" + text.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${") + "`";
}

/** `import source from "./x.worker.ts?worker"` gives the worker's bundled code as a string. */
const workerPlugin = {
  name: "f0-workers",
  setup(build) {
    // The path is kept relative to the repository so the build machine's folders never reach
    // the page (esbuild writes it into a comment above the worker's code).
    build.onResolve({ filter: /\?worker$/ }, (args) => {
      const file = path.resolve(args.resolveDir, args.path.slice(0, -"?worker".length));
      return { path: path.relative(root, file), namespace: "f0-worker", pluginData: { file } };
    });
    build.onLoad({ filter: /.*/, namespace: "f0-worker" }, async (args) => {
      const result = await esbuild.build({ ...common, format: "iife", entryPoints: [args.pluginData.file], outfile: "worker.js" });
      const code = result.outputFiles.map((file) => file.text).join("\n");
      return { contents: `export default ${templateLiteral(code)};\n`, loader: "js" };
    });
  },
};

/** Escapes a script body so it cannot close its own <script> element. */
function scriptSafe(js) {
  return js.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
}

export async function buildLab() {
  const t0 = performance.now();
  const result = await esbuild.build({
    ...common,
    format: "esm",
    entryPoints: [path.join(here, "main.ts")],
    outdir: path.join(outDir, ".tmp"),
    plugins: [workerPlugin],
  });
  for (const warning of result.warnings) console.warn("warning:", warning.text);
  const js = result.outputFiles.filter((f) => f.path.endsWith(".js")).map((f) => f.text).join("\n");
  const css = result.outputFiles.filter((f) => f.path.endsWith(".css")).map((f) => f.text).join("\n");
  if (!js.includes("__F0_BUILD_ID__")) throw new Error("The build id placeholder is missing from the bundle");

  const page = (build) =>
    `<title>${TITLE}</title>\n` +
    `${SIDES_META}\n` +
    `<style>\n${css}</style>\n` +
    `<div id="app"></div>\n` +
    `<script type="application/json" id="claude-artifacts-manifest">${JSON.stringify(MANIFEST)}</script>\n` +
    `<script type="module">\n${scriptSafe(js.replaceAll("__F0_BUILD_ID__", build))}</script>\n`;
  // The build id is a hash of the page itself, so any change to the page shows up as a new id
  // in the report and in the launch log.
  const build = createHash("sha256").update(page("")).digest("hex").slice(0, 12);
  const html = page(build);
  const shell = html.slice(0, html.indexOf('<script type="module">'));
  for (const tag of [/<!doctype/i, /<html[\s>]/i, /<head[\s>]/i, /<body[\s>]/i]) {
    if (tag.test(shell)) throw new Error(`The fragment contains ${tag}`);
  }

  await mkdir(outDir, { recursive: true });
  const pagePath = path.join(outDir, PAGE_FILE);
  await writeFile(pagePath, html);
  const probe = makeProbe();
  const probes = { [PROBE_WASM]: path.join(outDir, PROBE_WASM), [PROBE_BASE64]: path.join(outDir, PROBE_BASE64) };
  await writeFile(probes[PROBE_WASM], wrapWasm(probe));
  await writeFile(probes[PROBE_BASE64], toBase64(probe));
  return { page: pagePath, probes, bytes: Buffer.byteLength(html), build, ms: Math.round(performance.now() - t0) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildLab().then(
    (r) => {
      const rel = (p) => path.relative(process.cwd(), p);
      console.log(`built ${rel(r.page)}: ${(r.bytes / 1024).toFixed(1)} KiB in ${r.ms} ms (build ${r.build})`);
      for (const file of Object.values(r.probes)) console.log(`wrote ${rel(file)}`);
    },
    (e) => {
      console.error(e.errors?.map((x) => x.text).join("\n") ?? e);
      process.exit(1);
    },
  );
}
