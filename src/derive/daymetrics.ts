/**
 * Day-table columns served as metrics (NOTES D18).
 *
 * Time asleep, sleep onset, overnight HRV and the other once-a-night or once-a-day values are
 * worked out per local day into the day table; they have no samples of their own, so the raw
 * pyramid cannot serve them. Listed here, they appear in `query.metrics()` with day and week
 * steps only, and `series` and `baselineBand` read them from the day table: a day bin holds the
 * day's value, a week bin the days' count, sum, lowest, highest and latest value. The kind says
 * how a chart draws them: nightly durations and workout minutes add up (bars of totals), the
 * rest are once-a-day readings (a line through each bin's mean).
 */
import type { MetricInfo, MetricKind, SeriesSlice } from "../contracts/types";
import { parseIsoDate, weekStartOf } from "../util/tz";
import { betterDirection } from "./catalog";
import { metricInfo, type Derived } from "./derive";
import { sliceLevel, type Level } from "./pyramid";

interface DayMetricDef {
  kind: MetricKind;
  /** The raw metric whose sources and Apple types this column is worked out from. */
  from: string | null;
  displayUnits: string[];
  accuracyNote?: string;
}

const STAGES = "Sleep stages are watch estimates.";

export const DAY_METRICS: Record<string, DayMetricDef> = {
  "sleep.asleep": { kind: "interval", from: "sleep", displayUnits: ["h min"] },
  "sleep.inbed": { kind: "interval", from: "sleep", displayUnits: ["h min"] },
  "sleep.core": { kind: "interval", from: "sleep", displayUnits: ["h min"], accuracyNote: STAGES },
  "sleep.deep": { kind: "interval", from: "sleep", displayUnits: ["h min"], accuracyNote: STAGES },
  "sleep.rem": { kind: "interval", from: "sleep", displayUnits: ["h min"], accuracyNote: STAGES },
  "sleep.awake": { kind: "interval", from: "sleep", displayUnits: ["h min"] },
  "sleep.onset": { kind: "derived", from: "sleep", displayUnits: ["clock"] },
  "sleep.wake": { kind: "derived", from: "sleep", displayUnits: ["clock"] },
  "sleep.efficiency": { kind: "derived", from: "sleep", displayUnits: ["%"] },
  "hrv.night": { kind: "derived", from: "hrv.sdnn", displayUnits: ["ms"] },
  "hr.sleep": { kind: "derived", from: "hr", displayUnits: ["bpm"] },
  "resp.night": { kind: "derived", from: "resp", displayUnits: ["breaths/min"] },
  "spo2.night": { kind: "derived", from: "spo2", displayUnits: ["%"] },
  "workout.min": { kind: "cumulative", from: null, displayUnits: ["min"] },
  "workout.count": { kind: "cumulative", from: null, displayUnits: ["workouts"] },
};

export const DAY_STEPS = [86400, 604800] as const;

/** The day-table columns this snapshot serves as metrics: listed above, present, and not raw metrics already. */
export function dayMetricIds(d: Derived): string[] {
  return Object.keys(DAY_METRICS).filter((id) => d.days.columns[id] && !d.metrics.has(id) && d.days.info.some((c) => c.id === id));
}

export function isDayMetric(d: Derived, id: string): boolean {
  return !!DAY_METRICS[id] && !!d.days.columns[id] && !d.metrics.has(id);
}

/** The column's days with a value, as day numbers and values, in date order. */
function valuesOf(d: Derived, id: string): { day: number[]; value: number[] } {
  const col = d.days.columns[id]!;
  const day: number[] = [];
  const value: number[] = [];
  for (let i = 0; i < d.days.dates.length; i++) {
    const v = col[i]!;
    if (Number.isFinite(v)) {
      day.push(parseIsoDate(d.days.dates[i]!));
      value.push(v);
    }
  }
  return { day, value };
}

export function dayMetricInfo(d: Derived, id: string): MetricInfo {
  const def = DAY_METRICS[id]!;
  const col = d.days.info.find((c) => c.id === id)!;
  const { day } = valuesOf(d, id);
  const backing = def.from ? d.metrics.get(def.from) : undefined;
  const end = d.days.dates.length ? parseIsoDate(d.days.dates[d.days.dates.length - 1]!) : NaN;
  const covered = day.filter((k) => k > end - 90 && k <= end).length;
  const sources = def.from ? (metricInfo(d, def.from)?.sources ?? []) : [];
  const info: MetricInfo = {
    id,
    label: col.label,
    family: col.family,
    kind: def.kind,
    unit: col.unit,
    displayUnits: [...def.displayUnits],
    maturity: col.maturity,
    appleTypes: backing ? [...backing.def.appleTypes] : [],
    first: day.length ? d.clock.dayStart(day[0]!) : null,
    last: day.length ? d.clock.dayStart(day[day.length - 1]! + 1) : null,
    sources,
    coverage90: Math.min(1, covered / 90),
    resolutions: [...DAY_STEPS],
  };
  if (def.accuracyNote) info.accuracyNote = def.accuracyNote;
  const better = betterDirection(id);
  if (better) info.better = better;
  return info;
}

/** A level of day or week bins from the column's values. */
function levelOf(d: Derived, id: string, step: 86400 | 604800): Level {
  const { day, value } = valuesOf(d, id);
  const fw = d.settings.firstWeekday;
  const keyOf = (k: number) => (step === 86400 ? k : weekStartOf(k, fw));
  const keys: number[] = [];
  for (const k of day) if (keys[keys.length - 1] !== keyOf(k)) keys.push(keyOf(k));
  const n = keys.length;
  const lv: Level = {
    step,
    n,
    key: Int32Array.from(keys),
    start: Float64Array.from(keys, (k) => d.clock.dayStart(k)),
    count: new Uint32Array(n),
    sum: new Float64Array(n),
    sumsq: new Float64Array(n),
    min: new Float64Array(n).fill(Infinity),
    max: new Float64Array(n).fill(-Infinity),
    last: new Float64Array(n),
    coverage: new Float32Array(n),
  };
  let b = 0;
  for (let i = 0; i < day.length; i++) {
    while (keys[b] !== keyOf(day[i]!)) b++;
    const v = value[i]!;
    lv.count[b]!++;
    lv.sum[b] += v;
    lv.sumsq[b] += v * v;
    if (v < lv.min[b]!) lv.min[b] = v;
    if (v > lv.max[b]!) lv.max[b] = v;
    lv.last[b] = v;
  }
  for (let i = 0; i < n; i++) lv.coverage[i] = step === 86400 ? 1 : Math.min(1, lv.count[i]! / 7);
  return lv;
}

/** Day or week bins over `range`; a step finer than a day is refused by the caller. */
export function daySeries(d: Derived, q: { metric: string; range: { start: number; end: number }; step?: number; targetBins?: number }): SeriesSlice {
  const span = q.range.end - q.range.start;
  const step: 86400 | 604800 = q.step === 604800 || (q.step === undefined && span / 604800 >= (q.targetBins ?? 600)) ? 604800 : 86400;
  const col = d.days.info.find((c) => c.id === q.metric)!;
  const s = sliceLevel(levelOf(d, q.metric, step), q.range.start, q.range.end, { zone: d.settings.zone, clock: d.clock, firstWeekday: d.settings.firstWeekday });
  return { metric: q.metric, snapshot: d.snapshot, unit: col.unit, maturity: col.maturity, t0: s.t0, step, count: s.count, sum: s.sum, min: s.min, max: s.max, last: s.last, coverage: s.coverage, starts: s.starts };
}
