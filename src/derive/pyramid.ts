/**
 * Pre-aggregated levels per metric (PLAN.md 17.3): 5 minutes, 1 hour, 1 local day and 1 local
 * week (plus the 1-minute series of cumulative types, which `cumulative.ts` builds).
 *
 * Each bin holds count, sum, sum of squares, minimum, maximum, last value and coverage: how fully
 * the bin was recorded, against how fully this measure is usually recorded (NOTES.md D6). A
 * 5-minute or hour bin with data is 1. A day is the share of its hours with data against the
 * measure's usual number of hours a day (the median over days with data), so a watch worn as
 * usual gives 1 whether it records heart rate in 24 hours or steps in 14, and a once-a-day
 * reading such as resting heart rate gives 1 on the day it exists. A week is the sum of its
 * days' coverage against the usual number of days a week with data, so a weekly weigh-in gives
 * 1 for a week with one. Levels are sparse (only bins with data are
 * stored), so a weight series with one reading a week costs a few kilobytes at every level and
 * ten years of heart rate costs what its hours cost. `sliceLevel` turns a range of a level into
 * the dense arrays a chart reads.
 *
 * Bins up to an hour are fixed widths on the UTC line; hour bins are shifted so they start on the
 * local hour in zones with half-hour offsets. Day and week bins are the display zone's real
 * calendar days, so a daylight-saving day has 23 or 25 hours (PLAN.md 18).
 */

import { weekStartOf, ZoneCursor } from "../util/tz";
import { DayClock } from "./clock";

export const LEVEL_STEPS = [300, 3600, 86400, 604800] as const;
export type LevelStep = (typeof LEVEL_STEPS)[number] | 60;

export interface Level {
  step: LevelStep;
  n: number;
  /**
   * Bin key: `floor((t + align) / step)` up to an hour; the local day number for days; the
   * local day number of the week's first day for weeks.
   */
  key: Int32Array;
  /** UTC second at which each bin starts. */
  start: Float64Array;
  count: Uint32Array;
  sum: Float64Array;
  sumsq: Float64Array;
  min: Float64Array;
  max: Float64Array;
  last: Float64Array;
  coverage: Float32Array;
}

export interface LevelOptions {
  /** The home (display) zone: hour bins align to its hours. */
  zone: string;
  /** Local days; defaults to the home zone's calendar. */
  clock?: DayClock;
  /** Monday = 0 (default) … Sunday = 6. */
  firstWeekday?: number;
}

/** Accumulates points that arrive in non-decreasing bin order into a sparse level. */
class LevelBuilder {
  n = 0;
  private cap = 256;
  key = new Int32Array(this.cap);
  start = new Float64Array(this.cap);
  count = new Uint32Array(this.cap);
  sum = new Float64Array(this.cap);
  sumsq = new Float64Array(this.cap);
  min = new Float64Array(this.cap);
  max = new Float64Array(this.cap);
  last = new Float64Array(this.cap);
  /** Distinct sub-units (hours of a day, days of a week) with data; turned into coverage at the end. */
  coverage = new Float32Array(this.cap);
  private cur = -1;
  private lastUnit = NaN;
  private units = 0;

  constructor(readonly step: LevelStep) {}

  /** `unit` numbers the part of the bin the point falls in (non-decreasing within a bin). */
  add(key: number, startOf: () => number, v: number, unit: number): void {
    if (this.cur < 0 || this.key[this.cur] !== key) {
      this.close();
      if (this.n === this.cap) this.grow();
      const i = (this.cur = this.n++);
      this.key[i] = key;
      this.start[i] = startOf();
      this.min[i] = Infinity;
      this.max[i] = -Infinity;
      this.units = 0;
      this.lastUnit = NaN;
    }
    const i = this.cur;
    this.count[i]++;
    this.sum[i] += v;
    this.sumsq[i] += v * v;
    if (v < this.min[i]!) this.min[i] = v;
    if (v > this.max[i]!) this.max[i] = v;
    this.last[i] = v;
    if (unit !== this.lastUnit) {
      this.units++;
      this.lastUnit = unit;
    }
  }

  private close(): void {
    if (this.cur < 0) return;
    this.coverage[this.cur] = this.units;
  }

  private grow(): void {
    const c = this.cap * 2;
    const g = <T extends Int32Array | Float64Array | Uint32Array | Float32Array>(a: T): T => {
      const b = new (a.constructor as new (n: number) => T)(c);
      b.set(a);
      return b;
    };
    this.key = g(this.key);
    this.start = g(this.start);
    this.count = g(this.count);
    this.sum = g(this.sum);
    this.sumsq = g(this.sumsq);
    this.min = g(this.min);
    this.max = g(this.max);
    this.last = g(this.last);
    this.coverage = g(this.coverage);
    this.cap = c;
  }

  finish(): Level {
    this.close();
    const n = this.n;
    return {
      step: this.step,
      n,
      key: this.key.slice(0, n),
      start: this.start.slice(0, n),
      count: this.count.slice(0, n),
      sum: this.sum.slice(0, n),
      sumsq: this.sumsq.slice(0, n),
      min: this.min.slice(0, n),
      max: this.max.slice(0, n),
      last: this.last.slice(0, n),
      coverage: this.coverage.slice(0, n),
    };
  }
}

/**
 * Builds the 5-minute, hour, day and week levels from points sorted by time. Each point is a
 * value at an instant; for cumulative metrics the points are the resolved minutes.
 */
export function buildLevels(t: Float64Array, v: Float64Array, n: number, opts: LevelOptions): Level[] {
  const firstWeekday = opts.firstWeekday ?? 0;
  const cursor = new ZoneCursor(opts.zone);
  const clock = opts.clock ?? new DayClock(opts.zone);
  const m5 = new LevelBuilder(300);
  const h1 = new LevelBuilder(3600);
  const d1 = new LevelBuilder(86400);
  const w1 = new LevelBuilder(604800);
  for (let i = 0; i < n; i++) {
    const ti = t[i]!;
    const vi = v[i]!;
    const align = hourAlign(cursor.offset(ti));
    const k5 = Math.floor(ti / 300);
    m5.add(k5, () => k5 * 300, vi, 0);
    const kh = Math.floor((ti + align) / 3600);
    h1.add(kh, () => kh * 3600 - align, vi, 0);
    const day = clock.day(ti);
    d1.add(day, () => clock.dayStart(day), vi, kh);
    const wk = weekStartOf(day, firstWeekday);
    w1.add(wk, () => clock.dayStart(wk), vi, day);
  }
  const levels = [m5.finish(), h1.finish(), d1.finish(), w1.finish()];
  for (const l of levels.slice(0, 2)) l.coverage.fill(1);
  const [, , days, weeks] = levels as [Level, Level, Level, Level];
  // A day: hours with data against the usual hours a day.
  const usualHours = Math.max(1, median(days.coverage));
  for (let i = 0; i < days.n; i++) days.coverage[i] = Math.min(1, days.coverage[i]! / usualHours);
  // A week: its days' coverage against the usual days a week with data.
  const usualDays = Math.max(1, median(weeks.coverage));
  let d = 0;
  for (let w = 0; w < weeks.n; w++) {
    let sum = 0;
    const wk = weeks.key[w]!;
    while (d < days.n && days.key[d]! < wk) d++;
    for (; d < days.n && days.key[d]! < wk + 7; d++) sum += days.coverage[d]!;
    weeks.coverage[w] = Math.min(1, sum / usualDays);
  }
  return levels;
}

/** The median of a non-empty list (0 for an empty one). */
function median(a: Float32Array): number {
  if (!a.length) return 0;
  const s = Float32Array.from(a).sort();
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Seconds past the UTC hour at which the zone's local hours start (1800 in a +10:30 zone). */
function hourAlign(offset: number): number {
  return ((offset % 3600) + 3600) % 3600;
}

/** Index of the first bin whose key is >= `key` (binary search). */
export function lowerBound(keys: Int32Array, n: number, key: number): number {
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid]! < key) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Dense arrays for the bins of `level` that overlap [from, to). Empty bins have count 0 and NaN values. */
export interface DenseSlice {
  t0: number;
  step: number;
  count: Uint32Array;
  sum: Float64Array;
  min: Float64Array;
  max: Float64Array;
  last: Float64Array;
  coverage: Float32Array;
  /** UTC start of each bin (days and weeks are not all the same length). */
  starts: Float64Array;
}

export function sliceLevel(level: Level, from: number, to: number, opts: LevelOptions): DenseSlice {
  const cursor = new ZoneCursor(opts.zone);
  const clock = opts.clock ?? new DayClock(opts.zone);
  let k0: number;
  let k1: number; // exclusive
  let stride = 1;
  let startOf: (k: number) => number;
  if (level.step <= 3600) {
    const align = level.step === 3600 ? hourAlign(cursor.offset(from)) : 0;
    k0 = Math.floor((from + align) / level.step);
    k1 = Math.ceil((to + align) / level.step);
    startOf = (k) => k * level.step - align;
  } else if (level.step === 86400) {
    k0 = clock.day(from);
    k1 = clock.day(to - 1e-6) + 1;
    startOf = (k) => clock.dayStart(k);
  } else {
    const fw = opts.firstWeekday ?? 0;
    k0 = weekStartOf(clock.day(from), fw);
    k1 = weekStartOf(clock.day(to - 1e-6), fw) + 7;
    stride = 7;
    startOf = (k) => clock.dayStart(k);
  }
  const len = Math.max(0, Math.round((k1 - k0) / stride));
  const out: DenseSlice = {
    t0: startOf(k0),
    step: level.step,
    count: new Uint32Array(len),
    sum: new Float64Array(len).fill(NaN),
    min: new Float64Array(len).fill(NaN),
    max: new Float64Array(len).fill(NaN),
    last: new Float64Array(len).fill(NaN),
    coverage: new Float32Array(len),
    starts: new Float64Array(len),
  };
  for (let b = 0; b < len; b++) out.starts[b] = level.step <= 3600 ? out.t0 + b * level.step : startOf(k0 + b * stride);
  for (let i = lowerBound(level.key, level.n, k0); i < level.n && level.key[i]! < k1; i++) {
    const b = Math.round((level.key[i]! - k0) / stride);
    out.count[b] = level.count[i]!;
    out.sum[b] = level.sum[i]!;
    out.min[b] = level.min[i]!;
    out.max[b] = level.max[i]!;
    out.last[b] = level.last[i]!;
    out.coverage[b] = level.coverage[i]!;
  }
  return out;
}
