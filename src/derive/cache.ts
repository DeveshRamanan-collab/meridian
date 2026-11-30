/**
 * Derived results saved in the vault, so the app opens without re-deriving (PLAN.md 17.1
 * `derived/<snapshot>/`, budget "cold start under 1.2 s" in 26; NOTES.md D9).
 *
 * Layout under the vault root:
 *
 *   derived/<snapshot>/<key>/core.bin     sources, travel zones, sleep, workouts, the day table,
 *                                         and every metric's day and week levels
 *   derived/<snapshot>/<key>/m<k>.bin     metric k's samples, resolution and 5-minute and hour
 *                                         levels, read only when a query needs them
 *
 * `<key>` hashes the derive version and settings, so a settings change or a new derive version
 * misses the cache and nothing stale is ever read. Metric files are written first and the core
 * file last, so a core file means the set is complete.
 *
 * Each file is one bundle: the bytes "MDV1", a little-endian u32 header length, a JSON header,
 * padding to 8 bytes, then typed arrays back to back at 8-byte offsets, so reading them back is
 * a view, not a copy. Everything is rebuildable from the snapshot, so backups skip `derived/`.
 */

import type { SnapshotId } from "../contracts/types";
import type { VaultFs } from "../store/fs";
import { writeAtomic } from "../store/fs";
import { hashString32 } from "../util/hash";
import { DayClock, type ZoneSegment } from "./clock";
import type { MinuteSeries } from "./cumulative";
import { DERIVE_VERSION, metricSourceDays, metricSpan, type Derived, type DerivedMetric, type DeriveSettings, type MetricSpan } from "./derive";
import type { Level } from "./pyramid";
import type { Samples, SkipCounts } from "./samples";
import type { Session } from "./sleep";
import { SourceRegistry, type SourceEntry } from "./sources";
import type { Workout } from "./workouts";

export const CACHE_FORMAT = 3;
const MAGIC = [0x4d, 0x44, 0x56, 0x31]; // "MDV1"

// ───────────────────────────────────────────────────────────── bundles

type Typed = Float64Array | Float32Array | Int32Array | Uint32Array | Uint16Array | Uint8Array;
type TypeCode = "f64" | "f32" | "i32" | "u32" | "u16" | "u8";

const CTORS = {
  f64: Float64Array,
  f32: Float32Array,
  i32: Int32Array,
  u32: Uint32Array,
  u16: Uint16Array,
  u8: Uint8Array,
} as const;

function codeOf(a: Typed): TypeCode {
  if (a instanceof Float64Array) return "f64";
  if (a instanceof Float32Array) return "f32";
  if (a instanceof Int32Array) return "i32";
  if (a instanceof Uint32Array) return "u32";
  if (a instanceof Uint16Array) return "u16";
  return "u8";
}

interface BundleHeader {
  meta: unknown;
  arrays: [name: string, type: TypeCode, offset: number, length: number][];
}

/** JSON that keeps NaN and ±Infinity, which plain JSON turns into null. */
function stringify(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (typeof x === "number" && !Number.isFinite(x) ? { $n: String(x) } : x));
}

function parse(text: string): unknown {
  return JSON.parse(text, (_k, x) => {
    if (x !== null && typeof x === "object" && !Array.isArray(x)) {
      const keys = Object.keys(x);
      if (keys.length === 1 && keys[0] === "$n") return Number((x as { $n: string }).$n);
    }
    return x;
  });
}

const pad8 = (n: number) => (n + 7) & ~7;

export function encodeBundle(meta: unknown, arrays: Record<string, Typed>): Uint8Array {
  const entries: BundleHeader["arrays"] = [];
  let offset = 0;
  for (const [name, a] of Object.entries(arrays)) {
    entries.push([name, codeOf(a), offset, a.length]);
    offset = pad8(offset + a.byteLength);
  }
  const header = new TextEncoder().encode(stringify({ meta, arrays: entries } satisfies BundleHeader));
  const dataStart = pad8(8 + header.length);
  const out = new Uint8Array(dataStart + offset);
  out.set(MAGIC, 0);
  new DataView(out.buffer).setUint32(4, header.length, true);
  out.set(header, 8);
  let k = 0;
  for (const a of Object.values(arrays)) {
    out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), dataStart + entries[k++]![2]);
  }
  return out;
}

export function decodeBundle(bytes: Uint8Array): { meta: unknown; arrays: Map<string, Typed> } {
  if (bytes.length < 8 || MAGIC.some((b, i) => bytes[i] !== b)) throw new Error("Not a Meridian derived-cache file.");
  const headerLen = new DataView(bytes.buffer, bytes.byteOffset, 8).getUint32(4, true);
  if (8 + headerLen > bytes.length) throw new Error("Derived-cache file is cut short.");
  const header = parse(new TextDecoder().decode(bytes.subarray(8, 8 + headerLen))) as BundleHeader;
  const dataStart = pad8(8 + headerLen);
  // Views need the data aligned to 8 bytes in its buffer; copy once if it is not.
  const aligned = (bytes.byteOffset + dataStart) % 8 === 0 ? bytes : bytes.slice();
  const arrays = new Map<string, Typed>();
  for (const [name, type, offset, length] of header.arrays) {
    const C = CTORS[type];
    const start = aligned.byteOffset + dataStart + offset;
    if (dataStart + offset + length * C.BYTES_PER_ELEMENT > aligned.length) throw new Error("Derived-cache file is cut short.");
    arrays.set(name, new C(aligned.buffer as ArrayBuffer, start, length));
  }
  return { meta: header.meta, arrays };
}

// ───────────────────────────────────────────────────────────── paths

/** The cache folder for a snapshot under these settings. */
export function cacheDir(snapshot: SnapshotId, settings: DeriveSettings): string {
  if (!/^[A-Za-z0-9_-]+$/.test(snapshot)) throw new Error(`Bad snapshot id "${snapshot}"`);
  const key = hashString32(`${CACHE_FORMAT}|${DERIVE_VERSION}|${stableJson(settings)}`, 0x5eed).toString(16).padStart(8, "0");
  return `derived/${snapshot}/${key}`;
}

function stableJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
    .join(",")}}`;
}

// ───────────────────────────────────────────────────────────── levels

const LEVEL_FIELDS = ["key", "start", "count", "sum", "sumsq", "min", "max", "last", "coverage"] as const;

function putLevel(arrays: Record<string, Typed>, prefix: string, l: Level): { step: number; n: number } {
  for (const f of LEVEL_FIELDS) arrays[`${prefix}.${f}`] = l[f].subarray(0, l.n);
  return { step: l.step, n: l.n };
}

function getLevel(arrays: Map<string, Typed>, prefix: string, m: { step: number; n: number }): Level {
  const a = (f: string) => arrays.get(`${prefix}.${f}`)!;
  return {
    step: m.step as Level["step"],
    n: m.n,
    key: a("key") as Int32Array,
    start: a("start") as Float64Array,
    count: a("count") as Uint32Array,
    sum: a("sum") as Float64Array,
    sumsq: a("sumsq") as Float64Array,
    min: a("min") as Float64Array,
    max: a("max") as Float64Array,
    last: a("last") as Float64Array,
    coverage: a("coverage") as Float32Array,
  };
}

function emptyLevel(step: number): Level {
  return {
    step: step as Level["step"],
    n: 0,
    key: new Int32Array(0),
    start: new Float64Array(0),
    count: new Uint32Array(0),
    sum: new Float64Array(0),
    sumsq: new Float64Array(0),
    min: new Float64Array(0),
    max: new Float64Array(0),
    last: new Float64Array(0),
    coverage: new Float32Array(0),
  };
}

// ───────────────────────────────────────────────────────────── write

interface CoreMetricMeta {
  def: Samples["def"];
  skipped: SkipCounts;
  n: number;
  /** When the samples begin and end and who recorded them, so the registry needs no detail. */
  span: MetricSpan;
  levels: { step: number; n: number }[];
}

interface CoreMeta {
  format: number;
  version: string;
  snapshot: SnapshotId;
  settings: DeriveSettings;
  sources: SourceEntry[];
  zones: ZoneSegment[];
  clockSegments: ZoneSegment[];
  sleep: Session[];
  workouts: Workout[];
  days: { snapshot: SnapshotId; dates: string[]; info: Derived["days"]["info"]; columns: string[] };
  metrics: CoreMetricMeta[];
  timings: Record<string, number>;
}

interface MetricMeta {
  id: string;
  n: number;
  values: string[];
  minutes: { n: number; lanes: number[]; dropped: number } | null;
  hasKept: boolean;
  levels: { step: number; n: number }[];
}

/** Writes every file of `d`'s cache: the metric files first, then the core file. */
export async function writeDerivedCache(fs: VaultFs, d: Derived): Promise<{ files: number; bytes: number }> {
  const dir = cacheDir(d.snapshot, d.settings);
  let bytes = 0;
  const metrics = [...d.metrics.values()];
  for (let k = 0; k < metrics.length; k++) {
    const m = metrics[k]!;
    if (m.partial) throw new Error("Cannot cache a metric whose detail was not loaded.");
    const s = m.samples;
    const arrays: Record<string, Typed> = {
      t0: s.t0.subarray(0, s.n),
      t1: s.t1.subarray(0, s.n),
      v: s.v.subarray(0, s.n),
      src: s.src.subarray(0, s.n),
      cat: s.cat.subarray(0, s.n),
    };
    if (m.kept) arrays.kept = m.kept;
    if (m.minutes) {
      arrays["min.minute"] = m.minutes.minute;
      arrays["min.value"] = m.minutes.value;
      arrays["min.winner"] = m.minutes.winner;
      arrays["min.present"] = m.minutes.present;
    }
    const meta: MetricMeta = {
      id: m.def.id,
      n: s.n,
      values: s.values,
      minutes: m.minutes ? { n: m.minutes.n, lanes: Array.from(m.minutes.lanes), dropped: m.minutes.dropped } : null,
      hasKept: m.kept !== null,
      levels: [putLevel(arrays, "L0", m.levels[0]!), putLevel(arrays, "L1", m.levels[1]!)],
    };
    const file = encodeBundle(meta, arrays);
    bytes += file.length;
    await writeAtomic(fs, `${dir}/m${k}.bin`, file);
  }
  const arrays: Record<string, Typed> = {};
  const columns = Object.keys(d.days.columns);
  for (const id of columns) arrays[`day.${id}`] = d.days.columns[id]!;
  metrics.forEach((m, k) => {
    const sd = metricSourceDays(d, m);
    arrays[`m${k}.sd.day`] = sd.day;
    arrays[`m${k}.sd.src`] = sd.src;
    arrays[`m${k}.sd.n`] = sd.n;
  });
  const core: CoreMeta = {
    format: CACHE_FORMAT,
    version: d.version,
    snapshot: d.snapshot,
    settings: d.settings,
    sources: d.sources.list,
    zones: d.zones,
    clockSegments: d.clock.segments,
    sleep: d.sleep,
    workouts: d.workouts,
    days: { snapshot: d.days.snapshot, dates: d.days.dates, info: d.days.info, columns },
    metrics: metrics.map((m, k) => ({
      def: m.def,
      skipped: m.skipped,
      n: m.samples.n,
      span: metricSpan(m),
      levels: [putLevel(arrays, `m${k}.L2`, m.levels[2]!), putLevel(arrays, `m${k}.L3`, m.levels[3]!)],
    })),
    timings: d.timings,
  };
  const file = encodeBundle(core, arrays);
  bytes += file.length;
  await writeAtomic(fs, `${dir}/core.bin`, file);
  return { files: metrics.length + 1, bytes };
}

// ───────────────────────────────────────────────────────────── read

/**
 * Opens the cache for `snapshot` under `settings`, or null when there is none. Metrics come back
 * with their day and week levels only (`partial`); `loadMetricDetail` reads the rest.
 */
export async function readDerivedCache(fs: VaultFs, snapshot: SnapshotId, settings: DeriveSettings): Promise<Derived | null> {
  const dir = cacheDir(snapshot, settings);
  const bytes = await fs.readFile(`${dir}/core.bin`);
  if (bytes === null) return null;
  const { meta, arrays } = decodeBundle(bytes);
  const core = meta as CoreMeta;
  if (core.format !== CACHE_FORMAT || core.version !== DERIVE_VERSION || core.snapshot !== snapshot) return null;
  const columns: Record<string, Float64Array> = {};
  for (const id of core.days.columns) columns[id] = arrays.get(`day.${id}`) as Float64Array;
  const metrics = new Map<string, DerivedMetric>();
  core.metrics.forEach((cm, k) => {
    const samples: Samples = {
      def: cm.def,
      n: 0,
      t0: new Float64Array(0),
      t1: new Float64Array(0),
      v: new Float64Array(0),
      src: new Uint16Array(0),
      cat: new Uint16Array(0),
      values: [],
    };
    metrics.set(cm.def.id, {
      def: cm.def,
      samples,
      kept: null,
      minutes: null,
      levels: [emptyLevel(300), emptyLevel(3600), getLevel(arrays, `m${k}.L2`, cm.levels[0]!), getLevel(arrays, `m${k}.L3`, cm.levels[1]!)],
      skipped: cm.skipped,
      partial: {
        dir,
        index: k,
        n: cm.n,
        ...cm.span,
        sourceDays: { day: arrays.get(`m${k}.sd.day`) as Int32Array, src: arrays.get(`m${k}.sd.src`) as Uint16Array, n: arrays.get(`m${k}.sd.n`) as Uint32Array },
      },
    });
  });
  return {
    version: core.version,
    snapshot: core.snapshot,
    settings: core.settings,
    sources: new SourceRegistry(core.sources),
    metrics,
    sleep: core.sleep,
    workouts: core.workouts,
    days: { snapshot: core.days.snapshot, dates: core.days.dates, info: core.days.info, columns },
    zones: core.zones,
    clock: new DayClock(core.settings.zone, core.clockSegments),
    timings: core.timings,
  };
}

/** Reads the samples, resolution and fine levels of each listed metric not yet loaded. */
export async function loadMetricDetail(fs: VaultFs, d: Derived, ids: Iterable<string>): Promise<void> {
  for (const id of ids) {
    const m = d.metrics.get(id);
    if (!m || !m.partial) continue;
    const bytes = await fs.readFile(`${m.partial.dir}/m${m.partial.index}.bin`);
    if (bytes === null) throw new Error(`The derived cache is missing the file for "${id}".`);
    const { meta, arrays } = decodeBundle(bytes);
    const mm = meta as MetricMeta;
    if (mm.id !== id || mm.n !== m.partial.n) throw new Error(`The derived cache file for "${id}" does not match its index.`);
    const a = <T extends Typed>(name: string) => arrays.get(name) as T;
    m.samples = { def: m.def, n: mm.n, t0: a("t0"), t1: a("t1"), v: a("v"), src: a("src"), cat: a("cat"), values: mm.values };
    m.kept = mm.hasKept ? a<Uint8Array>("kept") : null;
    m.minutes = mm.minutes
      ? ({
          n: mm.minutes.n,
          minute: a("min.minute"),
          value: a("min.value"),
          winner: a("min.winner"),
          present: a("min.present"),
          lanes: Uint16Array.from(mm.minutes.lanes),
          dropped: mm.minutes.dropped,
        } as MinuteSeries)
      : null;
    m.levels[0] = getLevel(arrays, "L0", mm.levels[0]!);
    m.levels[1] = getLevel(arrays, "L1", mm.levels[1]!);
    delete m.partial;
  }
}

/**
 * Drops every cache except the current settings' cache of each snapshot in `keep` (normally the
 * published snapshot and the one being viewed). Returns the folders removed.
 */
export async function pruneDerivedCaches(fs: VaultFs, keep: { snapshot: SnapshotId; settings: DeriveSettings }[]): Promise<string[]> {
  const wanted = new Set(keep.map((k) => cacheDir(k.snapshot, k.settings)));
  const removed: string[] = [];
  for (const snap of await fs.list("derived")) {
    const keys = await fs.list(`derived/${snap}`);
    const kept = keys.filter((k) => wanted.has(`derived/${snap}/${k}`));
    if (kept.length === 0) {
      await fs.remove(`derived/${snap}`);
      removed.push(`derived/${snap}`);
      continue;
    }
    for (const k of keys) {
      if (kept.includes(k)) continue;
      await fs.remove(`derived/${snap}/${k}`);
      removed.push(`derived/${snap}/${k}`);
    }
  }
  return removed;
}
