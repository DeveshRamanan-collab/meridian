// Builds the single-file artifact page (PLAN.md 15.2, NOTES.md P3).
//
//   node scripts/build.mjs [--entry src/app/main.tsx] [--out dist] [--title Meridian]
//                          [--watch] [--dev] [--manifest '{"permissions":[...]}']
//
// Output: <out>/meridian.html, a fragment with no doctype, html, head or body tags: it starts
// with <title> and <style>, then the mount point, the runtime manifest tag and one inline
// module script. The platform (or tests/harness/skeleton.ts) wraps it in the document.
//
// Workers: `import src from "./parse.worker.ts?worker"` gives the worker's bundled code as a
// string; `spawnWorker(src)` in src/workers/spawn.ts starts it from a Blob URL (F0 test 1).
// Binary and text assets: `?raw` gives a file's text, `?base64` its bytes as base64.

import * as esbuild from "esbuild";
import { mkdir, readFile, writeFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const DEFAULT_MANIFEST = { permissions: ["full-access", "notifications", "menu-bar", "shortcuts"] };

function parseArgs(argv) {
  const opts = {
    entry: existsSync(path.join(root, "src/app/main.tsx")) ? "src/app/main.tsx" : "scripts/placeholder-entry.ts",
    out: "dist",
    title: "Meridian",
    file: "meridian.html",
    watch: false,
    dev: false,
    manifest: DEFAULT_MANIFEST,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--entry") opts.entry = next();
    else if (a === "--out") opts.out = next();
    else if (a === "--title") opts.title = next();
    else if (a === "--file") opts.file = next();
    else if (a === "--watch") opts.watch = true;
    else if (a === "--dev") opts.dev = true;
    else if (a === "--manifest") opts.manifest = JSON.parse(next());
    else if (a === "--help") {
      console.log("node scripts/build.mjs [--entry src/app/main.tsx] [--out dist] [--title Meridian] [--file meridian.html] [--watch] [--dev] [--manifest JSON]");
      process.exit(0);
    } else throw new Error(`Unknown argument ${a}`);
  }
  return opts;
}

const alias = { "@": path.join(root, "src") };

function commonOptions(dev) {
  return {
    bundle: true,
    format: "esm",
    target: ["es2022", "safari17"],
    platform: "browser",
    minify: !dev,
    sourcemap: dev ? "inline" : false,
    jsx: "automatic",
    jsxImportSource: "preact",
    legalComments: "none",
    alias,
    define: { "import.meta.env.DEV": JSON.stringify(dev), "process.env.NODE_ENV": JSON.stringify(dev ? "development" : "production") },
    logLevel: "silent",
    write: false,
  };
}

/** Handles `?worker`, `?raw` and `?base64` imports. */
function assetPlugin(dev, watchFiles) {
  return {
    name: "meridian-assets",
    setup(build) {
      build.onResolve({ filter: /\?(worker|raw|base64)$/ }, (args) => {
        const [spec, kind] = args.path.split("?");
        let file = spec.startsWith("@/") ? path.join(root, "src", spec.slice(2)) : path.resolve(args.resolveDir, spec);
        return { path: file, namespace: `meridian-${kind}` };
      });
      build.onLoad({ filter: /.*/, namespace: "meridian-worker" }, async (args) => {
        const result = await esbuild.build({
          ...commonOptions(dev),
          format: "iife",
          entryPoints: [args.path],
          outfile: path.join(root, "dist", ".tmp", "worker.js"),
          plugins: [assetPlugin(dev, watchFiles)],
          metafile: true,
        });
        const code = result.outputFiles.filter((f) => f.path.endsWith(".js")).map((f) => f.text).join("\n");
        const inputs = Object.keys(result.metafile.inputs).map((p) => path.resolve(root, p.replace(/^[a-z-]+:/, "")));
        for (const p of inputs) watchFiles.add(p);
        return { contents: `export default ${JSON.stringify(code)};`, loader: "js", watchFiles: inputs };
      });
      build.onLoad({ filter: /.*/, namespace: "meridian-raw" }, async (args) => ({
        contents: `export default ${JSON.stringify(await readFile(args.path, "utf8"))};`,
        loader: "js",
        watchFiles: [args.path],
      }));
      build.onLoad({ filter: /.*/, namespace: "meridian-base64" }, async (args) => ({
        contents: `export default ${JSON.stringify((await readFile(args.path)).toString("base64"))};`,
        loader: "js",
        watchFiles: [args.path],
      }));
    },
  };
}

/** Escapes a script body so it cannot close its own <script> element. */
function scriptSafe(js) {
  return js.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
}

export async function buildPage(opts) {
  const watchFiles = new Set();
  const t0 = performance.now();
  const result = await esbuild.build({
    ...commonOptions(opts.dev),
    entryPoints: [path.join(root, opts.entry)],
    outdir: path.join(root, opts.out, ".tmp"),
    plugins: [assetPlugin(opts.dev, watchFiles)],
    loader: { ".woff2": "dataurl", ".png": "dataurl", ".svg": "text", ".glsl": "text" },
    metafile: true,
  });
  for (const w of result.warnings) console.warn("warning:", w.text);
  const js = result.outputFiles.filter((f) => f.path.endsWith(".js")).map((f) => f.text).join("\n");
  const css = result.outputFiles.filter((f) => f.path.endsWith(".css")).map((f) => f.text).join("\n");
  const html =
    `<title>${opts.title}</title>\n` +
    `<style>${css}</style>\n` +
    `<div id="app"></div>\n` +
    `<script type="application/json" id="claude-artifacts-manifest">${JSON.stringify(opts.manifest)}</script>\n` +
    `<script type="module">${scriptSafe(js)}</script>\n`;
  for (const tag of [/<!doctype/i, /<html[\s>]/i, /<head[\s>]/i, /<body[\s>]/i]) {
    // Only the shell's own markup matters; bundled code may mention these inside strings,
    // so check the parts outside the script.
    if (tag.test(html.slice(0, html.indexOf('<script type="module">')))) throw new Error(`Fragment contains ${tag}`);
  }
  const outDir = path.join(root, opts.out);
  await mkdir(outDir, { recursive: true });
  const outFile = path.join(outDir, opts.file);
  await writeFile(outFile, html);
  const bytes = (await stat(outFile)).size;
  for (const p of Object.keys(result.metafile.inputs)) watchFiles.add(path.resolve(root, p.replace(/^[a-z-]+:/, "")));
  return { outFile, bytes, ms: Math.round(performance.now() - t0), watchFiles };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const report = (r) =>
    console.log(`built ${path.relative(root, r.outFile)}: ${(r.bytes / 1024).toFixed(1)} KiB in ${r.ms} ms`);
  let r = await buildPage(opts);
  report(r);
  if (r.bytes > 4 * 1024 * 1024) console.warn("warning: page is over the 4 MB budget (PLAN.md 26)");
  if (!opts.watch) return;
  const { watch } = await import("node:fs");
  let timer = null;
  let watchers = [];
  const rewatch = () => {
    for (const w of watchers) w.close();
    watchers = [...r.watchFiles].filter((f) => existsSync(f)).map((f) =>
      watch(f, () => {
        clearTimeout(timer);
        timer = setTimeout(async () => {
          try {
            r = await buildPage(opts);
            report(r);
            rewatch();
          } catch (e) {
            console.error(e.message);
          }
        }, 60);
      }),
    );
  };
  rewatch();
  console.log("watching for changes");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e.errors?.map((x) => x.text).join("\n") ?? e);
    process.exit(1);
  });
}
