/**
 * Benchmarks the scanner on an `export.xml` outside the repository.
 *
 *   npm run bench -- /path/to/export.xml [--chunk-mb 4] [--runs 3]
 *
 * Prints counts and throughput only: never values, source names or device names, so the
 * output is safe to paste into a report even when the input is a real export.
 */

import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { HealthScanner, type ScanResult } from "../src/ingest/scanner";

function arg(name: string, fallback: number): number {
  const at = process.argv.indexOf(name);
  return at > 0 ? Number(process.argv[at + 1]) : fallback;
}

const path = process.argv[2];
if (!path || path.startsWith("--")) {
  console.error("usage: npm run bench -- /path/to/export.xml [--chunk-mb 4] [--runs 3]");
  process.exit(2);
}
const chunkBytes = Math.max(1, arg("--chunk-mb", 4)) * 1024 * 1024;
const runs = Math.max(1, arg("--runs", 3));

function scanFile(): { result: ScanResult; ms: number; readMs: number } {
  const fd = openSync(path!, "r");
  const scanner = new HealthScanner();
  const chunk = new Uint8Array(chunkBytes);
  let readMs = 0;
  const t0 = performance.now();
  for (;;) {
    const r0 = performance.now();
    const n = readSync(fd, chunk, 0, chunk.length, null);
    readMs += performance.now() - r0;
    if (n <= 0) break;
    scanner.push(n === chunk.length ? chunk : chunk.subarray(0, n));
  }
  const result = scanner.finish();
  const ms = performance.now() - t0;
  closeSync(fd);
  return { result, ms, readMs };
}

const size = fstatSync(openSync(path, "r")).size;
let best = Infinity;
let last: ScanResult | null = null;
for (let run = 0; run < runs; run++) {
  const { result, ms, readMs } = scanFile();
  const scanMs = ms - readMs;
  best = Math.min(best, scanMs);
  console.log(
    `run ${run + 1}: ${(ms / 1000).toFixed(2)} s total, ${(readMs / 1000).toFixed(2)} s reading, ` +
      `${(size / 1048576 / (scanMs / 1000)).toFixed(0)} MB/s scanning`,
  );
  last = result;
}

const r = last!;
const mem = process.memoryUsage();
const types = new Set<number>();
for (const b of r.buckets) types.add(b.typeId);
console.log(
  JSON.stringify(
    {
      megabytes: +(size / 1048576).toFixed(1),
      bestScanMBps: +(size / 1048576 / (best / 1000)).toFixed(0),
      records: r.stats.records,
      recordTypes: types.size,
      recordBuckets: r.buckets.length,
      beats: r.records.beats.count,
      strings: r.records.strings.size,
      metadataSets: r.records.metaSets.count,
      recordsWithUnknownParts: r.records.extras.size,
      otherElements: r.elements.length,
      elementsByTag: r.stats.elementsByTag,
      nestedByTag: r.stats.nestedByTag,
      malformed: r.stats.malformed,
      malformedReasons: r.stats.malformedSamples.map((s) => s.reason).slice(0, 5),
      closed: r.stats.closed,
      truncated: r.stats.truncated,
      strayCloseTags: r.stats.strayCloseTags,
      offsets: r.stats.offsets,
      formatVersion: r.header.formatVersion,
      hasExportDate: Number.isFinite(r.header.exportDate),
      tableMegabytes: +(r.records.byteSize() / 1048576).toFixed(1),
      rssMegabytes: +(mem.rss / 1048576).toFixed(0),
    },
    null,
    1,
  ),
);
