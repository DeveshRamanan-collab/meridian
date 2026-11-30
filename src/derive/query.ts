/**
 * Reads over derived data in the contract's shapes (PLAN.md 17.6; `QueryClient` in
 * src/contracts/clients.ts): series at the right level, raw points, day-table slices, events,
 * sleep sessions, nights, workouts, coverage maps and the duplicate-resolution inspector.
 *
 * Every function is pure over a `Derived`, so the real core can run them in its worker and tests
 * can call them directly. None of them computes statistics; they select, slice and reshape.
 */

import type {
  CoverageMap,
  DayEvent,
  DayEventKind,
  DayTable,
  IsoDate,
  MetricId,
  NightDetail,
  RawPoints,
  SeriesSlice,
  SleepInterval,
  SleepSession,
  SourceId,
  TimeRange,
  WorkoutDetail,
  WorkoutSummary,
} from "../contracts/types";
import { parseIsoDate } from "../util/tz";
import { replayRange, resolveCumulative, samplesOverlapping } from "./cumulative";
import type { Derived, DerivedMetric } from "./derive";
import { DISCRETE_WINDOW_S, resolveDiscrete } from "./discrete";
import { sliceLevel, type Level } from "./pyramid";
import { sessionIds, type Session } from "./sleep";
import type { Workout } from "./workouts";

export class QueryError extends Error {
  constructor(
    readonly code: "not_found" | "bad_request" | "not_loaded",
    message: string,
  ) {
    super(message);
  }
}

function metric(d: Derived, id: MetricId): DerivedMetric {
  const m = d.metrics.get(id);
  if (!m) throw new QueryError("not_found", `No metric "${id}" in this snapshot.`);
  return m;
}

/** A metric whose samples and fine levels must be in memory; see `detailNeeded`. */
function detailed(d: Derived, id: MetricId): DerivedMetric {
  const m = metric(d, id);
  if (m.partial) throw new QueryError("not_loaded", `"${id}" was read from the cache without its detail; load it first.`);
  return m;
}

/**
 * The metrics whose detail (samples, resolution, 5-minute and hour levels) a query reads. A
 * snapshot opened from the derived cache has only day and week levels in memory; the caller loads
 * these first (`loadMetricDetail`), so each query stays synchronous.
 */
export function detailNeeded(call: string, q: Record<string, unknown> | undefined): MetricId[] {
  const id = q?.metric as MetricId | undefined;
  switch (call) {
    case "series": {
      const range = q!.range as { start: number; end: number };
      const step = (q!.step as number | undefined) ?? chooseStep(range.end - range.start, (q!.targetBins as number | undefined) ?? 600, true);
      return step < 86400 && id ? [id] : [];
    }
    case "raw":
    case "coverage":
    case "resolution":
      return id ? [id] : [];
    case "workout":
      return ["hr"];
    case "events": {
      const kinds = q?.kinds as DayEventKind[] | undefined;
      return CATEGORY_EVENTS.filter((c) => !kinds || kinds.includes(c.kind)).map((c) => c.metric);
    }
    default:
      return [];
  }
}

const LEVEL_INDEX: Record<number, number> = { 300: 0, 3600: 1, 86400: 2, 604800: 3 };

/** The coarsest step that still gives at least `targetBins` bins over `span` seconds. */
export type Step = 60 | 300 | 3600 | 86400 | 604800;

export function chooseStep(span: number, targetBins: number, cumulative: boolean): Step {
  const steps: Step[] = cumulative ? [604800, 86400, 3600, 300, 60] : [604800, 86400, 3600, 300];
  for (const s of steps) if (span / s >= targetBins) return s;
  return steps[steps.length - 1]!;
}

// ───────────────────────────────────────────────────────────── series

export function series(
  d: Derived,
  q: { metric: MetricId; range: { start: number; end: number }; targetBins?: number; step?: 60 | 300 | 3600 | 86400 | 604800 },
): SeriesSlice {
  let m = metric(d, q.metric);
  if (!(q.range.end > q.range.start)) throw new QueryError("bad_request", "The range must end after it starts.");
  const cumulative = m.def.kind === "cumulative";
  const step = q.step ?? chooseStep(q.range.end - q.range.start, q.targetBins ?? 600, cumulative);
  if (step < 86400) m = detailed(d, q.metric);
  const base = { metric: q.metric, snapshot: d.snapshot, unit: m.def.unit, maturity: m.def.maturity };
  if (step === 60) {
    if (!m.minutes) throw new QueryError("bad_request", `"${q.metric}" has no one-minute level.`);
    const m0 = Math.floor(q.range.start / 60);
    const m1 = Math.ceil(q.range.end / 60);
    const n = m1 - m0;
    const out: SeriesSlice = {
      ...base,
      t0: m0 * 60,
      step: 60,
      count: new Uint32Array(n),
      sum: new Float64Array(n).fill(NaN),
      min: new Float64Array(n).fill(NaN),
      max: new Float64Array(n).fill(NaN),
      last: new Float64Array(n).fill(NaN),
      coverage: new Float32Array(n),
      starts: new Float64Array(n),
    };
    for (let b = 0; b < n; b++) out.starts![b] = (m0 + b) * 60;
    const ms = m.minutes;
    for (let i = lowerBoundI(ms.minute, ms.n, m0); i < ms.n && ms.minute[i]! < m1; i++) {
      const b = ms.minute[i]! - m0;
      const v = ms.value[i]!;
      out.count[b] = 1;
      out.sum[b] = v;
      out.min[b] = v;
      out.max[b] = v;
      out.last[b] = v;
      out.coverage[b] = 1;
    }
    return out;
  }
  const level = m.levels[LEVEL_INDEX[step]!]!;
  const s = sliceLevel(level, q.range.start, q.range.end, { zone: d.settings.zone, clock: d.clock, firstWeekday: d.settings.firstWeekday });
  return { ...base, t0: s.t0, step, count: s.count, sum: s.sum, min: s.min, max: s.max, last: s.last, coverage: s.coverage, starts: s.starts };
}

// ───────────────────────────────────────────────────────────── raw points

const RAW_PAGE = 50_000;

export function raw(d: Derived, q: { metric: MetricId; range: TimeRange; resolved?: boolean; cursor?: string }): RawPoints {
  const m = detailed(d, q.metric);
  const s = m.samples;
  let i = q.cursor ? Number(q.cursor) : lowerBoundF(s.t0, s.n, q.range.start);
  if (!Number.isInteger(i) || i < 0) throw new QueryError("bad_request", "Bad cursor.");
  const srcIndex = new Map<number, number>();
  const sources: SourceId[] = [];
  const t: number[] = [];
  const dur: number[] = [];
  const v: number[] = [];
  const src: number[] = [];
  const kept: number[] = [];
  const share: number[] = [];
  const winnerAt = m.minutes ? minuteWinner(m) : null;
  let next: string | null = null;
  for (; i < s.n && s.t0[i]! < q.range.end; i++) {
    let k = 1;
    let part = 1;
    if (m.kept) k = part = m.kept[i]!;
    else if (winnerAt) {
      k = winnerAt(Math.floor((s.t0[i]! + s.t1[i]!) / 120)) === s.src[i] ? 1 : 0;
      part = wonShare(winnerAt, s.t0[i]!, s.t1[i]!, s.src[i]!);
    }
    if (q.resolved && !k) continue;
    if (t.length === RAW_PAGE) {
      next = String(i);
      break;
    }
    let si = srcIndex.get(s.src[i]!);
    if (si === undefined) {
      si = sources.length;
      srcIndex.set(s.src[i]!, si);
      sources.push(d.sources.byIndex(s.src[i]!).id);
    }
    t.push(s.t0[i]!);
    dur.push(s.t1[i]! - s.t0[i]!);
    v.push(s.v[i]!);
    src.push(si);
    kept.push(k);
    share.push(part);
  }
  return {
    metric: q.metric,
    snapshot: d.snapshot,
    t: Float64Array.from(t),
    dur: Float32Array.from(dur),
    v: Float64Array.from(v),
    source: Uint16Array.from(src),
    sources,
    kept: Uint8Array.from(kept),
    share: Float64Array.from(share),
    nextCursor: next,
  };
}

/**
 * The fraction of a cumulative record's value that counted: its value is spread over the minutes
 * it spans in proportion to overlap (src/derive/cumulative.ts), and it counts in the minutes its
 * source won. A record with no duration counts whole in the minute it starts, or not at all.
 */
function wonShare(winnerAt: (minute: number) => number, t0: number, t1: number, src: number): number {
  if (!(t1 > t0)) return winnerAt(Math.floor(t0 / 60)) === src ? 1 : 0;
  let won = 0;
  for (let mi = Math.floor(t0 / 60); mi * 60 < t1; mi++) {
    const overlap = Math.min(t1, (mi + 1) * 60) - Math.max(t0, mi * 60);
    if (overlap > 0 && winnerAt(mi) === src) won += overlap;
  }
  return won / (t1 - t0);
}

function lowerBoundF(a: Float64Array, n: number, x: number): number {
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function lowerBoundI(a: Int32Array, n: number, x: number): number {
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Winner source index of a resolved minute, or -1. A cumulative record counts as kept when its
 * source won the minute at the record's midpoint: records that partly win (a phone record that
 * fills a gap in the watch's) show as kept or not by that one minute, and the inspector gives the
 * exact split.
 */
function minuteWinner(m: DerivedMetric): (minute: number) => number {
  const ms = m.minutes!;
  return (minute) => {
    const k = lowerBoundI(ms.minute, ms.n, minute);
    return k < ms.n && ms.minute[k] === minute ? ms.winner[k]! : -1;
  };
}

// ───────────────────────────────────────────────────────────── days

export function days(d: Derived, q: { from: IsoDate; to: IsoDate; columns?: string[] }): DayTable {
  const all = d.days;
  const first = all.dates.length ? parseIsoDate(all.dates[0]!) : 0;
  const a = Math.max(0, parseIsoDate(q.from) - first);
  const b = Math.min(all.dates.length, parseIsoDate(q.to) - first + 1);
  if (!(a === a) || !(b === b)) throw new QueryError("bad_request", "Dates must be YYYY-MM-DD.");
  const ids = q.columns ?? all.info.map((c) => c.id);
  const columns: Record<string, Float64Array> = {};
  for (const id of ids) {
    const col = all.columns[id];
    if (!col) throw new QueryError("not_found", `No day column "${id}".`);
    columns[id] = col.slice(a, Math.max(a, b));
  }
  return { snapshot: d.snapshot, dates: all.dates.slice(a, Math.max(a, b)), columns, info: all.info.filter((c) => ids.includes(c.id)) };
}

// ───────────────────────────────────────────────────────────── sleep

/** Sleep sessions in the contract's shape, with stable ids. */
export function sleepSessions(d: Derived, q: { from: IsoDate; to: IsoDate; includeNaps?: boolean }): SleepSession[] {
  const a = parseIsoDate(q.from);
  const b = parseIsoDate(q.to);
  const ids = sessionIds(d.sleep);
  const out: SleepSession[] = [];
  d.sleep.forEach((x, k) => {
    if (x.dayNumber < a || x.dayNumber > b) return;
    if (x.kind === "nap" && q.includeNaps === false) return;
    out.push(toSession(d, x, ids[k]!));
  });
  return out;
}

const nullIfNaN = (v: number) => (v === v ? v : null);

function toSession(d: Derived, x: Session, id: string): SleepSession {
  const intervals: SleepInterval[] = x.intervals.map((iv) => ({ start: iv.start, end: iv.end, stage: iv.stage, source: d.sources.byIndex(iv.src).id }));
  return {
    id,
    date: x.date,
    kind: x.kind,
    start: x.start,
    end: x.end,
    inBedMin: nullIfNaN(x.inBedMin),
    asleepMin: nullIfNaN(x.asleepMin),
    stagesMin: x.stagesMin,
    awakenings: x.awakenings,
    wasoMin: nullIfNaN(x.wasoMin),
    efficiency: nullIfNaN(x.efficiency),
    onsetClock: nullIfNaN(x.onsetClock),
    wakeClock: nullIfNaN(x.wakeClock),
    primarySource: d.sources.byIndex(x.src).id,
    intervals,
  };
}

export function night(d: Derived, date: IsoDate): NightDetail {
  const day = parseIsoDate(date);
  const ids = sessionIds(d.sleep);
  let session: SleepSession | null = null;
  const naps: SleepSession[] = [];
  d.sleep.forEach((x, k) => {
    if (x.dayNumber !== day) return;
    if (x.kind === "nap") naps.push(toSession(d, x, ids[k]!));
    else if (x.kind === "main") session = toSession(d, x, ids[k]!);
  });
  const r = d.days.dates.indexOf(date);
  const cell = (id: string) => (r >= 0 && d.days.columns[id] ? nullIfNaN(d.days.columns[id]![r]!) : null);
  return {
    session,
    naps,
    overnight: { hrMedian: cell("hr.sleep"), hrvMedian: cell("hrv.night"), respiratory: cell("resp.night"), wristTempDev: wristTempDeviation(d, r), spo2: cell("spo2.night") },
    nextDayLogs: [],
    facts: [],
  };
}

/** Wrist temperature as a deviation from the median of the previous 28 nights with a reading. */
function wristTempDeviation(d: Derived, r: number): number | null {
  const col = d.days.columns["temp.wrist"];
  if (!col || r < 0 || !(col[r]! === col[r]!)) return null;
  const prev: number[] = [];
  for (let k = r - 1; k >= 0 && prev.length < 28; k--) if (col[k]! === col[k]!) prev.push(col[k]!);
  if (prev.length < 7) return null;
  prev.sort((a, b) => a - b);
  const m = prev.length >> 1;
  const median = prev.length % 2 ? prev[m]! : (prev[m - 1]! + prev[m]!) / 2;
  return col[r]! - median;
}

// ───────────────────────────────────────────────────────────── workouts

function toSummary(d: Derived, w: Workout): WorkoutSummary {
  const s: WorkoutSummary = {
    id: w.id,
    activity: w.activity,
    label: w.label,
    start: w.start,
    end: w.end,
    durationMin: w.durationMin,
    energyKcal: nullIfNaN(w.energyKcal),
    distanceM: nullIfNaN(w.distanceM),
    avgHr: nullIfNaN(w.avgHr),
    maxHr: nullIfNaN(w.maxHr),
    effort: nullIfNaN(w.effort),
    indoor: w.indoor,
    hasRoute: w.hasRoute,
    source: d.sources.byIndex(w.src).id,
  };
  if (w.mergedFrom.length) s.mergedFrom = w.mergedFrom;
  return s;
}

export function workouts(d: Derived, q: { range: TimeRange }): WorkoutSummary[] {
  return d.workouts.filter((w) => w.end > q.range.start && w.start < q.range.end).map((w) => toSummary(d, w));
}

export function workout(d: Derived, id: string): WorkoutDetail {
  const w = d.workouts.find((x) => x.id === id);
  if (!w) throw new QueryError("not_found", `No workout "${id}".`);
  // Heart rate in 30-second bins across the workout, from resolved samples.
  const hr = d.metrics.has("hr") ? detailed(d, "hr") : undefined;
  const nBins = Math.max(1, Math.ceil((w.end - w.start) / 30));
  const sum = new Float64Array(nBins);
  const cnt = new Uint32Array(nBins);
  if (hr) {
    const s = hr.samples;
    for (let i = lowerBoundF(s.t0, s.n, w.start); i < s.n && s.t0[i]! < w.end; i++) {
      if (hr.kept && !hr.kept[i]) continue;
      const b = Math.min(nBins - 1, Math.floor((s.t0[i]! - w.start) / 30));
      sum[b] += s.v[i]!;
      cnt[b]++;
    }
  }
  const t: number[] = [];
  const v: number[] = [];
  for (let b = 0; b < nBins; b++) {
    if (cnt[b] === 0) continue;
    t.push(w.start + b * 30 + 15);
    v.push(sum[b]! / cnt[b]!);
  }
  return {
    ...toSummary(d, w),
    hrCurve: { t: Float64Array.from(t), v: Float64Array.from(v) },
    events: w.events,
    statistics: w.statistics.map((st) => ({ ...st, unit: "none" as const })),
  };
}

// ───────────────────────────────────────────────────────────── events

function minutesText(min: number): string {
  const m = Math.round(min);
  const h = Math.floor(m / 60);
  return h > 0 ? `${h} h ${m % 60} min` : `${m} min`;
}

const CATEGORY_EVENTS: { metric: string; kind: DayEventKind; label: string }[] = [
  { metric: "hr.high_event", kind: "hr_notification", label: "High heart rate notification" },
  { metric: "hr.low_event", kind: "hr_notification", label: "Low heart rate notification" },
  { metric: "hr.irregular_event", kind: "irregular_rhythm", label: "Irregular rhythm notification" },
];

export function events(d: Derived, q: { range: TimeRange; kinds?: DayEventKind[] }): DayEvent[] {
  const want = (k: DayEventKind) => !q.kinds || q.kinds.includes(k);
  const inRange = (a: number, b: number) => b > q.range.start && a < q.range.end;
  const out: DayEvent[] = [];
  const ids = sessionIds(d.sleep);
  d.sleep.forEach((x, k) => {
    const kind: DayEventKind = x.kind === "nap" ? "nap" : "sleep";
    if (!want(kind) || !inRange(x.start, x.end)) return;
    const what = x.kind === "nap" ? "Nap" : x.kind === "split" ? "Split sleep" : "Sleep";
    out.push({ id: ids[k]!, kind, start: x.start, end: x.end, label: `${what}, ${minutesText(x.asleepMin)} asleep`, maturity: "device_estimate", ref: ids[k]! });
  });
  if (want("workout")) {
    for (const w of d.workouts) {
      if (!inRange(w.start, w.end)) continue;
      out.push({ id: w.id, kind: "workout", start: w.start, end: w.end, label: `${w.label}, ${minutesText(w.durationMin)}`, maturity: "recorded_event", ref: w.id });
    }
  }
  for (const c of CATEGORY_EVENTS) {
    if (!want(c.kind)) continue;
    if (!d.metrics.has(c.metric)) continue;
    const m = detailed(d, c.metric);
    const s = m.samples;
    for (let i = 0; i < s.n; i++) {
      if (!inRange(s.t0[i]!, Math.max(s.t1[i]!, s.t0[i]! + 1))) continue;
      out.push({ id: `ev:${c.metric}:${Math.round(s.t0[i]!)}`, kind: c.kind, start: s.t0[i]!, end: s.t1[i]!, label: c.label, maturity: "recorded_event" });
    }
  }
  if (want("travel")) {
    for (const z of d.zones) {
      const a = Number.isFinite(z.from) ? z.from : q.range.start;
      const b = Number.isFinite(z.to) ? z.to : q.range.end;
      if (!inRange(a, b)) continue;
      out.push({ id: `ev:travel:${Math.round(a)}`, kind: "travel", start: a, end: b, label: `Days in ${z.zone.replace(/_/g, " ")}`, maturity: "calculated" });
    }
  }
  out.sort((x, y) => x.start - y.start);
  return out;
}

// ───────────────────────────────────────────────────────────── coverage

export function coverage(d: Derived, q: { metric: MetricId; from: IsoDate; to: IsoDate; bySource?: boolean }): CoverageMap {
  const m = detailed(d, q.metric);
  const first = parseIsoDate(q.from);
  const nDays = Math.max(0, parseIsoDate(q.to) - first + 1);
  const hours = new Uint16Array(nDays * 24);
  const bySource: Record<SourceId, Uint16Array> = {};
  const s = m.samples;
  const from = d.clock.dayStart(first);
  const to = d.clock.dayStart(first + nDays);
  for (let i = lowerBoundF(s.t0, s.n, from); i < s.n && s.t0[i]! < to; i++) {
    const t = s.t0[i]!;
    const day = d.clock.day(t) - first;
    if (day < 0 || day >= nDays) continue;
    const hour = Math.min(23, Math.floor(d.clock.secondOfDay(t) / 3600));
    const cell = day * 24 + hour;
    if (hours[cell]! < 65535) hours[cell]++;
    if (q.bySource) {
      const id = d.sources.byIndex(s.src[i]!).id;
      const arr = (bySource[id] ??= new Uint16Array(nDays * 24));
      if (arr[cell]! < 65535) arr[cell]++;
    }
  }
  const out: CoverageMap = { metric: q.metric, from: q.from, hours, days: nDays };
  if (q.bySource) out.bySource = bySource;
  return out;
}

// ───────────────────────────────────────────────────────────── duplicate-resolution inspector (A83)

/**
 * Ranks with `priority` first, in its order, then every other source in its saved order. Unknown
 * ids are ignored.
 */
export function rankWith(d: Derived, priority: SourceId[]): Uint16Array {
  const base = d.sources.rank;
  const first = priority.map((p) => d.sources.byId(p)?.index).filter((i): i is number => i !== undefined);
  const rest = Array.from(base.keys())
    .filter((i) => !first.includes(i))
    .sort((a, b) => base[a]! - base[b]!);
  const rank = new Uint16Array(base.length);
  [...first, ...rest].forEach((i, k) => (rank[i] = k));
  return rank;
}

export function resolution(
  d: Derived,
  q: { metric: MetricId; date: IsoDate; priority?: SourceId[] },
): { bins: { start: number; present: string[]; winner: string | null; value: number }[]; totalsBySource: Record<string, number>; resolvedTotal: number; rule: string } {
  const m = detailed(d, q.metric);
  const day = parseIsoDate(q.date);
  const from = d.clock.dayStart(day);
  const to = d.clock.dayStart(day + 1);
  const id = (i: number) => d.sources.byIndex(i).id;
  const rank = q.priority ? rankWith(d, q.priority) : d.sources.rank;
  if (m.def.kind === "cumulative") {
    const rep = replayRange(m.samples, rank, from, to);
    const sub = q.priority || !m.minutes ? resolveCumulative(samplesOverlapping(m.samples, from, to), rank) : m.minutes;
    const bins: { start: number; present: string[]; winner: string | null; value: number }[] = [];
    const m0 = Math.floor(from / 60);
    const m1 = Math.ceil(to / 60);
    for (let k = lowerBoundI(sub.minute, sub.n, m0); k < sub.n && sub.minute[k]! < m1; k++) {
      const minute = sub.minute[k]!;
      const present: string[] = [];
      for (let lane = 0; lane < sub.lanes.length; lane++) if (sub.present[k]! & (1 << lane)) present.push(id(sub.lanes[lane]!));
      bins.push({ start: minute * 60, present, winner: id(sub.winner[k]!), value: sub.value[k]! });
    }
    const totalsBySource: Record<string, number> = {};
    for (const [src, v] of rep.bySource) totalsBySource[id(src)] = v;
    return {
      bins,
      totalsBySource,
      resolvedTotal: rep.total,
      rule: "Each record's value is spread over the minutes it spans; in each minute the highest-priority source with data counts and the others are dropped; the day's total is the sum of the minutes.",
    };
  }
  // Discrete: every sample of the day, with the sources within 5 seconds of it.
  const s = m.samples;
  const kept = q.priority ? resolveDiscrete(s, rank) : m.kept;
  const bins: { start: number; present: string[]; winner: string | null; value: number }[] = [];
  const totalsBySource: Record<string, number> = {};
  let resolvedTotal = 0;
  for (let i = lowerBoundF(s.t0, s.n, from); i < s.n && s.t0[i]! < to; i++) {
    const near = new Set<string>([id(s.src[i]!)]);
    for (let j = i - 1; j >= 0 && s.t0[j]! >= s.t0[i]! - DISCRETE_WINDOW_S; j--) near.add(id(s.src[j]!));
    for (let j = i + 1; j < s.n && s.t0[j]! <= s.t0[i]! + DISCRETE_WINDOW_S; j++) near.add(id(s.src[j]!));
    const won = !kept || kept[i] === 1;
    bins.push({ start: s.t0[i]!, present: [...near], winner: won ? id(s.src[i]!) : null, value: s.v[i]! });
    totalsBySource[id(s.src[i]!)] = (totalsBySource[id(s.src[i]!)] ?? 0) + 1;
    if (won) resolvedTotal++;
  }
  return {
    bins,
    totalsBySource,
    resolvedTotal,
    rule: "Every sample is kept; a sample is set aside only when a higher-priority source has a sample within 5 seconds of it. Totals here count samples.",
  };
}

/** The level a series query would read, for tests and diagnostics. */
export function levelFor(m: DerivedMetric, step: number): Level | null {
  const i = LEVEL_INDEX[step];
  return i === undefined ? null : m.levels[i]!;
}
