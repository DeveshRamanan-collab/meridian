/**
 * Builds one UI demo into a single self-contained HTML file.
 *
 * A demo is a file named `demo.tsx` next to the code it shows, for example
 * `src/ui/charts/demo.tsx`. Its preview name is its folder name ("charts"); `src/app/demo.tsx`
 * is "app". The output has the same shape as the published artifact (title, style, markup,
 * one inline script, nothing fetched), wrapped in the skeleton the Claude artifact host
 * adds at publish time so it looks the same when opened from disk.
 */
import { build } from "esbuild";
import { mkdirSync, readdirSync, statSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const previewDir = join(root, "dist/preview");

/** What the artifact host wraps around a published page (approximation for local viewing). */
const HOST_HEAD =
  "<!doctype html><html><head><meta charset=utf8>" +
  '<meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover">' +
  "<style>:root{color-scheme:light;padding:env(safe-area-inset-top,0px) 0 env(safe-area-inset-bottom,0px)}" +
  "body{margin:0;font:14px system-ui,sans-serif}img{max-width:100%}[hidden]{display:none!important}</style>" +
  "</head><body>";
const HOST_TAIL = "</body></html>";

/** Every demo entry under src/, as { name, entry }. */
export function findDemos() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name === "demo.tsx") out.push({ name: basename(dirname(p)), entry: p });
    }
  };
  walk(join(root, "src"));
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Builds one demo. Returns { file, bytes, body } where `file` is the wrapped page on disk
 * and `body` is the artifact-shaped content (what would be published).
 */
export async function buildPreview(name, { minify = false, title } = {}) {
  const demo = findDemos().find((d) => d.name === name);
  if (!demo) throw new Error(`no demo named "${name}". Known: ${findDemos().map((d) => d.name).join(", ") || "none"}`);
  const result = await build({
    entryPoints: [demo.entry],
    bundle: true,
    write: false,
    outdir: "out",
    format: "iife",
    target: ["es2022"],
    jsx: "automatic",
    jsxImportSource: "preact",
    minify,
    legalComments: "none",
    logLevel: "silent",
    absWorkingDir: root,
    tsconfig: join(root, "tsconfig.json"),
    loader: { ".css": "css", ".glsl": "text", ".vert": "text", ".frag": "text", ".svg": "text" },
    define: { "process.env.NODE_ENV": minify ? '"production"' : '"development"' },
  });
  let js = "";
  let css = "";
  for (const f of result.outputFiles) {
    if (f.path.endsWith(".js")) js += f.text;
    else if (f.path.endsWith(".css")) css += f.text;
  }
  const safeJs = js.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
  const safeCss = css.replace(/<\/style/gi, "<\\/style");
  const body =
    `<title>${title ?? `Meridian preview: ${name}`}</title>\n` +
    '<meta name="claude:viewport-fit-sides" content="cover">\n' +
    `<style>\n${safeCss}</style>\n` +
    '<div id="app"></div>\n' +
    `<script>\n${safeJs}</script>\n`;
  mkdirSync(previewDir, { recursive: true });
  const file = join(previewDir, `${name}.html`);
  writeFileSync(file, HOST_HEAD + body + HOST_TAIL);
  writeFileSync(join(previewDir, `${name}.artifact.html`), body);
  return { file, bytes: Buffer.byteLength(body), body, warnings: result.warnings };
}

export function previewExists(name) {
  return existsSync(join(previewDir, `${name}.html`));
}
