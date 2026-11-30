/**
 * The synthetic Apple Health export generator: public API. See docs/synthetic-data.md.
 *
 * Pure: no Node and no DOM APIs, so it also runs in a Web Worker. File output lives in
 * node.ts and the CLI in cli.ts.
 *
 *   const { bytes, truth } = generate("two-exports", 1);           // export.xml of snapshot 1
 *   const zip = generate("tiny", 0, { format: "zip" });             // export.zip of snapshot 0
 */
import { civilFromDays } from "../../src/util/tz";
import { type ArchiveFile, SnapshotRender, exportInstant } from "./render";
import { getPreset, PRESET_NAMES, type Preset, type PresetName } from "./presets";
import { normaliseOptions, World } from "./world";
import { zipStream } from "./zip";
import type { SnapshotSpec, Truth, WorldOptions, WorldOptionsInput } from "./types";

export type { Preset, PresetName } from "./presets";
export type * from "./types";
export { PRESET_NAMES } from "./presets";
export { World } from "./world";
export { SnapshotRender, type ArchiveFile } from "./render";
export { HOME_ZONE, BASE_UNITS } from "./types";

/** Builds the simulated person. Cheap: days are simulated lazily when an export needs them. */
export function buildWorld(options: WorldOptionsInput): World {
  return new World(options);
}

/** The full options a partial input stands for (defaults filled in). */
export function resolveOptions(options: WorldOptionsInput): WorldOptions {
  return normaliseOptions(options);
}

/** A named world and its export schedule. `seed` replaces the preset's default seed (1). */
export function preset(name: PresetName | string, seed = 1): Preset {
  return getPreset(name, seed);
}

/** The exports a preset makes of its world, in time order. */
export function listSnapshots(p: Preset | PresetName): SnapshotSpec[] {
  return (typeof p === "string" ? getPreset(p) : p).snapshots;
}

/**
 * Prepares one export of a world. Consume `xml()` to stream export.xml; afterwards `files`
 * lists the other archive members and `truth` is complete. `snapshots[i].previous` names the
 * export the truth's reconciliation compares against.
 */
export function renderSnapshot(world: World, snapshots: SnapshotSpec[], index: number): SnapshotRender {
  const spec = snapshots[index];
  if (!spec) throw new Error(`generator: no snapshot ${index} (there are ${snapshots.length})`);
  const prev = spec.previous === undefined ? null : snapshots[spec.previous]!;
  return new SnapshotRender(world, spec, prev);
}

export interface ArchiveOptions {
  /** Size of a filler export_cda.xml; defaults to the snapshot's `cdaFillerBytes` (none when absent). */
  cdaFillerBytes?: number;
  /** Write ZIP64 records for export.xml (needed past 4 GB). Default: when the history passes 1,500 days. */
  zip64?: boolean;
  level?: number;
}

/** Facts about the archive, added to the truth when a zip is written. */
export interface ArchiveTruth {
  entries: { name: string; offset: number; compressed: number; size: number; crc: number }[];
  /** Bytes flipped inside export.xml's deflate stream: offset from the start of that entry's data. */
  corrupted: { entry: string; at: number; bytes: number } | null;
  /** The archive was cut to this many bytes (of `fullBytes`). */
  truncated: { keptBytes: number; fullBytes: number } | null;
}

/** "apple_health_export/" + path for every member, export.xml first. */
export function* archiveChunks(render: SnapshotRender, opt: ArchiveOptions = {}, onEntry?: (e: ArchiveTruth["entries"][number] & { corruptedAt: number | null }) => void): Generator<Uint8Array> {
  const spec = render.spec;
  const filler = opt.cdaFillerBytes ?? spec.cdaFillerBytes ?? 0;
  const days = render.lastDay - render.firstDay;
  const entries = function* (): Generator<{ name: string; chunks: Iterable<Uint8Array>; zip64?: boolean }> {
    yield { name: "apple_health_export/export.xml", chunks: render.xml(), zip64: opt.zip64 ?? days > 1500 };
    if (filler > 0) yield { name: "apple_health_export/export_cda.xml", chunks: cdaFiller(filler) };
    for (const f of render.files) yield { name: `apple_health_export/${f.path}`, chunks: f.chunks() };
  };
  const local = civilFromDays(Math.floor((render.T + render.offset) / 86400));
  const sod = (render.T + render.offset) % 86400;
  yield* zipStream(entries(), {
    modified: { year: local.year, month: local.month, day: local.day, hour: Math.floor(sod / 3600), minute: Math.floor((sod % 3600) / 60), second: sod % 60 },
    level: opt.level,
    corrupt: spec.zipCorrupt ? { entry: "apple_health_export/export.xml", at: 4096 } : undefined,
    onEntry,
  });
}

/** Concatenates chunks. */
export function concat(chunks: Iterable<Uint8Array>): Uint8Array {
  const parts: Uint8Array[] = [];
  let n = 0;
  for (const c of chunks) {
    parts.push(c);
    n += c.length;
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export interface Generated {
  /** export.xml (format "xml") or export.zip (format "zip"). */
  bytes: Uint8Array;
  truth: Truth & { archive?: ArchiveTruth };
  /** The other archive members (format "xml" only), path below apple_health_export/. */
  files: { path: string; bytes: Uint8Array }[];
}

export interface GenerateOptions {
  seed?: number;
  format?: "xml" | "zip";
  /** Leave out the files beside export.xml (format "xml" only). Default true: they are rendered. */
  files?: boolean;
  archive?: ArchiveOptions;
}

/** One export of a world in memory: export.xml (or the whole export.zip) and its truth. */
export function renderToBytes(world: World, snapshots: SnapshotSpec[], index: number, opt: GenerateOptions = {}): Generated {
  const r = renderSnapshot(world, snapshots, index);
  if ((opt.format ?? "xml") === "xml") {
    const bytes = concat(r.xml());
    const files = opt.files === false ? [] : r.files.map((f) => ({ path: f.path, bytes: concat(f.chunks()) }));
    return { bytes, truth: r.truth, files };
  }
  const entries: ArchiveTruth["entries"] = [];
  let corrupted: ArchiveTruth["corrupted"] = null;
  const full = concat(
    archiveChunks(r, opt.archive, (e) => {
      entries.push({ name: e.name, offset: e.offset, compressed: e.compressed, size: e.size, crc: e.crc });
      if (e.corruptedAt !== null) corrupted = { entry: e.name, at: e.corruptedAt, bytes: 8 };
    }),
  );
  const spec = snapshots[index]!;
  let bytes = full;
  let truncated: ArchiveTruth["truncated"] = null;
  if (spec.zipTruncate !== undefined) {
    const keep = Math.floor(full.length * spec.zipTruncate);
    bytes = full.slice(0, keep);
    truncated = { keptBytes: keep, fullBytes: full.length };
  }
  return { bytes, truth: { ...r.truth, archive: { entries, corrupted, truncated } }, files: [] };
}

/**
 * The one call for tests: the bytes of export.xml (or export.zip) and the truth for
 * snapshot `index` of preset `name`.
 */
export function generate(name: PresetName | string, index: number, opt: GenerateOptions = {}): Generated {
  const p = getPreset(name, opt.seed ?? 1);
  return renderToBytes(new World(p.options), p.snapshots, index, opt);
}

/** The export instant (UTC seconds) of snapshot `index` of a preset. */
export function snapshotInstant(p: Preset, index: number): number {
  return exportInstant(new World(p.options), p.snapshots[index]!);
}

/** A CDA-shaped filler for export_cda.xml of exactly `bytes` bytes (Meridian never reads it). */
export function* cdaFiller(bytes: number): Generator<Uint8Array> {
  const enc = new TextEncoder();
  const head = `<?xml version="1.0" encoding="UTF-8"?>\n<ClinicalDocument xmlns="urn:hl7-org:v3">\n`;
  const tail = "</ClinicalDocument>\n";
  const line = ` <entry><observation classCode="OBS" moodCode="EVN"><text>synthetic filler</text></observation></entry>\n`;
  let left = bytes - head.length - tail.length;
  yield enc.encode(head);
  let s = "";
  while (left >= line.length) {
    s += line;
    left -= line.length;
    if (s.length > 1 << 16) {
      yield enc.encode(s);
      s = "";
    }
  }
  s += " ".repeat(Math.max(0, left));
  yield enc.encode(s + tail);
}

export { getPreset, PRESET_NAMES as presetNames };
export type { ArchiveFile as SnapshotFile };
