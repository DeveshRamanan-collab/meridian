#!/usr/bin/env node
/**
 * Builds UI demos into dist/preview/<name>.html.
 *
 *   node tests/ui/preview.mjs            every demo
 *   node tests/ui/preview.mjs charts     one demo
 *   node tests/ui/preview.mjs --list     names only
 *   node tests/ui/preview.mjs app --minify
 */
import { buildPreview, findDemos } from "./lib/build-preview.mjs";

const args = process.argv.slice(2);
const minify = args.includes("--minify");
const names = args.filter((a) => !a.startsWith("--"));

if (args.includes("--list")) {
  for (const d of findDemos()) console.log(d.name);
  process.exit(0);
}

const targets = names.length ? names : findDemos().map((d) => d.name);
if (targets.length === 0) {
  console.error("no demos found (looked for src/**/demo.tsx)");
  process.exit(1);
}

let failed = false;
for (const name of targets) {
  try {
    const t0 = performance.now();
    const { file, bytes, warnings } = await buildPreview(name, { minify });
    for (const w of warnings) console.warn(`  warning: ${w.text}`);
    console.log(`${name}: ${(bytes / 1024).toFixed(0)} KB in ${(performance.now() - t0).toFixed(0)} ms -> ${file}`);
  } catch (err) {
    failed = true;
    console.error(`${name}: build failed`);
    for (const e of err.errors ?? []) {
      const loc = e.location ? `${e.location.file}:${e.location.line}:${e.location.column} ` : "";
      console.error(`  ${loc}${e.text}`);
    }
    if (!err.errors) console.error(`  ${err.message}`);
  }
}
process.exit(failed ? 1 : 0);
