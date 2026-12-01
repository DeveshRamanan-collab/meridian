/**
 * "Your normal" as a band behind a series (PLAN.md 10.4, 19.1): for each day or week bin, the
 * median of the bins before it over the baseline window, with one robust spread either side
 * (1.4826 times the median absolute deviation, which equals the standard deviation for normally
 * distributed values), floored at zero when no value in the window is negative. The bin itself is
 * never in its own baseline. A bin whose window holds too
 * few values has no band (NaN), so the band starts once there is enough history.
 *
 * Both cores compute it the same way from two series slices at the same step: the one the chart
 * asked for, and one that starts a window earlier. Plain data in and out.
 */
import type { BaselineBand, MetricKind, SeriesSlice } from "../contracts/types";

/** Whether a measure's bins are banded as totals: the same kinds a lane draws as bars of sums. */
export const bandsTotals = (kind: MetricKind): boolean => kind === "cumulative" || kind === "interval" || kind === "category";

/** The bin's value as a lane draws it: a total for summed measures, else the mean of the bin's samples. */
export function binValues(s: SeriesSlice, total: boolean): Float64Array {
  const out = new Float64Array(s.count.length).fill(NaN);
  for (let i = 0; i < out.length; i++) {
    const c = s.count[i]!;
    if (c > 0 && Number.isFinite(s.sum[i]!)) out[i] = total ? s.sum[i]! : s.sum[i]! / c;
  }
  return out;
}

const startOf = (s: SeriesSlice, i: number) => s.starts?.[i] ?? s.t0 + i * s.step;

function medianOf(a: number[]): number {
  const s = a.slice().sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export interface BandOptions {
  /** Summed measures (steps, energy, sleep, stand hours) band their totals; others band their means. */
  total: boolean;
  /** The baseline window in days (Settings.baselineDays). */
  baselineDays: number;
}

/** The earliest start a band's wide slice needs: a window of bins before `start`, plus two for uneven days. */
export function wideStart(start: number, step: 86400 | 604800, baselineDays: number): number {
  return start - (windowBins(step, baselineDays) + 2) * step;
}

/** A problem with a band query, as a sentence; null when it is fine. */
export function bandQueryProblem(step: unknown, baselineDays: unknown): string | null {
  if (step !== 86400 && step !== 604800) return "A baseline band has day (86400) and week (604800) steps only: a daily normal stretched across hours would hide the daily rhythm.";
  if (baselineDays !== undefined && !(Number.isInteger(baselineDays) && (baselineDays as number) >= 7 && (baselineDays as number) <= 365)) return "baselineDays must be a whole number of days from 7 to 365.";
  return null;
}

/** The bins a band of `step` needs before the asked range. */
export function windowBins(step: 86400 | 604800, baselineDays: number): number {
  return step === 86400 ? baselineDays : Math.ceil(baselineDays / 7);
}

/** The fewest earlier values a bin's band needs. */
export function bandNeed(step: 86400 | 604800, baselineDays: number): number {
  return Math.max(3, Math.round(windowBins(step, baselineDays) / 3));
}

/**
 * The band for `asked`'s bins. `wide` is the same metric and step over a range that starts at
 * least a window earlier and ends with `asked`.
 */
export function baselineBand(asked: SeriesSlice, wide: SeriesSlice, o: BandOptions): BaselineBand {
  const step = asked.step as 86400 | 604800;
  const n = asked.count.length;
  const values = binValues(wide, o.total);
  const first = n ? startOf(asked, 0) : NaN;
  let lead = 0;
  while (lead < wide.count.length && startOf(wide, lead) < first) lead++;
  const win = windowBins(step, o.baselineDays);
  const need = bandNeed(step, o.baselineDays);
  const center = new Float64Array(n).fill(NaN);
  const low = new Float64Array(n).fill(NaN);
  const high = new Float64Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    const at = lead + i;
    const prior: number[] = [];
    for (let j = Math.max(0, at - win); j < at; j++) if (Number.isFinite(values[j]!)) prior.push(values[j]!);
    if (prior.length < need) continue;
    const m = medianOf(prior);
    const spread = 1.4826 * medianOf(prior.map((x) => Math.abs(x - m)));
    center[i] = m;
    // a measure whose window never went below zero (every Health measure) cannot have a normal below it
    low[i] = prior.every((x) => x >= 0) ? Math.max(0, m - spread) : m - spread;
    high[i] = m + spread;
  }
  const unitWord = step === 86400 ? "days" : "weeks";
  const what = o.total ? (step === 86400 ? "daily totals" : "weekly totals") : step === 86400 ? "daily averages" : "weekly averages";
  return {
    metric: asked.metric,
    snapshot: asked.snapshot,
    unit: asked.unit,
    t0: asked.t0,
    step,
    starts: Float64Array.from({ length: n }, (_, i) => startOf(asked, i)),
    center,
    low,
    high,
    windowDays: o.baselineDays,
    words: `Your normal: for each ${step === 86400 ? "day" : "week"}, the median of the ${what} over the ${win} ${unitWord} before it (the ${o.baselineDays}-day baseline in Settings), with a band of one spread either side. The spread is 1.4826 times the median absolute deviation, which matches the standard deviation for normally distributed values. It stops at zero for a measure that never goes below it. A band needs at least ${need} earlier ${unitWord} with data.`,
  };
}
