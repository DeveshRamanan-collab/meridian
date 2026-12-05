/**
 * Everything the query client reads, computed from the generator's raw records:
 * source resolution, series at any level, day aggregates, sleep sessions, the day table,
 * events, workouts, raw points, coverage maps and the duplicate-resolution inspector.
 *
 * Consistency is by construction: series bins, day aggregates and the day table are all sums
 * of the same records after the same resolution rule, so a day-table total equals the
 * day-step series sum, which equals the sum of the kept raw records.
 *
 * Time: bins below a day are fixed UTC-aligned widths; day bins are local calendar days in
 * the display zone (23, 24 or 25 hours) and week bins are local Monday weeks, labelled by the
 * nominal step 86400 and 604800.
 */
import type {
  CoverageMap,
  DayEvent,
  DayEventKind,
  IsoDate,
  LogEntry,
  NightDetail,
  RawPoints,
  SeriesSlice,
  Settings,
  SleepInterval,
  SleepSession,
  SleepStage,
  WorkoutDetail,
  WorkoutSummary,
} from "../types";
import { dayStartUtc, isoDate, localDayOf, offsetAt, utcToLocal, weekStartOf } from "../../util/tz";
import { workoutKind } from "../../derive/workouts";
import { median } from "../../util/num";
import { COLUMN_BY_ID, COLUMNS, METRIC_BY_ID, PHONE, RAW_METRICS, SOURCES, WATCH, type MetricDef } from "./catalog";
import type { LogStore } from "./logs";
import { coreError, formatDuration, hex8 } from "./util";
import { EMPTY_POINTS, type PointSet, type RawSleep, type RawWorkout, type Unit, type World } from "./world";
import { hash32 } from "../../util/random";

/** The data a snapshot shows: records whose end is at or before `end`, plus its variants. */
export interface SnapView {
  id: string;
  end: number;
  revised: boolean;
  removal: boolean;
}

export function snapKey(s: SnapView): string {
  return `${s.end}|${s.revised ? 1 : 0}${s.removal ? 1 : 0}`;
}

export interface Agg {
  count: number;
  sum: number;
  min: number;
  max: number;
  last: number;
  cov: number;
  /** Raw records starting in this day (every source, kept or not). */
  records: number;
  bySrc: number[];
  firstT: number;
  lastT: number;
}

export interface Bins {
  n: number;
  count: Uint32Array;
  sum: Float64Array;
  min: Float64Array;
  max: Float64Array;
  last: Float64Array;
  cov: Float32Array;
}

export interface SessionRec {
  session: SleepSession;
  coverage: number;
  unitDay: number;
}

interface Ctx {
  sig: string;
  zone: string;
  rank: number[]; // source index → rank (lower wins)
  rule: Settings["sleepDateRule"];
  nap: Settings["napWindow"];
  base: Map<number, Map<string, Agg>>;
  special: Map<string, Map<string, Agg>>;
  sessions: Map<string, SessionRec[]>;
}

const SOURCE_IDS = SOURCES.map((s) => s.id);
const STAGES_ASLEEP = new Set<SleepStage>(["core", "deep", "rem", "asleep"]);

function emptyBins(n: number): Bins {
  return {
    n,
    count: new Uint32Array(n),
    sum: new Float64Array(n),
    min: new Float64Array(n).fill(NaN),
    max: new Float64Array(n).fill(NaN),
    last: new Float64Array(n).fill(NaN),
    cov: new Float32Array(n),
  };
}

function addTo(b: Bins, k: number, v: number): void {
  if (b.count[k] === 0) {
    b.sum[k] = v;
    b.min[k] = v;
    b.max[k] = v;
  } else {
    b.sum[k]! += v;
    if (v < b.min[k]!) b.min[k] = v;
    if (v > b.max[k]!) b.max[k] = v;
  }
  b.count[k]!++;
  b.last[k] = v;
}

/** Index of the bin containing t, or -1. */
function binOf(edges: Float64Array, t: number): number {
  if (t < edges[0]! || t >= edges[edges.length - 1]!) return -1;
  return upper(edges, t) - 1;
}

function upper(edges: Float64Array, t: number): number {
  let lo = 0;
  let hi = edges.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (edges[mid]! <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Source ranks with `first` (source ids) ahead of everything else, the rest in their saved order. */
function rankWith(first: string[], saved: number[]): number[] {
  const order = SOURCES.map((s) => s.idx).sort((a, b) => {
    const fa = first.indexOf(SOURCES[a]!.id);
    const fb = first.indexOf(SOURCES[b]!.id);
    const ka = fa < 0 ? first.length + saved[a]! : fa;
    const kb = fb < 0 ? first.length + saved[b]! : fb;
    return ka - kb;
  });
  const rank = new Array<number>(SOURCES.length);
  order.forEach((idx, k) => (rank[idx] = k));
  return rank;
}

function mergeFlat(a: number[], b: number[]): number[] {
  const iv: [number, number][] = [];
  for (let i = 0; i + 1 < a.length; i += 2) iv.push([a[i]!, a[i + 1]!]);
  for (let i = 0; i + 1 < b.length; i += 2) iv.push([b[i]!, b[i + 1]!]);
  iv.sort((x, y) => x[0] - y[0]);
  const out: number[] = [];
  for (const [s, e] of iv) {
    const n = out.length;
    if (n && s <= out[n - 1]!) out[n - 1] = Math.max(out[n - 1]!, e);
    else out.push(s, e);
  }
  return out;
}

export class DataStore {
  private readonly ctxs = new Map<string, Ctx>();
  private readonly flatCache = new WeakMap<Unit, Map<string, number[]>>();
  private readonly removalCache = new WeakMap<Unit, Set<number>>();
  private readonly nightCols = new Map<string, Record<string, number>>();
  private readonly colCache = new Map<string, Float64Array>();

  constructor(
    readonly world: World,
    readonly logs: LogStore,
    private readonly settings: () => Settings,
  ) {}

  // ───────────────────────────────────────────────────────── context and units

  ctx(): Ctx {
    const s = this.settings();
    const rank = SOURCES.map((src) => {
      const i = s.sourcePriority.indexOf(src.id);
      return i < 0 ? 100 + src.idx : i;
    });
    const nw = s.napWindow;
    const sig = `${s.displayZone}|${rank.join(",")}|${s.sleepDateRule}|${nw.earliestMin},${nw.latestMin},${nw.maxHours}`;
    let c = this.ctxs.get(sig);
    if (!c) {
      c = { sig, zone: s.displayZone, rank, rule: s.sleepDateRule, nap: { ...nw }, base: new Map(), special: new Map(), sessions: new Map() };
      this.ctxs.set(sig, c);
    }
    return c;
  }

  zone(): string {
    return this.settings().displayZone;
  }

  unitFor(day: number, snap: SnapView): Unit {
    return this.world.unit(day, snap.revised && day === this.world.days.revisedNight ? "rev" : "");
  }

  /** Units overlapping [a, b), oldest first. Only those units are generated. */
  unitsFor(a: number, b: number, snap: SnapView): Unit[] {
    const w = this.world;
    const end = Math.min(b, snap.end);
    if (end <= a) return [];
    const d0 = Math.max(w.firstDay, localDayOf(w.zone, a) - 1);
    const d1 = Math.min(w.lastDay + 1, localDayOf(w.zone, end) + 1);
    const out: Unit[] = [];
    for (let d = d0; d <= d1; d++) {
      const span = w.unitSpan(d);
      if (span.start < end && span.end > a) out.push(this.unitFor(d, snap));
    }
    return out;
  }

  /** Records of the possible-removal group (phone-only steps on the removal morning). */
  removalSet(u: Unit): Set<number> {
    let s = this.removalCache.get(u);
    if (s) return s;
    s = new Set<number>();
    if (u.day === this.world.days.removal) {
      const ps = u.points.get("steps") ?? EMPTY_POINTS;
      const from = this.world.wall(u.zone, u.day, 360);
      const to = this.world.wall(u.zone, u.day, 13 * 60 + 15);
      for (let i = 0; i < ps.n; i++) if (ps.src[i] === PHONE && ps.mask[i] === 1 << PHONE && ps.t[i]! >= from && ps.t[i]! < to) s.add(i);
    }
    this.removalCache.set(u, s);
    return s;
  }

  private kept(ctx: Ctx, src: number, mask: number): boolean {
    const r = ctx.rank[src]!;
    for (let s = 0; s < 4; s++) if (s !== src && mask & (1 << s) && ctx.rank[s]! < r) return false;
    return true;
  }

  /** Coverage basis intervals for a unit, clipped to the snapshot end. */
  private flat(u: Unit, basis: string, snapEnd: number): number[] {
    let m = this.flatCache.get(u);
    if (!m) {
      m = new Map();
      this.flatCache.set(u, m);
    }
    let f = m.get(basis);
    if (!f) {
      switch (basis) {
        case "watch":
          f = u.watchWorn;
          break;
        case "phone":
          f = u.phoneCarried;
          break;
        case "move":
          f = mergeFlat(u.watchWorn, u.phoneCarried);
          break;
        case "inbed": {
          const ivs: number[] = [];
          for (const s of u.sleeps) {
            const ib = s.intervals.filter((i) => i.stage === "in_bed");
            if (ib.length) for (const i of ib) ivs.push(i.start, i.end);
            else if (s.intervals.length) ivs.push(s.intervals[0]!.start, s.intervals[s.intervals.length - 1]!.end);
          }
          f = mergeFlat(ivs, []);
          break;
        }
        case "stages": {
          const ivs: number[] = [];
          for (const s of u.sleeps) for (const i of s.intervals) if (i.src === WATCH && i.stage !== "in_bed") ivs.push(i.start, i.end);
          f = mergeFlat(ivs, []);
          break;
        }
        default:
          f = [];
      }
      m.set(basis, f);
    }
    if (u.end <= snapEnd) return f;
    const out: number[] = [];
    for (let i = 0; i + 1 < f.length; i += 2) {
      if (f[i]! >= snapEnd) break;
      out.push(f[i]!, Math.min(f[i + 1]!, snapEnd));
    }
    return out;
  }

  // ───────────────────────────────────────────────────────── binning

  /**
   * Bins one raw metric's resolved records into [edges[k], edges[k+1]).
   * `starts` (optional) receives record counts by start bin, every source.
   */
  binRaw(metric: string, edges: Float64Array, snap: SnapView, starts?: { records: Float64Array; bySrc: Float64Array[]; firstT: Float64Array; lastT: Float64Array }): Bins {
    const ctx = this.ctx();
    const def = METRIC_BY_ID.get(metric)!;
    const n = edges.length - 1;
    const b = emptyBins(n);
    const a0 = edges[0]!;
    const a1 = edges[n]!;
    const units = this.unitsFor(a0, a1, snap);
    for (const u of units) {
      const ps = u.points.get(metric) ?? EMPTY_POINTS;
      const removed = snap.removal && metric === "steps" ? this.removalSet(u) : null;
      for (let i = 0; i < ps.n; i++) {
        const t = ps.t[i]!;
        const dur = ps.dur[i]!;
        if (t >= a1 || t + dur > snap.end) continue;
        if (t + dur <= a0 && !(dur === 0 && t >= a0)) continue;
        if (removed && removed.has(i)) continue;
        const src = ps.src[i]!;
        if (starts && t >= a0) {
          const k = binOf(edges, t);
          if (k >= 0) {
            starts.records[k]!++;
            starts.bySrc[src]![k]!++;
            if (!(starts.firstT[k]! <= t)) starts.firstT[k] = t;
            starts.lastT[k] = Math.max(starts.lastT[k]! || -Infinity, t);
          }
        }
        if (!this.kept(ctx, src, ps.mask[i]!)) continue;
        const v = ps.v[i]!;
        if (dur === 0 || def.agg !== "sum") {
          const k = binOf(edges, t);
          if (k >= 0) addTo(b, k, v);
          continue;
        }
        let k = Math.max(0, upper(edges, t) - 1);
        const e = t + dur;
        for (; k < n && edges[k]! < e; k++) {
          const ov = Math.min(e, edges[k + 1]!) - Math.max(t, edges[k]!);
          if (ov <= 0) continue;
          addTo(b, k, ov >= dur ? v : (v * ov) / dur);
        }
      }
    }
    this.fillCoverage(def, b, edges, units, snap);
    return b;
  }

  private fillCoverage(def: MetricDef, b: Bins, edges: Float64Array, units: Unit[], snap: SnapView): void {
    const n = b.n;
    if (def.cov === "event") {
      for (let k = 0; k < n; k++) b.cov[k] = b.count[k]! > 0 ? 1 : 0;
      return;
    }
    const acc = new Float64Array(n);
    const den = def.cov === "sleep" ? new Float64Array(n) : null;
    const spread = (flat: number[], into: Float64Array) => {
      for (let i = 0; i + 1 < flat.length; i += 2) {
        const s = flat[i]!;
        const e = flat[i + 1]!;
        if (e <= edges[0]! || s >= edges[n]!) continue;
        let k = Math.max(0, upper(edges, s) - 1);
        for (; k < n && edges[k]! < e; k++) {
          const ov = Math.min(e, edges[k + 1]!) - Math.max(s, edges[k]!);
          if (ov > 0) into[k]! += ov;
        }
      }
    };
    for (const u of units) {
      if (def.cov === "sleep") {
        spread(this.flat(u, "stages", snap.end), acc);
        spread(this.flat(u, "inbed", snap.end), den!);
      } else spread(this.flat(u, def.cov, snap.end), acc);
    }
    for (let k = 0; k < n; k++) {
      const len = den ? den[k]! : edges[k + 1]! - edges[k]!;
      b.cov[k] = len > 0 ? Math.min(1, acc[k]! / len) : 0;
    }
  }

  /** Log-backed metric bins (entries placed at the start of the period they refer to). */
  binLogs(metric: string, edges: Float64Array, snap: SnapView): Bins {
    const n = edges.length - 1;
    const b = emptyBins(n);
    const key = metric.slice(4);
    for (const e of this.logs.list({ start: edges[0]!, end: edges[n]! }, undefined, snap.end)) {
      if (e.key !== key || typeof e.value !== "number") continue;
      const k = binOf(edges, e.refersTo.start);
      if (k >= 0) addTo(b, k, e.value);
    }
    for (let k = 0; k < n; k++) b.cov[k] = b.count[k]! > 0 ? 1 : 0;
    return b;
  }

  /** Session-derived bins: per night (by date) at day and week steps, at the event instant below. */
  binSessions(metric: string, edges: Float64Array, snap: SnapView, byDate: { d0: number; dayIndex: (date: number) => number } | null): Bins {
    const n = edges.length - 1;
    const b = emptyBins(n);
    const z = this.zone();
    const d0 = localDayOf(z, edges[0]!) - 1;
    const d1 = localDayOf(z, edges[n]! - 1) + 1;
    const summed = SUMMED_SLEEP.has(metric);
    const recs = this.sessions(d0, d1, snap).filter((r) => r.session.kind === "main" || (summed && r.session.kind === "split"));
    for (const r of recs) {
      const s = r.session;
      const v = sessionValue(metric, s);
      if (v === null) continue;
      let k: number;
      if (byDate) {
        k = byDate.dayIndex(parseDay(s.date));
      } else {
        const at = metric === "sleep.onset" ? firstAsleep(s) : metric === "sleep.wake" ? lastAsleep(s) : s.end;
        k = at === null ? -1 : binOf(edges, at);
      }
      if (k >= 0 && k < n) {
        addTo(b, k, v);
        b.cov[k] = Math.max(b.cov[k]!, r.coverage);
      }
    }
    return b;
  }

  // ───────────────────────────────────────────────────────── day aggregates

  dayEdges(d0: number, d1: number): Float64Array {
    const z = this.zone();
    const e = new Float64Array(d1 - d0 + 2);
    for (let d = d0; d <= d1 + 1; d++) e[d - d0] = dayStartUtc(z, d);
    return e;
  }

  private affected(d: number, snap: SnapView): boolean {
    const D = this.world.days;
    return (snap.revised && (d === D.revisedNight || d === D.revisedNight - 1)) || (snap.removal && d === D.removal);
  }

  /** Per-day aggregates of every raw metric for local days d0..d1 (display zone). */
  dayAggs(d0: number, d1: number, snap: SnapView): Map<string, Agg>[] {
    const ctx = this.ctx();
    const sk = snapKey(snap);
    const z = ctx.zone;
    const out: Map<string, Agg>[] = new Array(d1 - d0 + 1);
    const missing: number[] = [];
    const key = (d: number) => {
      const full = dayStartUtc(z, d + 1) <= snap.end && !this.affected(d, snap);
      return full ? null : `${sk}|${d}`;
    };
    for (let d = d0; d <= d1; d++) {
      const k = key(d);
      const m = k === null ? ctx.base.get(d) : ctx.special.get(k);
      if (m) out[d - d0] = m;
      else missing.push(d);
    }
    // compute missing days in contiguous runs
    let i = 0;
    while (i < missing.length) {
      let j = i;
      while (j + 1 < missing.length && missing[j + 1] === missing[j]! + 1) j++;
      const a = missing[i]!;
      const b = missing[j]!;
      const edges = this.dayEdges(a, b);
      const n = b - a + 1;
      const maps: Map<string, Agg>[] = Array.from({ length: n }, () => new Map());
      for (const metric of RAW_METRICS) {
        const starts = {
          records: new Float64Array(n),
          bySrc: [0, 1, 2, 3].map(() => new Float64Array(n)),
          firstT: new Float64Array(n).fill(NaN),
          lastT: new Float64Array(n).fill(NaN),
        };
        const bins = this.binRaw(metric, edges, snap, starts);
        for (let k = 0; k < n; k++) {
          maps[k]!.set(metric, {
            count: bins.count[k]!,
            sum: bins.count[k]! ? bins.sum[k]! : NaN,
            min: bins.min[k]!,
            max: bins.max[k]!,
            last: bins.last[k]!,
            cov: bins.cov[k]!,
            records: starts.records[k]!,
            bySrc: starts.bySrc.map((x) => x[k]!),
            firstT: starts.firstT[k]!,
            lastT: starts.lastT[k]!,
          });
        }
      }
      for (let k = 0; k < n; k++) {
        const d = a + k;
        const kk = key(d);
        if (kk === null) ctx.base.set(d, maps[k]!);
        else ctx.special.set(kk, maps[k]!);
        out[d - d0] = maps[k]!;
      }
      i = j + 1;
    }
    return out;
  }

  // ───────────────────────────────────────────────────────── sleep sessions

  /** Sessions whose date (display zone, sleep date rule) falls in d0..d1. */
  sessions(d0: number, d1: number, snap: SnapView): SessionRec[] {
    const ctx = this.ctx();
    const w = this.world;
    const out: SessionRec[] = [];
    const u0 = Math.max(w.firstDay, d0 - 1);
    const u1 = Math.min(w.lastDay + 1, d1 + 1);
    for (let d = u0; d <= u1; d++) {
      const span = w.unitSpan(d);
      if (span.start >= snap.end) break;
      const u = this.unitFor(d, snap);
      const full = u.end <= snap.end;
      const key = `${d}|${u.variant}|${full ? "full" : snap.end}`;
      let recs = ctx.sessions.get(key);
      if (!recs) {
        recs = [];
        u.sleeps.forEach((raw, k) => {
          const r = deriveSession(raw, ctx.zone, ctx.rule, ctx.nap, d, full ? Infinity : snap.end);
          if (r) recs!.push(r);
        });
        ctx.sessions.set(key, recs);
      }
      for (const r of recs) {
        const dd = parseDay(r.session.date);
        if (dd >= d0 && dd <= d1) out.push(r);
      }
    }
    out.sort((a, b) => a.session.start - b.session.start);
    return labelSessions(out);
  }

  /** The main session for a date (the longest if there are two). */
  mainSession(date: number, snap: SnapView): SessionRec | null {
    let best: SessionRec | null = null;
    for (const r of this.sessions(date, date, snap)) {
      if (r.session.kind !== "main") continue;
      if (!best || (r.session.inBedMin ?? 0) > (best.session.inBedMin ?? 0)) best = r;
    }
    return best;
  }

  /** Overnight medians inside a main session (hrv.night, hr.sleep, resp.night, spo2, wrist temp). */
  nightValues(rec: SessionRec, snap: SnapView): Record<string, number> {
    const key = `${this.ctx().sig}|${rec.session.id}|${rec.session.end <= snap.end ? "f" : snap.end}|${snap.revised && rec.unitDay === this.world.days.revisedNight ? "r" : ""}`;
    const cached = this.nightCols.get(key);
    if (cached) return cached;
    const u = this.unitFor(rec.unitDay, snap);
    const s = rec.session;
    const pick = (metric: string, from: number, to: number) => {
      const ps = u.points.get(metric) ?? EMPTY_POINTS;
      const vals: number[] = [];
      for (let i = 0; i < ps.n; i++) if (ps.t[i]! >= from && ps.t[i]! < to && ps.t[i]! <= snap.end) vals.push(ps.v[i]!);
      return vals.length ? median(vals) : NaN;
    };
    const countIn = (metric: string, from: number, to: number) => {
      const ps = u.points.get(metric) ?? EMPTY_POINTS;
      let c = 0;
      for (let i = 0; i < ps.n; i++) if (ps.t[i]! >= from && ps.t[i]! < to && ps.t[i]! <= snap.end) c++;
      return c;
    };
    const out: Record<string, number> = {
      "hrv.night": pick("hrv.sdnn", s.start, s.end),
      "hr.sleep": pick("hr", s.start, s.end),
      "resp.night": pick("resp", s.start, s.end),
      "spo2.night": pick("spo2", s.start, s.end),
      "hrv.night_count": countIn("hrv.sdnn", s.start, s.end),
      "temp.wrist": pick("temp.wrist", s.start, s.end + 60),
    };
    this.nightCols.set(key, out);
    return out;
  }

  // ───────────────────────────────────────────────────────── workouts

  workoutsIn(a: number, b: number, snap: SnapView): { raw: RawWorkout; unit: Unit }[] {
    const out: { raw: RawWorkout; unit: Unit }[] = [];
    for (const u of this.unitsFor(a, b, snap)) for (const w of u.workouts) if (w.end <= snap.end && w.end > a && w.start < b) out.push({ raw: w, unit: u });
    return out;
  }

  workoutSummary(raw: RawWorkout, u: Unit, snap: SnapView): WorkoutSummary {
    const ctx = this.ctx();
    const inWin = (metric: string, f: (v: number, i: number, ps: PointSet) => void) => {
      const ps = u.points.get(metric) ?? EMPTY_POINTS;
      for (let i = 0; i < ps.n; i++) {
        const t = ps.t[i]!;
        if (t >= raw.start && t < raw.end && t + ps.dur[i]! <= snap.end && this.kept(ctx, ps.src[i]!, ps.mask[i]!)) f(ps.v[i]!, i, ps);
      }
    };
    let energy = 0;
    let nE = 0;
    inWin("energy.active", (v) => {
      energy += v;
      nE++;
    });
    let dist = 0;
    let nD = 0;
    if (raw.activity === "walking" || raw.activity === "running") {
      inWin("distance", (v) => {
        dist += v;
        nD++;
      });
    }
    let hrSum = 0;
    let hrN = 0;
    let hrMax = -Infinity;
    inWin("hr", (v) => {
      hrSum += v;
      hrN++;
      if (v > hrMax) hrMax = v;
    });
    const s: WorkoutSummary = {
      id: raw.id,
      activity: raw.activity,
      label: raw.label,
      start: raw.start,
      end: raw.end,
      durationMin: Math.round((raw.end - raw.start) / 60),
      energyKcal: nE ? Math.round(energy) : null,
      distanceM: raw.ownDistanceM ?? (nD ? Math.round(dist) : null),
      avgHr: hrN ? Math.round(hrSum / hrN) : null,
      maxHr: hrN ? hrMax : null,
      effort: raw.effort,
      indoor: raw.indoor,
      hasRoute: raw.hasRoute,
      source: SOURCE_IDS[raw.src]!,
    };
    return s;
  }

  workoutDetail(id: string, snap: SnapView): WorkoutDetail {
    const w = this.world;
    let day = w.workoutIndex.get(id);
    if (day === undefined) {
      // not generated yet: scan the units (each one is generated once)
      for (let d = w.firstDay; d <= w.lastDay && day === undefined; d++) {
        w.unit(d);
        day = w.workoutIndex.get(id);
      }
    }
    if (day === undefined) throw coreError("not_found", `No workout ${id}.`);
    const u = this.unitFor(day, snap);
    const raw = u.workouts.find((x) => x.id === id);
    if (!raw || raw.end > snap.end) throw coreError("not_found", `Workout ${id} is not in snapshot ${snap.id}.`);
    const sum = this.workoutSummary(raw, u, snap);
    // heart-rate curve in 30-second bins
    const nb = Math.ceil((raw.end - raw.start) / 30);
    const ct = new Float64Array(nb);
    const cv = new Float64Array(nb).fill(NaN);
    const cn = new Float64Array(nb);
    const hr = u.points.get("hr") ?? EMPTY_POINTS;
    for (let i = 0; i < hr.n; i++) {
      const t = hr.t[i]!;
      if (t < raw.start || t >= raw.end) continue;
      const k = Math.floor((t - raw.start) / 30);
      cv[k] = cn[k] ? cv[k]! + hr.v[i]! : hr.v[i]!;
      cn[k]!++;
    }
    for (let k = 0; k < nb; k++) {
      ct[k] = raw.start + k * 30;
      if (cn[k]) cv[k] = Math.round((cv[k]! / cn[k]!) * 10) / 10;
    }
    const rest = (this.world.plan(day).rhr);
    const maxHr = 190;
    const zoneEdges = [0.5, 0.6, 0.7, 0.8, 0.9, 1.01].map((f) => Math.round(rest + (maxHr - rest) * f));
    const zones = zoneEdges.slice(0, -1).map((lo, z) => {
      let n = 0;
      for (let k = 0; k < nb; k++) if (cv[k]! >= lo && cv[k]! < zoneEdges[z + 1]!) n++;
      return { minimum: lo, maximum: zoneEdges[z + 1]! - 1, durationMin: (n * 30) / 60 };
    });
    const events: WorkoutDetail["events"] = [];
    const r = w.rng(`wk-events-${id}`, day);
    if (raw.laps > 0) {
      const lapLen = (raw.end - raw.start) / (raw.laps + 0.4);
      for (let k = 1; k <= raw.laps; k++) events.push({ type: raw.activity === "swimming" ? "lap" : "segment", at: Math.round(raw.start + k * lapLen) });
    }
    if (raw.activity !== "swimming" && r.next() < 0.4) {
      const at = Math.round(raw.start + (raw.end - raw.start) * (0.3 + r.next() * 0.4));
      events.push({ type: "pause", at, durationS: 30 + r.int(90) }, { type: "resume", at: at + 60 });
    }
    events.sort((a, b) => a.at - b.at);
    const statistics: WorkoutDetail["statistics"] = [];
    if (sum.avgHr !== null) {
      let mn = Infinity;
      for (let k = 0; k < nb; k++) if (cv[k]! < mn) mn = cv[k]!;
      statistics.push({ type: "HKQuantityTypeIdentifierHeartRate", avg: sum.avgHr, min: mn, max: sum.maxHr ?? undefined, unit: "count/min" });
    }
    if (sum.energyKcal !== null) statistics.push({ type: "HKQuantityTypeIdentifierActiveEnergyBurned", sum: sum.energyKcal, unit: "kcal" });
    if (sum.distanceM !== null) statistics.push({ type: raw.activity === "swimming" ? "HKQuantityTypeIdentifierDistanceSwimming" : raw.activity === "cycling" ? "HKQuantityTypeIdentifierDistanceCycling" : "HKQuantityTypeIdentifierDistanceWalkingRunning", sum: sum.distanceM, unit: "m" });
    const detail: WorkoutDetail = { ...sum, hrCurve: { t: ct, v: cv }, events, statistics, zones: sum.avgHr !== null ? zones : undefined };
    if (raw.hasRoute) detail.route = makeRoute(raw, sum.distanceM ?? 6000, w.rng(`route-${id}`, day));
    if (raw.strength) detail.strength = structuredClone(raw.strength);
    if (!detail.zones) delete detail.zones;
    return detail;
  }

  // ───────────────────────────────────────────────────────── raw points, coverage, resolution

  raw(metric: string, a: number, b: number, snap: SnapView, resolved: boolean, offset: number, pageSize: number): RawPoints {
    const ctx = this.ctx();
    const t: number[] = [];
    const dur: number[] = [];
    const v: number[] = [];
    const src: number[] = [];
    const kept: number[] = [];
    for (const u of this.unitsFor(a, b, snap)) {
      const ps = u.points.get(metric) ?? EMPTY_POINTS;
      const removed = snap.removal && metric === "steps" ? this.removalSet(u) : null;
      for (let i = 0; i < ps.n; i++) {
        const ti = ps.t[i]!;
        if (ti < a || ti >= b || ti + ps.dur[i]! > snap.end) continue;
        if (removed && removed.has(i)) continue;
        const k = this.kept(ctx, ps.src[i]!, ps.mask[i]!);
        if (resolved && !k) continue;
        t.push(ti);
        dur.push(ps.dur[i]!);
        v.push(ps.v[i]!);
        src.push(ps.src[i]!);
        kept.push(k ? 1 : 0);
      }
    }
    const total = t.length;
    const lo = Math.min(offset, total);
    const hi = Math.min(total, lo + pageSize);
    const present = [...new Set(src.slice(lo, hi))].sort((x, y) => x - y);
    const local = new Map(present.map((s, i) => [s, i]));
    return {
      metric,
      snapshot: snap.id,
      t: Float64Array.from(t.slice(lo, hi)),
      dur: Float32Array.from(dur.slice(lo, hi)),
      v: Float64Array.from(v.slice(lo, hi)),
      source: Uint16Array.from(src.slice(lo, hi).map((s) => local.get(s)!)),
      sources: present.map((s) => SOURCE_IDS[s]!),
      kept: Uint8Array.from(kept.slice(lo, hi)),
      // the mock resolves whole records, so a record counts entirely or not at all
      share: Float64Array.from(kept.slice(lo, hi)),
      nextCursor: hi < total ? `o:${hi}` : null,
    };
  }

  coverage(metric: string, d0: number, d1: number, snap: SnapView, bySource: boolean): CoverageMap {
    const z = this.zone();
    const days = d1 - d0 + 1;
    const hours = new Uint16Array(days * 24);
    const per = new Map<number, Uint16Array>();
    const a = dayStartUtc(z, d0);
    const b = dayStartUtc(z, d1 + 1);
    const def = METRIC_BY_ID.get(metric)!;
    const put = (t: number, s: number) => {
      const lt = utcToLocal(z, t);
      const di = lt.dayNumber - d0;
      if (di < 0 || di >= days) return;
      const k = di * 24 + lt.hour;
      if (hours[k]! < 65535) hours[k]!++;
      if (bySource && s >= 0) {
        let arr = per.get(s);
        if (!arr) per.set(s, (arr = new Uint16Array(days * 24)));
        if (arr[k]! < 65535) arr[k]!++;
      }
    };
    if (def.derivedFrom === "logs") {
      const key = metric.slice(4);
      for (const e of this.logs.list({ start: a, end: b }, undefined, snap.end)) if (e.key === key) put(e.refersTo.start, -1);
    } else {
      const backing = def.derivedFrom === "sessions" ? "sleep.asleep" : metric;
      for (const u of this.unitsFor(a, b, snap)) {
        const ps = u.points.get(backing) ?? EMPTY_POINTS;
        const removed = snap.removal && backing === "steps" ? this.removalSet(u) : null;
        for (let i = 0; i < ps.n; i++) {
          const t = ps.t[i]!;
          if (t < a || t >= b || t + ps.dur[i]! > snap.end || (removed && removed.has(i))) continue;
          put(t, ps.src[i]!);
        }
      }
    }
    const out: CoverageMap = { metric, from: isoDate(d0), hours, days };
    if (bySource) {
      out.bySource = {};
      for (const [s, arr] of [...per].sort((x, y) => x[0] - y[0])) out.bySource[SOURCE_IDS[s]!] = arr;
    }
    return out;
  }

  /** `priority` replays the day with those sources first (then the saved order), without saving it. */
  resolution(metric: string, day: number, snap: SnapView, priority?: string[]) {
    const saved = this.ctx();
    const ctx = priority && priority.length ? { ...saved, rank: rankWith(priority, saved.rank) } : saved;
    const z = this.zone();
    const a = dayStartUtc(z, day);
    const b = dayStartUtc(z, day + 1);
    const def = METRIC_BY_ID.get(metric)!;
    const minutes = Math.round((b - a) / 60);
    const present = new Map<number, Map<number, { v: number; n: number }>>();
    const totalsBySource: Record<string, number> = {};
    for (const u of this.unitsFor(a, b, snap)) {
      const ps = u.points.get(metric) ?? EMPTY_POINTS;
      const removed = snap.removal && metric === "steps" ? this.removalSet(u) : null;
      for (let i = 0; i < ps.n; i++) {
        const t = ps.t[i]!;
        const dur = ps.dur[i]!;
        if (t < a || t >= b || t + dur > snap.end || (removed && removed.has(i))) continue;
        const s = ps.src[i]!;
        const id = SOURCE_IDS[s]!;
        totalsBySource[id] = (totalsBySource[id] ?? 0) + ps.v[i]!;
        const m0 = Math.floor((t - a) / 60);
        const span = def.agg === "sum" && dur > 0 ? Math.max(1, Math.round(dur / 60)) : 1;
        for (let m = m0; m < Math.min(minutes, m0 + span); m++) {
          let bin = present.get(m);
          if (!bin) present.set(m, (bin = new Map()));
          const cur = bin.get(s) ?? { v: 0, n: 0 };
          cur.v += def.agg === "sum" ? ps.v[i]! / span : ps.v[i]!;
          cur.n++;
          bin.set(s, cur);
        }
      }
    }
    const bins: { start: number; present: string[]; winner: string | null; value: number }[] = [];
    let resolvedTotal = 0;
    let resolvedN = 0;
    for (const m of [...present.keys()].sort((x, y) => x - y)) {
      const bin = present.get(m)!;
      const srcs = [...bin.keys()].sort((x, y) => ctx.rank[x]! - ctx.rank[y]!);
      const win = srcs[0]!;
      const cell = bin.get(win)!;
      const value = def.agg !== "mean" ? cell.v : cell.v / cell.n;
      bins.push({ start: a + m * 60, present: srcs.map((s) => SOURCE_IDS[s]!), winner: SOURCE_IDS[win]!, value });
      resolvedTotal += def.agg !== "mean" ? value : cell.v;
      resolvedN += cell.n;
    }
    const order = SOURCES.slice().sort((x, y) => ctx.rank[x.idx]! - ctx.rank[y.idx]!).map((s) => s.label);
    return {
      bins,
      totalsBySource,
      resolvedTotal: def.agg !== "mean" ? resolvedTotal : resolvedN ? resolvedTotal / resolvedN : 0,
      rule:
        def.agg === "sum"
          ? `In each one-minute bin the highest-priority source with data wins (${order.join(", then ")}); a record's value is split evenly across the minutes it spans, and the day total is the sum of the winning minutes.`
          : `Every sample is kept; when two sources have samples within 5 seconds the higher-priority one wins (${order.join(", then ")}). The day value is the mean of the kept samples.`,
    };
  }

  // ───────────────────────────────────────────────────────── series

  series(metric: string, start: number, end: number, step: number, snap: SnapView): SeriesSlice {
    const def = METRIC_BY_ID.get(metric)!;
    const z = this.zone();
    let edges: Float64Array;
    let byDate: { d0: number; dayIndex: (date: number) => number } | null = null;
    if (step >= 86400) {
      let d0 = localDayOf(z, start);
      const dLast = localDayOf(z, end - 1);
      if (step === 604800) {
        d0 = weekStartOf(d0);
        const w1 = weekStartOf(dLast);
        const nW = (w1 - d0) / 7 + 1;
        edges = new Float64Array(nW + 1);
        for (let k = 0; k <= nW; k++) edges[k] = dayStartUtc(z, d0 + 7 * k);
        byDate = { d0, dayIndex: (d) => Math.floor((d - d0) / 7) };
      } else {
        edges = this.dayEdges(d0, dLast);
        byDate = { d0, dayIndex: (d) => d - d0 };
      }
    } else {
      const t0 = Math.floor(start / step) * step;
      const n = Math.max(1, Math.ceil((end - t0) / step));
      edges = new Float64Array(n + 1);
      for (let k = 0; k <= n; k++) edges[k] = t0 + k * step;
    }
    let b: Bins;
    if (def.derivedFrom === "logs") b = this.binLogs(metric, edges, snap);
    else if (def.night && (step >= 86400 || def.derivedFrom === "sessions")) b = this.binSessions(metric, edges, snap, step >= 86400 ? byDate : null);
    else if (step === 86400) b = this.binsFromDays(metric, byDate!.d0, edges.length - 1, snap);
    else if (step === 604800) {
      // weeks: combine day aggregates
      const d0 = byDate!.d0;
      const nW = edges.length - 1;
      const days = this.binsFromDays(metric, d0, nW * 7, snap);
      b = emptyBins(nW);
      const cov = new Float64Array(nW);
      const len = new Float64Array(nW);
      const dEdges = this.dayEdges(d0, d0 + nW * 7 - 1);
      for (let i = 0; i < nW * 7; i++) {
        const k = Math.floor(i / 7);
        const dl = dEdges[i + 1]! - dEdges[i]!;
        len[k]! += dl;
        cov[k]! += days.cov[i]! * dl;
        if (!days.count[i]) continue;
        if (b.count[k] === 0) {
          b.sum[k] = days.sum[i]!;
          b.min[k] = days.min[i]!;
          b.max[k] = days.max[i]!;
        } else {
          b.sum[k]! += days.sum[i]!;
          b.min[k] = Math.min(b.min[k]!, days.min[i]!);
          b.max[k] = Math.max(b.max[k]!, days.max[i]!);
        }
        b.count[k]! += days.count[i]!;
        b.last[k] = days.last[i]!;
      }
      for (let k = 0; k < nW; k++) b.cov[k] = def.cov === "event" ? (b.count[k] ? 1 : 0) : len[k] ? cov[k]! / len[k]! : 0;
    } else b = this.binRaw(metric, edges, snap);
    for (let k = 0; k < b.n; k++) if (b.count[k] === 0) b.sum[k] = NaN;
    return {
      metric,
      snapshot: snap.id,
      t0: edges[0]!,
      step,
      count: b.count,
      sum: b.sum,
      min: b.min,
      max: b.max,
      last: b.last,
      coverage: b.cov,
      // UTC start of every bin: local days and weeks vary in length with daylight saving
      starts: edges.slice(0, b.n),
      unit: def.unit,
      maturity: def.maturity,
    };
  }

  private binsFromDays(metric: string, d0: number, nDays: number, snap: SnapView): Bins {
    const aggs = this.dayAggs(d0, d0 + nDays - 1, snap);
    const b = emptyBins(nDays);
    for (let i = 0; i < nDays; i++) {
      const g = aggs[i]!.get(metric)!;
      b.count[i] = g.count;
      b.sum[i] = g.sum;
      b.min[i] = g.min;
      b.max[i] = g.max;
      b.last[i] = g.last;
      b.cov[i] = g.cov;
    }
    return b;
  }

  // ───────────────────────────────────────────────────────── the day table

  /**
   * Day-table columns for local days d0..d1. A long range (or any range once a column is cached)
   * is served from whole-history columns cached per snapshot view, settings and log version, so
   * repeated reads of the full table cost a copy.
   */
  dayColumns(d0: number, d1: number, ids: string[], snap: SnapView): Record<string, Float64Array> {
    const w = this.world;
    const prefix = `${this.ctx().sig}|${snapKey(snap)}|${this.logs.version}|`;
    const missing = ids.filter((id) => !this.colCache.has(prefix + id));
    if (missing.length && d1 - d0 + 1 < 60) return this.computeColumns(d0, d1, ids, snap);
    if (missing.length) {
      if (this.colCache.size > 4000) this.colCache.clear();
      const full = this.computeColumns(w.firstDay, w.lastDay, missing, snap);
      for (const id of missing) this.colCache.set(prefix + id, full[id]!);
    }
    const out: Record<string, Float64Array> = {};
    const n = d1 - d0 + 1;
    for (const id of ids) {
      const col = this.colCache.get(prefix + id)!;
      const o = new Float64Array(n).fill(NaN);
      const a = Math.max(d0, w.firstDay);
      const b = Math.min(d1, w.lastDay);
      if (b >= a) o.set(col.subarray(a - w.firstDay, b - w.firstDay + 1), a - d0);
      out[id] = o;
    }
    return out;
  }

  private computeColumns(d0: number, d1: number, ids: string[], snap: SnapView): Record<string, Float64Array> {
    const n = d1 - d0 + 1;
    const cols: Record<string, Float64Array> = {};
    for (const id of ids) cols[id] = new Float64Array(n).fill(NaN);
    const needAggs = ids.some((id) => {
      const c = COLUMN_BY_ID.get(id)!;
      return c.how === "series" || c.how === "coverage";
    });
    const aggs = needAggs ? this.dayAggs(d0, d1, snap) : null;
    const needSessions = ids.some((id) => {
      const c = COLUMN_BY_ID.get(id)!;
      return c.how === "session" || c.how === "night" || id === "cov.sleep";
    });
    const mains: (SessionRec | null)[] = new Array(n).fill(null);
    const splits: SessionRec[][] = Array.from({ length: n }, () => []);
    const napCount = new Float64Array(n).fill(NaN);
    const napMin = new Float64Array(n).fill(NaN);
    if (needSessions) {
      for (const r of this.sessions(d0, d1, snap)) {
        const k = parseDay(r.session.date) - d0;
        if (r.session.kind === "main") mains[k] = r;
        else if (r.session.kind === "split") splits[k]!.push(r);
        else {
          napCount[k] = (Number.isNaN(napCount[k]!) ? 0 : napCount[k]!) + 1;
          if (r.session.asleepMin !== null) napMin[k] = (Number.isNaN(napMin[k]!) ? 0 : napMin[k]!) + r.session.asleepMin;
        }
      }
    }
    const z = this.zone();
    // a day inside the data whose start the snapshot has reached: coverage there is 0, not NaN
    const measured = (k: number) => d0 + k >= this.world.firstDay && dayStartUtc(z, d0 + k) < snap.end;
    for (const id of ids) {
      const c = COLUMN_BY_ID.get(id)!;
      const col = cols[id]!;
      if (c.how === "series") {
        const metric = c.metric ?? id;
        const def = METRIC_BY_ID.get(metric)!;
        for (let k = 0; k < n; k++) {
          const g = aggs![k]!.get(metric)!;
          if (!g.count) continue;
          col[k] = c.stat === "min" ? g.min : c.stat === "max" ? g.max : def.agg === "mean" ? g.sum / g.count : g.sum;
        }
      } else if (c.how === "coverage") {
        if (id === "cov.sleep") {
          for (let k = 0; k < n; k++) if (mains[k]) col[k] = mains[k]!.coverage;
            else if (measured(k)) col[k] = 0;
        } else {
          const metric = id === "cov.heart" ? "hr" : "steps";
          for (let k = 0; k < n; k++) if (measured(k)) col[k] = aggs![k]!.get(metric)!.cov;
        }
      } else if (c.how === "session") {
        if (id === "sleep.naps") {
          col.set(napCount);
          continue;
        }
        if (id === "sleep.nap_min") {
          col.set(napMin);
          continue;
        }
        const summed = SUMMED_SLEEP.has(id);
        for (let k = 0; k < n; k++) {
          const r = mains[k];
          if (!r) continue;
          if (id === "sleep.efficiency" && splits[k]!.length) {
            let asleep = r.session.asleepMin ?? 0;
            let inBed = r.session.inBedMin ?? 0;
            for (const x of splits[k]!) {
              asleep += x.session.asleepMin ?? 0;
              inBed += x.session.inBedMin ?? 0;
            }
            if (inBed > 0 && r.session.asleepMin !== null) col[k] = asleep / inBed;
            continue;
          }
          const v = sessionValue(id, r.session);
          if (v === null) continue;
          let total = v;
          if (summed) for (const x of splits[k]!) total += sessionValue(id, x.session) ?? 0;
          col[k] = total;
        }
      } else if (c.how === "night") {
        for (let k = 0; k < n; k++) {
          const r = mains[k];
          if (!r) continue;
          const v = this.nightValues(r, snap)[id];
          if (v !== undefined) col[k] = v;
        }
      }
    }
    const mixIds = ids.filter((id) => COLUMN_BY_ID.get(id)!.how === "mix");
    if (mixIds.length) {
      const ctx = this.ctx();
      const edges = this.dayEdges(d0, d1);
      const all = new Float64Array(n);
      const watch = new Float64Array(n);
      const inWorkout = new Float64Array(n);
      const any = new Uint8Array(n);
      for (const u of this.unitsFor(edges[0]!, edges[n]!, snap)) {
        const ps = u.points.get("steps") ?? EMPTY_POINTS;
        const removed = snap.removal ? this.removalSet(u) : null;
        const spans = u.workouts.filter((w) => w.end <= snap.end).map((w) => [w.start, w.end] as const);
        for (let i = 0; i < ps.n; i++) {
          const t = ps.t[i]!;
          if (t + ps.dur[i]! > snap.end || (removed && removed.has(i))) continue;
          if (!this.kept(ctx, ps.src[i]!, ps.mask[i]!)) continue;
          const k = binOf(edges, t);
          if (k < 0) continue;
          const v = ps.v[i]!;
          any[k] = 1;
          all[k]! += v;
          if (ps.src[i] === WATCH) watch[k]! += v;
          if (spans.some(([s0, s1]) => t >= s0 && t < s1)) inWorkout[k]! += v;
        }
      }
      for (let k = 0; k < n; k++) {
        if (cols["mix.watch_steps"] && all[k]! > 0) cols["mix.watch_steps"]![k] = watch[k]! / all[k]!;
        if (cols["steps.nonworkout"] && any[k]) cols["steps.nonworkout"]![k] = all[k]! - inWorkout[k]!;
      }
    }
    const logIds = ids.filter((id) => COLUMN_BY_ID.get(id)!.how === "logs");
    if (logIds.length) {
      const z = this.zone();
      const a = dayStartUtc(z, d0);
      const b = dayStartUtc(z, d1 + 1);
      const sums = new Map<string, { s: Float64Array; c: Float64Array }>();
      for (const id of logIds) sums.set(id.slice(4), { s: new Float64Array(n), c: new Float64Array(n) });
      for (const e of this.logs.list({ start: a, end: b }, undefined, snap.end)) {
        const acc = sums.get(e.key);
        if (!acc || typeof e.value !== "number") continue;
        const k = localDayOf(z, e.refersTo.start) - d0;
        if (k < 0 || k >= n) continue;
        acc.s[k]! += e.value;
        acc.c[k]!++;
      }
      for (const id of logIds) {
        const def = METRIC_BY_ID.get(id)!;
        const acc = sums.get(id.slice(4))!;
        const col = cols[id]!;
        const tagLike = def.agg === "sum";
        for (let k = 0; k < n; k++) {
          const dayStart = dayStartUtc(z, d0 + k);
          if (acc.c[k]) col[k] = tagLike ? acc.s[k]! : acc.s[k]! / acc.c[k]!;
          else if (tagLike && dayStart < snap.end && d0 + k > this.world.firstDay && d0 + k <= this.world.lastDay) col[k] = 0;
        }
      }
    }
    const wIds = ids.filter((id) => COLUMN_BY_ID.get(id)!.how === "workouts");
    if (wIds.length) {
      const a = dayStartUtc(z, d0);
      const b = dayStartUtc(z, d1 + 1);
      const wantKcal = !!cols["workout.kcal"];
      // like the real core (D10): a recorded day without a workout counts 0; days outside the
      // recorded range stay NaN
      for (const id of ["workout.count", "workout.min", "workout.kcal", "workout.strength.min", "workout.cardio.min"]) {
        const col = cols[id];
        if (!col) continue;
        for (let k = 0; k < n; k++) {
          if (dayStartUtc(z, d0 + k) < snap.end && d0 + k > this.world.firstDay && d0 + k <= this.world.lastDay) col[k] = 0;
        }
      }
      const add = (col: Float64Array | undefined, k: number, v: number) => {
        if (!col || !Number.isFinite(v)) return;
        col[k] = (Number.isNaN(col[k]!) ? 0 : col[k]!) + v;
      };
      for (const { raw, unit } of this.workoutsIn(a, b, snap)) {
        const k = localDayOf(z, raw.start) - d0;
        if (k < 0 || k >= n) continue;
        add(cols["workout.count"], k, 1);
        const minutes = Math.round((raw.end - raw.start) / 60);
        add(cols["workout.min"], k, minutes);
        if (wantKcal) add(cols["workout.kcal"], k, this.workoutSummary(raw, unit, snap).energyKcal ?? NaN);
        // as derive writes them (NOTES LC2): minutes by kind, and when the day's last workout ended
        const kind = workoutKind(raw.activity);
        add(cols["workout.strength.min"], k, kind === "strength" ? minutes : 0);
        add(cols["workout.cardio.min"], k, kind === "cardio" ? minutes : 0);
        const endDay = localDayOf(z, raw.end);
        const ended = (endDay - (d0 + k)) * 1440 + (raw.end + offsetAt(z, raw.end) - endDay * 86400) / 60;
        const later = (col: Float64Array | undefined) => {
          if (col && !(col[k]! >= ended)) col[k] = ended;
        };
        later(cols["workout.end"]);
        if (kind === "strength") later(cols["workout.strength.end"]);
      }
    }
    return cols;
  }

  allColumnIds(): string[] {
    return COLUMNS.map((c) => c.id);
  }

  // ───────────────────────────────────────────────────────── events

  events(a: number, b: number, kinds: DayEventKind[] | undefined, snap: SnapView): DayEvent[] {
    const want = (k: DayEventKind) => !kinds || kinds.includes(k);
    const out: DayEvent[] = [];
    const z = this.zone();
    const end = Math.min(b, snap.end);
    if (want("sleep") || want("nap")) {
      const d0 = localDayOf(z, a) - 1;
      const d1 = localDayOf(z, Math.max(a, end - 1)) + 1;
      for (const r of this.sessions(d0, d1, snap)) {
        const s = r.session;
        if (s.end <= a || s.start >= b) continue;
        const kind: DayEventKind = s.kind === "nap" ? "nap" : "sleep";
        if (!want(kind)) continue;
        const asleep = s.asleepMin !== null ? formatDuration(s.asleepMin) : "not recorded";
        out.push({ id: s.id, kind, start: s.start, end: s.end, label: kind === "nap" ? `Nap, ${asleep} asleep` : `Sleep, ${asleep} asleep`, maturity: "device_estimate", ref: s.id });
      }
    }
    if (want("workout")) {
      for (const { raw, unit } of this.workoutsIn(a, b, snap)) {
        const s = this.workoutSummary(raw, unit, snap);
        out.push({ id: raw.id, kind: "workout", start: raw.start, end: raw.end, label: `${raw.label}, ${s.durationMin} min`, maturity: "recorded_event", ref: raw.id });
      }
    }
    const logKinds: [LogEntry["kind"], DayEventKind][] = [
      ["rating", "checkin"],
      ["tag", "tag"],
      ["note", "checkin"],
      ["symptom", "symptom"],
      ["meal", "meal"],
      ["life_event", "life_event"],
      ["strength", "checkin"],
      ["climb", "checkin"],
      ["study", "checkin"],
    ];
    const kindMap = new Map(logKinds);
    if (logKinds.some(([, k]) => want(k))) {
      for (const e of this.logs.list({ start: a, end: b }, undefined, snap.end)) {
        const kind = kindMap.get(e.kind)!;
        if (!want(kind)) continue;
        out.push({ id: `ev:log:${e.id}`, kind, start: e.refersTo.start, end: Math.max(e.refersTo.end, e.refersTo.start), label: logLabel(e), maturity: "recorded_event", ref: e.id });
      }
    }
    for (const ev of this.staticEvents()) {
      if (!want(ev.kind) || ev.end <= a || ev.start >= b || ev.start > snap.end) continue;
      out.push({ ...ev });
    }
    out.sort((x, y) => x.start - y.start || (x.id < y.id ? -1 : 1));
    return out;
  }

  private staticCache: DayEvent[] | null = null;

  staticEvents(): DayEvent[] {
    if (this.staticCache) return this.staticCache;
    const w = this.world;
    const D = w.days;
    const home = w.zone;
    const out: DayEvent[] = [];
    const dep = w.wall(home, D.departure, 570);
    const lastNight = D.travelNights[D.travelNights.length - 1]!;
    const back = w.wall(home, lastNight, 21 * 60 + 30);
    out.push({ id: `ev:travel:${isoDate(D.departure)}`, kind: "travel", start: dep, end: back, label: "Travel: Perth (HKTimeZone Australia/Perth, UTC+08:00), 3 nights", maturity: "recorded_event" });
    const gapStart = w.nightPlan(D.gap[0]!).inBedStart;
    const gapEnd = w.nightPlan(D.gap[D.gap.length - 1]! + 1).inBedStart;
    out.push({ id: `ev:device:${isoDate(D.gap[0]!)}`, kind: "device_change", start: gapStart, end: gapStart, label: "Alex’s Apple Watch stopped recording (away for repair)", maturity: "recorded_event" });
    out.push({ id: `ev:device:${isoDate(D.gap[D.gap.length - 1]! + 1)}`, kind: "device_change", start: gapEnd, end: gapEnd, label: "Alex’s Apple Watch recording again", maturity: "recorded_event" });
    const ch = dayStartUtc(home, D.rhrChange);
    out.push({ id: `ev:chapter:${isoDate(D.rhrChange)}`, kind: "chapter", start: ch, end: dayStartUtc(home, D.today), label: "Chapter: lower resting heart rate", maturity: "calculated" });
    const ecg = w.wall(home, D.ecg, 680);
    out.push({ id: `ev:ecg:${isoDate(D.ecg)}`, kind: "ecg", start: ecg, end: ecg + 30, label: "ECG recording: sinus rhythm", maturity: "recorded_event" });
    const hn = w.wall(home, D.hrNotification, 912);
    out.push({ id: `ev:hr:${isoDate(D.hrNotification)}`, kind: "hr_notification", start: hn - 600, end: hn, label: "High heart rate notification: above 120 bpm for 10 minutes while inactive", maturity: "recorded_event" });
    this.staticCache = out;
    return out;
  }

  // ───────────────────────────────────────────────────────── night detail

  night(day: number, snap: SnapView, factIds: string[]): NightDetail {
    const main = this.mainSession(day, snap);
    const naps = this.sessions(day, day, snap).filter((r) => r.session.kind === "nap").map((r) => structuredClone(r.session));
    const nv = main ? this.nightValues(main, snap) : null;
    const z = this.zone();
    const a = dayStartUtc(z, day);
    const b = dayStartUtc(z, day + 1);
    const nextDayLogs = this.logs.list({ start: a, end: b }, undefined, snap.end).filter((e) => e.refersTo.start >= a);
    const num = (x: number | undefined) => (x === undefined || Number.isNaN(x) ? null : x);
    return {
      session: main ? structuredClone(main.session) : null,
      naps,
      overnight: {
        hrMedian: num(nv?.["hr.sleep"]),
        hrvMedian: num(nv?.["hrv.night"]),
        respiratory: num(nv?.["resp.night"]),
        wristTempDev: num(nv?.["temp.wrist"]),
        spo2: num(nv?.["spo2.night"]),
      },
      nextDayLogs: structuredClone(nextDayLogs),
      facts: factIds,
    };
  }
}

// ───────────────────────────────────────────────────────────── helpers

export function parseDay(iso: IsoDate): number {
  const y = +iso.slice(0, 4);
  const m = +iso.slice(5, 7);
  const d = +iso.slice(8, 10);
  // days from civil, inlined to avoid a regex on hot paths
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function firstAsleep(s: SleepSession): number | null {
  for (const iv of s.intervals) if (STAGES_ASLEEP.has(iv.stage)) return iv.start;
  return null;
}

function lastAsleep(s: SleepSession): number | null {
  for (let i = s.intervals.length - 1; i >= 0; i--) if (STAGES_ASLEEP.has(s.intervals[i]!.stage)) return s.intervals[i]!.end;
  return null;
}

export function sessionValue(metric: string, s: SleepSession): number | null {
  switch (metric) {
    case "sleep.inbed":
      return s.inBedMin;
    case "sleep.asleep":
      return s.asleepMin;
    case "sleep.core":
    case "sleep.deep":
    case "sleep.rem":
    case "sleep.awake": {
      if (s.asleepMin === null) return null;
      return s.stagesMin[metric.slice(6) as SleepStage] ?? 0;
    }
    case "sleep.onset":
      return s.onsetClock;
    case "sleep.wake":
      return s.wakeClock;
    case "sleep.efficiency":
      return s.efficiency;
    case "sleep.midpoint":
      return s.onsetClock === null || s.wakeClock === null ? null : (s.onsetClock + s.wakeClock) / 2;
    case "sleep.waso":
      return s.wasoMin;
    case "sleep.awakenings":
      return s.asleepMin === null ? null : s.awakenings;
    default:
      return null;
  }
}

/** Stage metrics whose night value adds the split sessions to the main one (as the real core does). */
const SUMMED_SLEEP = new Set(["sleep.inbed", "sleep.asleep", "sleep.core", "sleep.deep", "sleep.rem", "sleep.awake", "sleep.waso", "sleep.awakenings"]);

/**
 * The real core's labelling (src/derive/sleep.ts): per date, the non-nap session with the most
 * sleep is "main" and any other is "split"; ids are ev:sleep:<date>, ev:sleep:<date>:split and
 * ev:nap:<date>, with ":2", ":3" for repeats. Returns new records; cached ones are not mutated.
 */
function labelSessions(recs: SessionRec[]): SessionRec[] {
  const best = new Map<string, SessionRec>();
  for (const r of recs) {
    if (r.session.kind === "nap") continue;
    const cur = best.get(r.session.date);
    if (!cur || (r.session.asleepMin ?? 0) > (cur.session.asleepMin ?? 0)) best.set(r.session.date, r);
  }
  const seen = new Map<string, number>();
  return recs.map((r) => {
    const s = r.session;
    const kind: SleepSession["kind"] = s.kind === "nap" ? "nap" : best.get(s.date) === r ? "main" : "split";
    const base = kind === "nap" ? `ev:nap:${s.date}` : kind === "split" ? `ev:sleep:${s.date}:split` : `ev:sleep:${s.date}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    const id = n === 0 ? base : `${base}:${n + 1}`;
    if (id === s.id && kind === s.kind) return r;
    return { ...r, session: { ...s, id, kind } };
  });
}

function deriveSession(raw: RawSleep, zone: string, rule: Settings["sleepDateRule"], napRule: Settings["napWindow"], unitDay: number, snapEnd: number): SessionRec | null {
  const ivs = raw.intervals.filter((i) => i.end <= snapEnd);
  if (!ivs.length) return null;
  let start = Infinity;
  let end = -Infinity;
  let inBedSec = 0;
  let hasInBed = false;
  const stageSec: Partial<Record<SleepStage, number>> = {};
  let watchSec = 0;
  let first: number | null = null;
  let last: number | null = null;
  for (const iv of ivs) {
    start = Math.min(start, iv.start);
    end = Math.max(end, iv.end);
    const len = iv.end - iv.start;
    if (iv.stage === "in_bed") {
      inBedSec += len;
      hasInBed = true;
      continue;
    }
    stageSec[iv.stage] = (stageSec[iv.stage] ?? 0) + len;
    if (iv.src === WATCH) watchSec += len;
    if (STAGES_ASLEEP.has(iv.stage)) {
      if (first === null) first = iv.start;
      last = iv.end;
    }
  }
  if (!hasInBed) inBedSec = end - start;
  let asleepSec = 0;
  for (const st of ["core", "deep", "rem", "asleep"] as SleepStage[]) asleepSec += stageSec[st] ?? 0;
  let awakenings = 0;
  let wasoSec = 0;
  if (first !== null && last !== null) {
    for (const iv of ivs) {
      if (iv.stage === "awake" && iv.start >= first && iv.end <= last) {
        awakenings++;
        wasoSec += iv.end - iv.start;
      }
    }
  }
  const wakeT = last ?? end;
  // A nap is shorter than the nap window's limit and starts inside it; it belongs to the date it
  // starts. Anything else is overnight sleep (main or split), dated by waking.
  const lt0 = utcToLocal(zone, start);
  const startMin = lt0.secondOfDay / 60;
  const isNap = end - start < napRule.maxHours * 3600 && startMin >= napRule.earliestMin && startMin < napRule.latestMin;
  const date = !isNap ? (rule === "wake_date" ? localDayOf(zone, wakeT - 1) : localDayOf(zone, start)) : localDayOf(zone, start);
  const refDay = !isNap ? localDayOf(zone, wakeT - 1) - 1 : date;
  const clock = (t: number) => {
    const lt = utcToLocal(zone, t);
    return (lt.dayNumber - refDay) * 1440 + lt.secondOfDay / 60;
  };
  const stagesMin: Partial<Record<SleepStage, number>> = {};
  for (const [st, sec] of Object.entries(stageSec)) stagesMin[st as SleepStage] = sec! / 60;
  const asleepMin = first === null ? null : asleepSec / 60;
  const inBedMin = inBedSec / 60;
  const iso = isoDate(date);
  const id = isNap ? `ev:nap:${iso}` : `ev:sleep:${iso}`;
  const intervals: SleepInterval[] = ivs.map((i) => ({ start: i.start, end: i.end, stage: i.stage, source: SOURCE_IDS[i.src]! }));
  const session: SleepSession = {
    id,
    date: iso,
    kind: isNap ? "nap" : "main",
    start,
    end,
    inBedMin,
    asleepMin,
    stagesMin: asleepMin === null ? {} : stagesMin,
    awakenings,
    wasoMin: first === null ? null : wasoSec / 60,
    efficiency: asleepMin === null || inBedMin <= 0 ? null : asleepMin / inBedMin,
    onsetClock: first === null ? null : clock(first),
    wakeClock: last === null ? null : clock(last),
    primarySource: watchSec > 0 ? SOURCE_IDS[WATCH]! : SOURCE_IDS[PHONE]!,
    intervals,
  };
  return { session, coverage: inBedSec > 0 ? Math.min(1, watchSec / inBedSec) : 0, unitDay };
}

function logLabel(e: LogEntry): string {
  const v = e.value;
  switch (e.kind) {
    case "rating":
      return `${e.key[0]!.toUpperCase()}${e.key.slice(1)} ${String(v)} of 10`;
    case "tag":
      if (e.key === "caffeine") return `Caffeine: ${String(v)} ${v === 1 ? "cup" : "cups"}`;
      if (e.key === "alcohol") return `Alcohol: ${String(v)} ${v === 1 ? "drink" : "drinks"}`;
      return `Tag: ${e.key}`;
    case "strength":
      return "Strength log";
    case "climb":
      return `Bouldering, top grade ${String(v)}`;
    case "symptom":
      return `${e.key[0]!.toUpperCase()}${e.key.slice(1)} (${String(v)} of 5)`;
    default:
      return typeof v === "string" ? v : e.key;
  }
}

/** A loop of running route around a park in Sydney, sampled every 5 seconds. */
function makeRoute(raw: RawWorkout, distanceM: number, r: { next(): number; normal(): number }) {
  const n = Math.max(2, Math.floor((raw.end - raw.start) / 5));
  const lat = new Float64Array(n);
  const lon = new Float64Array(n);
  const ele = new Float32Array(n);
  const t = new Float64Array(n);
  const cLat = -33.8985;
  const cLon = 151.2335;
  const loopM = 3600;
  const laps = distanceM / loopM;
  const rLat = loopM / (2 * Math.PI) / 111_320;
  const rLon = rLat / Math.cos((cLat * Math.PI) / 180);
  const phase = r.next() * Math.PI * 2;
  for (let i = 0; i < n; i++) {
    const f = i / (n - 1);
    const a = phase + f * laps * 2 * Math.PI;
    const wobble = 1 + 0.08 * Math.sin(a * 3) + r.normal() * 0.002;
    lat[i] = Math.round((cLat + rLat * Math.sin(a) * wobble) * 1e6) / 1e6;
    lon[i] = Math.round((cLon + rLon * 1.3 * Math.cos(a) * wobble) * 1e6) / 1e6;
    ele[i] = Math.round((38 + 9 * Math.sin(a + 1.1) + r.normal() * 0.3) * 10) / 10;
    t[i] = raw.start + i * 5;
  }
  return { lat, lon, ele, t };
}

export function stableHex(text: string): string {
  return hex8(hash32(text));
}
