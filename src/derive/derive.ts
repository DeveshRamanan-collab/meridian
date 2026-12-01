/**
 * The derive pipeline: from one snapshot's records to resolved series, levels, sleep sessions,
 * workouts and the day table (PLAN.md 16.7, 17.3, 17.4, 18).
 *
 * `deriveSnapshot` reads a snapshot from the vault one record type at a time, so only the compact
 * samples stay in memory; `deriveFromScan` does the same from a scan result (tests and tools).
 * Both run the same steps. Everything here is plain TypeScript with no DOM, so it runs in a
 * worker and under Node.
 */

import type { MetricId, MetricInfo, SnapshotId, SourceId } from "../contracts/types";
import { hashElement } from "../ingest/identity";
import type { GenericElement, RecordTable } from "../ingest/model";
import type { ScanResult } from "../ingest/scanner";
import { parseKey } from "../store/manifest";
import type { Vault } from "../store/vault";
import { parseIsoDate } from "../util/tz";
import { DayClock, zoneSegments, type ZoneObservation, type ZoneSegment } from "./clock";
import { keptRecords, resolveCumulative, type MinuteSeries } from "./cumulative";
import { buildDayTable } from "./days";
import { resolveDiscrete } from "./discrete";
import { buildLevels, type Level } from "./pyramid";
import { SampleCollector, type Samples, type SkipCounts } from "./samples";
import { buildSleep, DEFAULT_SLEEP_RULES, type Session } from "./sleep";
import { SourceCollector, type SourceRegistry } from "./sources";
import { mergeWorkouts, parseWorkout, type Workout } from "./workouts";
import type { DayTable } from "../contracts/types";

export const DERIVE_VERSION = "derive-4";

export interface DeriveSettings {
  zone: string;
  /** Monday = 0 … Sunday = 6. */
  firstWeekday: number;
  sleepDateRule: "wake_date" | "start_date";
  napEarliestMin: number;
  napLatestMin: number;
  napMaxHours: number;
  sourcePriority: SourceId[];
  /**
   * Days follow the zone you were in, from the time-zone stamps on sleep and workouts (NOTES.md
   * D5). Off: every day is a day in the display zone.
   */
  followTravel: boolean;
}

export const DEFAULT_DERIVE_SETTINGS: DeriveSettings = {
  zone: "Australia/Sydney",
  firstWeekday: 0,
  sleepDateRule: DEFAULT_SLEEP_RULES.dateRule,
  napEarliestMin: DEFAULT_SLEEP_RULES.napEarliestMin,
  napLatestMin: DEFAULT_SLEEP_RULES.napLatestMin,
  napMaxHours: DEFAULT_SLEEP_RULES.napMaxHours,
  sourcePriority: [],
  followTravel: true,
};

export interface DerivedMetric {
  def: Samples["def"];
  samples: Samples;
  /** Discrete metrics: 1 where the sample won source resolution. */
  kept: Uint8Array | null;
  /** Cumulative metrics: the resolved one-minute series. */
  minutes: MinuteSeries | null;
  /** 5-minute, hour, day and week levels. */
  levels: Level[];
  skipped: SkipCounts;
  /**
   * Set on a metric read from the derived cache whose samples, resolution and 5-minute and
   * hour levels are not loaded yet (src/derive/cache.ts `loadMetricDetail`).
   */
  partial?: { dir: string; index: number; n: number; sourceDays: SourceDays } & MetricSpan;
}

/** When a metric's samples begin and end, and which sources recorded it (indices). */
export interface MetricSpan {
  first: number | null;
  last: number | null;
  src: number[];
}

/**
 * How many of a metric's records each source contributed on each local day, as parallel arrays
 * sorted by day then source: the counts behind a receipt's source list (NOTES V3). Records that
 * lost source resolution are not counted; sleep and end-anchored measures count on the day they
 * end, others on the day of their midpoint.
 */
export interface SourceDays {
  day: Int32Array;
  src: Uint16Array;
  n: Uint32Array;
}

const sourceDaysMemo = new WeakMap<DerivedMetric, SourceDays>();

/** A metric's per-day source counts, from its samples, or from the cache when they are not loaded. */
export function metricSourceDays(d: Derived, m: DerivedMetric): SourceDays {
  if (m.partial) return m.partial.sourceDays;
  const hit = sourceDaysMemo.get(m);
  if (hit) return hit;
  const s = m.samples;
  const atEnd = m.def.anchor === "end" || m.def.id === "sleep";
  const counts = new Map<number, number>(); // day * 65536 + src
  for (let i = 0; i < s.n; i++) {
    if (m.kept && !m.kept[i]) continue;
    const day = d.clock.day(atEnd ? s.t1[i]! : (s.t0[i]! + s.t1[i]!) / 2);
    const key = day * 65536 + s.src[i]!;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const keys = [...counts.keys()].sort((a, b) => a - b);
  const out: SourceDays = { day: new Int32Array(keys.length), src: new Uint16Array(keys.length), n: new Uint32Array(keys.length) };
  keys.forEach((k, i) => {
    out.day[i] = Math.floor(k / 65536);
    out.src[i] = k - out.day[i]! * 65536;
    out.n[i] = counts.get(k)!;
  });
  sourceDaysMemo.set(m, out);
  return out;
}

/** The span of a metric, from its samples, or from the cache's summary when they are not loaded. */
export function metricSpan(m: DerivedMetric): MetricSpan {
  if (m.partial) return { first: m.partial.first, last: m.partial.last, src: m.partial.src };
  const s = m.samples;
  let last = -Infinity;
  for (let i = 0; i < s.n; i++) last = Math.max(last, s.t1[i]!);
  return { first: s.n ? s.t0[0]! : null, last: s.n ? last : null, src: [...new Set(s.src.subarray(0, s.n))] };
}

export interface Derived {
  version: string;
  snapshot: SnapshotId;
  settings: DeriveSettings;
  sources: SourceRegistry;
  metrics: Map<MetricId, DerivedMetric>;
  sleep: Session[];
  workouts: Workout[];
  days: DayTable;
  /** Where you were: zone segments away from the display zone (travel, X14). */
  zones: ZoneSegment[];
  clock: DayClock;
  /** Milliseconds per step, for budgets (PLAN.md 26). */
  timings: Record<string, number>;
}

/** Derives everything from a vault snapshot, loading one record type at a time. */
export async function deriveSnapshot(vault: Vault, snapshot: SnapshotId, settings: DeriveSettings = DEFAULT_DERIVE_SETTINGS): Promise<Derived> {
  const t0 = performance.now();
  const manifest = await vault.manifest(snapshot);
  const sources = new SourceCollector();
  const collector = new SampleCollector(sources);
  const elements: GenericElement[] = [];
  const keys = Object.keys(manifest.buckets).sort();
  for (const key of keys) {
    const ref = manifest.buckets[key]!;
    const parsed = parseKey(key);
    if (parsed.kind === "records") {
      const { table } = await vault.readRecordBucket(ref);
      collector.addTable(table);
    } else if (parsed.type === "Workout") {
      const { nodes } = await vault.readElementBucket(ref);
      for (const node of nodes) elements.push({ node, tag: "Workout", subtype: "", start: NaN, month: parsed.month, hash: hashElement(node) });
    }
  }
  const loadMs = performance.now() - t0;
  const d = finish(snapshot, collector, sources, elements, settings, manifest.exportDate, manifest.exportOffsetMinutes);
  d.timings.load = loadMs;
  return d;
}

/** Derives everything from a scan (tests, tools and the browser fallback). */
export function deriveFromScan(scan: ScanResult, snapshot: SnapshotId, settings: DeriveSettings = DEFAULT_DERIVE_SETTINGS): Derived {
  return deriveFromTables([scan.records], scan.elements, snapshot, settings, scan.header.exportDate, scan.header.exportOffsetMinutes);
}

export function deriveFromTables(
  tables: RecordTable[],
  elements: GenericElement[],
  snapshot: SnapshotId,
  settings: DeriveSettings = DEFAULT_DERIVE_SETTINGS,
  exportDate = NaN,
  exportOffsetMinutes = NaN,
): Derived {
  const t0 = performance.now();
  const sources = new SourceCollector();
  const collector = new SampleCollector(sources);
  for (const t of tables) collector.addTable(t);
  const d = finish(
    snapshot,
    collector,
    sources,
    elements.filter((e) => e.tag === "Workout"),
    settings,
    exportDate,
    exportOffsetMinutes,
  );
  d.timings.load = performance.now() - t0 - (d.timings.total ?? 0);
  return d;
}

function finish(
  snapshot: SnapshotId,
  collector: SampleCollector,
  sourceCollector: SourceCollector,
  workoutElements: GenericElement[],
  settings: DeriveSettings,
  exportDate: number,
  exportOffsetMinutes = NaN,
): Derived {
  const timings: Record<string, number> = {};
  let mark = performance.now();
  const lap = (name: string) => {
    const now = performance.now();
    timings[name] = (timings[name] ?? 0) + now - mark;
    mark = now;
  };
  const start = mark;

  const samples = collector.finish();
  lap("sort");

  // Workout sources join the registry before it freezes.
  const parsedWorkouts: Workout[] = [];
  workoutElements.forEach((e, k) => {
    const w = parseWorkout(e, k);
    if (!w) return;
    w.src = sourceCollector.indexOf(w.sourceName);
    parsedWorkouts.push(w);
  });
  const sources = sourceCollector.freeze(settings.sourcePriority);
  const rank = sources.rank;
  lap("sources");

  const observations: ZoneObservation[] = settings.followTravel ? [...collector.zones] : [];
  if (settings.followTravel) for (const w of parsedWorkouts) if (w.zone) observations.push({ start: w.start, end: w.end, zone: w.zone });
  const zones = zoneSegments(settings.zone, observations, { at: exportDate, offsetMinutes: exportOffsetMinutes });
  const clock = new DayClock(settings.zone, zones);
  lap("zones");

  const levelOpts = { zone: settings.zone, clock, firstWeekday: settings.firstWeekday };
  const metrics = new Map<MetricId, DerivedMetric>();
  let firstT = Infinity;
  let lastT = -Infinity;
  for (const [id, s] of samples) {
    const skipped = collector.skipped.get(id) ?? { textValue: 0, unknownUnit: 0, badTimes: 0 };
    const def = s.def;
    if (s.n > 0) {
      firstT = Math.min(firstT, s.t0[0]!);
      lastT = Math.max(lastT, s.t1[s.n - 1]!, s.t0[s.n - 1]!);
    }
    if (def.kind === "cumulative") {
      const kept = keptRecords(s, rank);
      const minutes = resolveCumulative(s, rank, kept);
      lap("cumulative");
      const t = new Float64Array(minutes.n);
      for (let i = 0; i < minutes.n; i++) t[i] = minutes.minute[i]! * 60;
      const levels = buildLevels(t, minutes.value, minutes.n, levelOpts);
      lap("levels");
      metrics.set(id, { def, samples: s, kept, minutes, levels, skipped });
    } else if (def.kind === "discrete") {
      const kept = resolveDiscrete(s, rank);
      lap("discrete");
      const { t, v, n } = keptPoints(s, kept);
      const levels = buildLevels(t, v, n, levelOpts);
      lap("levels");
      metrics.set(id, { def, samples: s, kept, minutes: null, levels, skipped });
    } else {
      // Category and interval types: count per bin at the sample's start.
      const t = Float64Array.from(s.t0);
      const v = new Float64Array(s.n).fill(1);
      const levels = buildLevels(t, v, s.n, levelOpts);
      lap("levels");
      metrics.set(id, { def, samples: s, kept: null, minutes: null, levels, skipped });
    }
  }

  const sleepSamples = samples.get("sleep");
  const sleep = sleepSamples
    ? buildSleep(sleepSamples, rank, {
        zone: settings.zone,
        clock,
        dateRule: settings.sleepDateRule,
        napEarliestMin: settings.napEarliestMin,
        napLatestMin: settings.napLatestMin,
        napMaxHours: settings.napMaxHours,
        joinGapMin: DEFAULT_SLEEP_RULES.joinGapMin,
      })
    : [];
  lap("sleep");
  const workouts = mergeWorkouts(parsedWorkouts, rank);
  lap("workouts");

  let lastDay = lastT === -Infinity ? 0 : clock.day(lastT);
  if (exportDate === exportDate) lastDay = Math.min(lastDay, clock.day(exportDate));
  const firstDay = firstT === Infinity ? 0 : clock.day(firstT);
  const days = buildDayTable({
    snapshot,
    zone: settings.zone,
    clock,
    firstDay,
    lastDay: Math.max(firstDay - 1, lastDay),
    metrics,
    sleep,
    workouts,
    sources,
  });
  lap("days");
  timings.total = performance.now() - start;
  return {
    version: DERIVE_VERSION,
    snapshot,
    settings,
    sources,
    metrics,
    sleep,
    workouts,
    days,
    zones: zones.filter((z) => z.zone !== settings.zone),
    clock,
    timings,
  };
}

/** Kept samples as points at their anchor time, sorted by that time. */
function keptPoints(s: Samples, kept: Uint8Array): { t: Float64Array; v: Float64Array; n: number } {
  const idx: number[] = [];
  const at = new Float64Array(s.n);
  for (let i = 0; i < s.n; i++) {
    if (!kept[i]) continue;
    at[i] = s.def.anchor === "end" ? s.t1[i]! : (s.t0[i]! + s.t1[i]!) / 2;
    idx.push(i);
  }
  idx.sort((a, b) => at[a]! - at[b]!);
  const n = idx.length;
  const t = new Float64Array(n);
  const v = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    t[k] = at[idx[k]!]!;
    v[k] = s.v[idx[k]!]!;
  }
  return { t, v, n };
}

/** The registry entry for a metric, in the contract's shape. */
export function metricInfo(d: Derived, id: MetricId): MetricInfo | null {
  const m = d.metrics.get(id);
  if (!m) return null;
  const span = metricSpan(m);
  const srcs = span.src.map((i) => d.sources.byIndex(i)).sort((a, b) => a.priority - b.priority);
  // Share of the last 90 days of the snapshot with any sample of this metric.
  const day = m.levels[2]!;
  const end = d.days.dates.length ? parseIsoDate(d.days.dates[d.days.dates.length - 1]!) : NaN;
  let covered = 0;
  for (let i = 0; i < day.n; i++) if (day.key[i]! > end - 90 && day.key[i]! <= end && day.count[i]! > 0) covered++;
  const info: MetricInfo = {
    id,
    label: m.def.label,
    family: m.def.family,
    kind: m.def.kind,
    unit: m.def.unit,
    displayUnits: m.def.displayUnits,
    maturity: m.def.maturity,
    appleTypes: m.def.appleTypes,
    first: span.first,
    last: span.last,
    sources: srcs.map((e) => e.id),
    coverage90: Math.min(1, covered / 90),
    resolutions: m.def.kind === "cumulative" ? [60, 300, 3600, 86400, 604800] : [300, 3600, 86400, 604800],
  };
  if (m.def.accuracyNote) info.accuracyNote = m.def.accuracyNote;
  if (m.def.better) info.better = m.def.better;
  return info;
}
