// Preview server for the built page, wrapped the way publishing wraps it.
//
//   npm run serve            build in watch mode and serve dist/meridian.html on http://127.0.0.1:5178/
//   npm run serve -- --port 5200 --no-watch
//
// With no `window.claude` the app runs against the mock core (src/contracts/mock), which is
// what screen work needs. For the Mac runtime stand-in (desktop, sample, menus) use
// tests/harness (openArtifact) from a Playwright script instead.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildPage } from "./build.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const port = Number(args[args.indexOf("--port") + 1]) || 5178;
const watch = !args.includes("--no-watch");

// Kept in step with tests/harness/skeleton.ts (the harness is TypeScript; this script is plain JS).
const HEAD =
  '<!doctype html><html><head><meta charset=utf8><meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover">' +
  '<style>:root{color-scheme:light;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}body{margin:0;font:14px/1.5 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}img{max-width:100%}[hidden]{display:none!important}</style></head><body>';
const TAIL = "</body></html>";

const opts = { entry: undefined, out: "dist", title: "Meridian", file: "meridian.html", dev: true, manifest: undefined };
const { DEFAULT_MANIFEST } = await import("./build.mjs");
const { existsSync } = await import("node:fs");
opts.entry = existsSync(path.join(root, "src/app/main.tsx")) ? "src/app/main.tsx" : "scripts/placeholder-entry.ts";
opts.manifest = DEFAULT_MANIFEST;

let last = await buildPage(opts);
console.log(`built ${path.relative(root, last.outFile)} (${(last.bytes / 1024).toFixed(1)} KiB, ${last.ms} ms)`);
if (watch) {
  const { watch: fsWatch } = await import("node:fs");
  let timer;
  fsWatch(path.join(root, "src"), { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        last = await buildPage(opts);
        console.log(`rebuilt (${last.ms} ms)`);
      } catch (e) {
        console.error(e.errors?.map((x) => x.text).join("\n") ?? e.message);
      }
    }, 80);
  });
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  try {
    if (url.pathname === "/" || url.pathname === "/index.html") {
      const fragment = await readFile(last.outFile, "utf8");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(HEAD + fragment + TAIL);
      return;
    }
    const file = path.join(root, "dist", path.normalize(url.pathname).replace(/^([/\\])+/, ""));
    if (!file.startsWith(path.join(root, "dist"))) throw new Error("outside dist");
    res.writeHead(200, { "cache-control": "no-store" });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404);
    res.end("not found");
  }
}).listen(port, "127.0.0.1", () => console.log(`serving http://127.0.0.1:${port}/`));
