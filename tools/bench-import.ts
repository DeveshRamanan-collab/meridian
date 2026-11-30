/**
 * Benchmarks the whole import pipeline on an export outside the repository.
 *
 *   npx tsx tools/bench-import.ts /path/to/export.zip [--pack-mb 4]
 *
 * Runs a first import into an in-memory vault, then imports the same export.xml again as a
 * bare file (a different archive digest with identical records, the cost floor of a weekly
 * import). Prints phases, timings, counts and sizes only: never values, type names, source
 * names or device names, so the output is safe to paste into a report.
 */

import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import type { ImportPhase } from "../src/contracts/types";
import type { ByteSource } from "../src/ingest/zip";
import { readZipDirectory, readZipEntryBytes } from "../src/ingest/zip";
import { MemoryFs } from "../src/store/fs";
import { importArchive } from "../src/store/importer";
import { Vault } from "../src/store/vault";

const path = process.argv[2];
if (!path || path.startsWith("--")) {
  console.error("usage: npx tsx tools/bench-import.ts /path/to/export.zip [--pack-mb 4]");
  process.exit(2);
}
const at = process.argv.indexOf("--pack-mb");
const packMb = at > 0 ? Number(process.argv[at + 1]) : 4;

function fileSource(p: string): ByteSource & { close(): void } {
  const fd = openSync(p, "r");
  const size = fstatSync(fd).size;
  return {
    size,
    read: async (offset, length) => {
      const out = new Uint8Array(Math.min(length, size - offset));
      readSync(fd, out, 0, out.length, offset);
      return out;
    },
    close: () => closeSync(fd),
  };
}

function memSource(bytes: Uint8Array): ByteSource {
  return { size: bytes.length, read: async (o, l) => bytes.subarray(o, Math.min(bytes.length, o + l)) };
}

const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;

async function timed(label: string, vault: Vault, source: ByteSource, importedAt: number) {
  const phases = new Map<ImportPhase, number>();
  let last: ImportPhase | null = null;
  let lastAt = performance.now();
  let peak = 0;
  const t0 = performance.now();
  const r = await importArchive(vault, {
    source,
    name: "export.zip",
    importedAt,
    onProgress: (p) => {
      const now = performance.now();
      if (last !== null) phases.set(last, (phases.get(last) ?? 0) + now - lastAt);
      last = p.phase;
      lastAt = now;
      peak = Math.max(peak, process.memoryUsage().rss);
    },
  });
  const total = performance.now() - t0;
  console.log(`\n${label}: ${r.outcome} in ${(total / 1000).toFixed(2)} s, ${r.recordsScanned.toLocaleString()} records, ${r.changes.length} change groups, peak RSS ${mb(peak)}`);
  console.log("  " + [...phases].map(([k, v]) => `${k} ${(v / 1000).toFixed(2)} s`).join(", "));
  console.log(`  headline: ${r.headline.replace(/“[^”]*”/g, "“…”")}`);
  return r;
}

const fs = new MemoryFs();
const vault = await Vault.open(fs, { packBytes: packMb << 20 });
const src = fileSource(path);
console.log(`archive ${mb(src.size)}`);
const r1 = await timed("first import", vault, src, 1_800_000_000);
const m = await vault.manifest(r1.snapshot!);
const packs = (await fs.list("objects/packs")).length;
console.log(`  vault: ${mb(fs.totalBytes("objects"))} in ${packs} packs, ${Object.keys(m.buckets).length} buckets, ${Object.keys(m.attachments).length} attachments (${mb(fs.totalBytes("attachments"))}), ${m.typeCount} types`);
console.log(`  bytes per record in objects: ${(fs.totalBytes("objects") / m.recordCount).toFixed(1)}`);

// Same records, different archive bytes: every bucket digest matches, nothing is written.
const dir = await readZipDirectory(src);
const xmlEntry = dir.find((e) => /(^|\/)export\.xml$/.test(e.name))!;
const xml = await readZipEntryBytes(src, xmlEntry, 2 ** 31);
const written = fs.calls.bytesWritten;
const r2 = await timed("re-import of the same records (bare export.xml)", vault, memSource(xml), 1_800_604_800);
console.log(`  bytes written by the second import: ${mb(fs.calls.bytesWritten - written)}`);
console.log(`  same head buckets reused: ${r2.changes.length === 0 ? "all" : "no"}`);
src.close();
