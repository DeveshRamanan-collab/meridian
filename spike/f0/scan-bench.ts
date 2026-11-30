/**
 * F0 test 3b: the real scanner (`src/ingest/scanner.ts`) behind a small interface that
 * reports counts only. Element names are XML element names (Record, Workout,
 * MetadataEntry...); record types are counted, never named, and no value leaves.
 */

import { HealthScanner } from "@/ingest/scanner";

export interface ScanBenchResult {
  /** Bytes of XML pushed. */
  bytes: number;
  /** Top-level elements by XML element name. */
  elements: Record<string, number>;
  /** Elements nested inside others, by XML element name. */
  nested: Record<string, number>;
  /** Distinct `type` values among the top-level records. */
  recordTypes: number;
  records: number;
  malformed: number;
  /** `</HealthData>` was reached. */
  closed: boolean;
  /** Time spent inside push and finish. */
  ms: number;
}

export interface ScanBench {
  push(chunk: Uint8Array): void;
  finish(): ScanBenchResult;
}

export function createScanBench(): ScanBench {
  const scanner = new HealthScanner();
  let ms = 0;
  return {
    push(chunk) {
      const t0 = performance.now();
      scanner.push(chunk);
      ms += performance.now() - t0;
    },
    finish() {
      const t0 = performance.now();
      const result = scanner.finish();
      ms += performance.now() - t0;
      const types = new Set<number>();
      const table = result.records;
      for (let i = 0; i < table.n; i++) types.add(table.type[i]);
      return {
        bytes: result.stats.bytes,
        elements: { ...result.stats.elementsByTag },
        nested: { ...result.stats.nestedByTag },
        recordTypes: types.size,
        records: result.stats.records,
        malformed: result.stats.malformed,
        closed: result.stats.closed,
        ms: Math.round(ms),
      };
    },
  };
}
