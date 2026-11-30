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
