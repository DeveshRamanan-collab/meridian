/**
 * Benchmarks derive on an export outside the repository.
 *
 *   npx tsx tools/bench-derive.ts /path/to/export.zip
 *
 * Imports the export into an in-memory vault, then derives the snapshot from the stored buckets
 * (what the app does after an import). Prints timings, counts and memory only: never values,
 * dates, type names, source names or device names, so the output is safe to paste into a report.
 */

import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { deriveSnapshot } from "../src/derive/derive";
import { MemoryFs } from "../src/store/fs";
import { importArchive } from "../src/store/importer";
import { Vault } from "../src/store/vault";
import { parseIsoDate } from "../src/util/tz";

const path = process.argv[2];
if (!path) {
  console.error("usage: npx tsx tools/bench-derive.ts /path/to/export.zip");
  process.exit(2);
}
const fd = openSync(path, "r");
const size = fstatSync(fd).size;
const source = {
  size,
  read: async (offset: number, length: number) => {
    const out = new Uint8Array(Math.min(length, size - offset));
    readSync(fd, out, 0, out.length, offset);
    return out;
  },
};
const vault = await Vault.open(new MemoryFs());
const receipt = await importArchive(vault, { source, name: "export.zip", importedAt: 1_800_000_000 });
closeSync(fd);
const rssBefore = process.memoryUsage().rss;
const t0 = performance.now();
const d = await deriveSnapshot(vault, receipt.snapshot!);
const ms = performance.now() - t0;
console.log(`derive from vault: ${(ms / 1000).toFixed(2)} s for ${receipt.recordsScanned.toLocaleString()} records`);
console.log("  " + Object.entries(d.timings).map(([k, v]) => `${k} ${(v / 1000).toFixed(2)} s`).join(", "));
console.log(`  ${d.metrics.size} metrics, ${d.sources.size} sources, ${d.days.dates.length} days x ${d.days.info.length} columns, ${d.sleep.length} sleep sessions, ${d.workouts.length} workouts, ${d.zones.length} travel segments`);
let levelBins = 0;
for (const m of d.metrics.values()) for (const l of m.levels) levelBins += l.n;
console.log(`  ${levelBins.toLocaleString()} level bins; RSS ${(rssBefore / 1e6).toFixed(0)} MB before derive, ${(process.memoryUsage().rss / 1e6).toFixed(0)} MB after`);

// Queries a screen makes on a selection change, timed over the last 90 days of the export.
const { coverage, days, events, night, raw, resolution, series, sleepSessions, workouts } = await import("../src/derive/query");
const lastDate = d.days.dates[d.days.dates.length - 1]!;
const firstDate = d.days.dates[Math.max(0, d.days.dates.length - 90)]!;
const end = d.clock.dayStart(parseIsoDate(lastDate) + 1);
const start = end - 90 * 86400;
const time = (label: string, f: () => unknown) => {
  const a = performance.now();
  f();
  return `${label} ${(performance.now() - a).toFixed(1)} ms`;
};
const q: string[] = [];
for (const id of ["steps", "hr", "energy.active"]) {
  if (!d.metrics.has(id)) continue;
  q.push(time(`series ${id} 90 d`, () => series(d, { metric: id, range: { start, end }, targetBins: 600 })));
  q.push(time(`series ${id} 1 d`, () => series(d, { metric: id, range: { start: end - 86400, end }, targetBins: 600 })));
  q.push(time(`raw ${id} 1 d`, () => raw(d, { metric: id, range: { start: end - 86400, end } })));
  q.push(time(`inspector ${id} 1 d`, () => resolution(d, { metric: id, date: lastDate })));
  q.push(time(`coverage ${id} 90 d`, () => coverage(d, { metric: id, from: firstDate, to: lastDate, bySource: true })));
}
q.push(time("days 90 d, all columns", () => days(d, { from: firstDate, to: lastDate })));
q.push(time("events 90 d", () => events(d, { range: { start, end } })));
q.push(time("sleep sessions 90 d", () => sleepSessions(d, { from: firstDate, to: lastDate })));
q.push(time("night", () => night(d, lastDate)));
q.push(time("workouts 90 d", () => workouts(d, { range: { start, end } })));
console.log("queries: " + q.join(", "));

// The derived cache: what a cold start reads instead of deriving.
const { readDerivedCache, writeDerivedCache, loadMetricDetail } = await import("../src/derive/cache");
const cacheFs = new MemoryFs();
let a = performance.now();
const w = await writeDerivedCache(cacheFs, d);
const writeMs = performance.now() - a;
a = performance.now();
const c = await readDerivedCache(cacheFs, d.snapshot, d.settings);
const openMs = performance.now() - a;
const coreBytes = (await cacheFs.readFile(`${(await import("../src/derive/cache")).cacheDir(d.snapshot, d.settings)}/core.bin`))!.length;
a = performance.now();
await loadMetricDetail(cacheFs, c!, ["hr", "steps", "energy.active"]);
const detailMs = performance.now() - a;
console.log(
  `cache: ${w.files} files, ${(w.bytes / 1e6).toFixed(1)} MB written in ${writeMs.toFixed(0)} ms; core file ${(coreBytes / 1e6).toFixed(1)} MB opens in ${openMs.toFixed(0)} ms; detail of 3 large metrics loads in ${detailMs.toFixed(0)} ms`,
);
