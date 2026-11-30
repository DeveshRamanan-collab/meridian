/**
 * File output for the generator under Node (the CLI and slow tests). The core stays pure;
 * this is the only generator module besides cli.ts that touches `node:fs`.
 *
 * Chunks go straight to disk as they are produced, so memory stays flat for any size.
 */
import { closeSync, ftruncateSync, mkdirSync, openSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { archiveChunks, renderSnapshot, type ArchiveOptions, type ArchiveTruth } from "./index";
import type { World } from "./world";
import type { SnapshotSpec, Truth } from "./types";

export interface WrittenSnapshot {
  /** The folder this snapshot was written to. */
  dir: string;
  /** export.zip, or apple_health_export/export.xml, then every other file written. */
  paths: string[];
  /** Bytes of export.xml (format "folder") or of export.zip as written (format "zip"). */
  bytes: number;
  /** Bytes of export.xml before compression. */
  xmlBytes: number;
  truth: Truth & { archive?: ArchiveTruth };
}

export interface WriteOptions {
  /** Write export.zip instead of the unzipped apple_health_export/ folder. */
  zip?: boolean;
  archive?: ArchiveOptions;
  /** Also write truth.json beside the export. Default true. */
  truth?: boolean;
}

/** Streams chunks to a file and returns the number of bytes written. */
export function writeChunks(path: string, chunks: Iterable<Uint8Array>): number {
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, "w");
  let n = 0;
  try {
    for (const c of chunks) {
      let at = 0;
      while (at < c.length) at += writeSync(fd, c, at, c.length - at);
      n += c.length;
    }
  } finally {
    closeSync(fd);
  }
  return n;
}

/**
 * Writes one export of a world into `dir`: either `dir/export.zip` or the unzipped
 * `dir/apple_health_export/` folder, plus `dir/truth.json`. A snapshot with `zipTruncate`
 * is cut on disk after writing; `zipCorrupt` applies to zip output only.
 */
export function writeSnapshot(world: World, snapshots: SnapshotSpec[], index: number, dir: string, opt: WriteOptions = {}): WrittenSnapshot {
  const spec = snapshots[index]!;
  const r = renderSnapshot(world, snapshots, index);
  const paths: string[] = [];
  let bytes: number;
  let xmlBytes = 0;
  let truth: WrittenSnapshot["truth"];
  if (opt.zip) {
    const path = join(dir, "export.zip");
    const entries: ArchiveTruth["entries"] = [];
    let corrupted: ArchiveTruth["corrupted"] = null;
    const full = writeChunks(
      path,
      archiveChunks(r, opt.archive, (e) => {
        entries.push({ name: e.name, offset: e.offset, compressed: e.compressed, size: e.size, crc: e.crc });
        if (e.corruptedAt !== null) corrupted = { entry: e.name, at: e.corruptedAt, bytes: 8 };
      }),
    );
    xmlBytes = entries.find((e) => e.name.endsWith("/export.xml"))?.size ?? 0;
    bytes = full;
    let truncated: ArchiveTruth["truncated"] = null;
    if (spec.zipTruncate !== undefined) {
      const keep = Math.floor(full * spec.zipTruncate);
      const fd = openSync(path, "r+");
      try {
        ftruncateSync(fd, keep);
      } finally {
        closeSync(fd);
      }
      bytes = keep;
      truncated = { keptBytes: keep, fullBytes: full };
    }
    paths.push(path);
    truth = { ...r.truth, archive: { entries, corrupted, truncated } };
  } else {
    const root = join(dir, "apple_health_export");
    const xmlPath = join(root, "export.xml");
    xmlBytes = writeChunks(xmlPath, r.xml());
    bytes = xmlBytes;
    paths.push(xmlPath);
    for (const f of r.files) {
      const p = join(root, f.path);
      writeChunks(p, f.chunks());
      paths.push(p);
    }
    truth = r.truth;
  }
  if (opt.truth !== false) {
    const p = join(dir, "truth.json");
    writeFileSync(p, JSON.stringify(truth));
    paths.push(p);
  }
  return { dir, paths, bytes, xmlBytes, truth };
}
