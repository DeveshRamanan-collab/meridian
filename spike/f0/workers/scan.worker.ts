/**
 * F0 test 3b, inside a Blob-URL worker: reads the zip the page transferred in with the
 * app's own zip reader (`src/ingest/zip.ts`), inflates the export XML twice, once alone and
 * once into the real scanner, and posts back timings and counts. No name or value from
 * the export leaves this worker.
 */

/// <reference lib="webworker" />

import { memorySource, readZipDirectory, readZipEntry } from "@/ingest/zip";
import { createScanBench } from "../scan-bench";
import { pickExportXml } from "../zipnames";

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = async (event: MessageEvent) => {
  const { zip } = event.data as { zip: ArrayBuffer };
  try {
    const source = memorySource(new Uint8Array(zip));
    let t0 = performance.now();
    const entries = await readZipDirectory(source);
    const directoryMs = performance.now() - t0;
    const entry = pickExportXml(entries);
    if (!entry) throw new Error("NOXML: the archive holds no export XML");

    t0 = performance.now();
    let inflated = 0;
    await readZipEntry(source, entry, (chunk) => {
      inflated += chunk.length;
    });
    const inflateMs = performance.now() - t0;

    const bench = createScanBench();
    t0 = performance.now();
    await readZipEntry(source, entry, (chunk) => bench.push(chunk));
    const scan = bench.finish();
    const inflateScanMs = performance.now() - t0;

    scope.postMessage({
      ok: true,
      entries: entries.length,
      directoryMs,
      xmlBytes: inflated,
      declaredBytes: entry.size,
      inflateMs,
      inflateScanMs,
      scan,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = /^([A-Z][A-Z0-9_]+): /.exec(message)?.[1] ?? (error instanceof Error ? error.name : "ERROR");
    // A ZipError message can quote an entry name; only the kind of failure goes back.
    scope.postMessage({ ok: false, code, kind: error instanceof Error ? error.name : "Error" });
  }
};
