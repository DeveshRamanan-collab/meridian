/**
 * Robust location and scale: the "your normal" baseline (PLAN.md 19.1) and the noise scales the
 * change-point and pattern methods standardise with. Inputs may contain NaN (no data).
 */
import { finite, MAD_TO_SD, mad, median, quantileSorted } from "../../util/num";

export interface RobustSummary {
  n: number;
  median: number;
  /** 1.4826 × MAD, or the fallback below when the MAD is 0. */
  spread: number;
  /** "mad" normally; "mean_abs" when more than half the values are identical. */
  spreadRule: "mad" | "mean_abs";
}

/**
 * Median and a normal-consistent spread. When more than half the values tie (a MAD of 0, common
 * for whole-number metrics), the spread falls back to 1.2533 × the mean absolute deviation from
 * the median, which is also normal-consistent and is only 0 when every value is the same.
 */
export function robustSummary(xs: ArrayLike<number>): RobustSummary {
  const f = finite(xs);
  const n = f.length;
  if (n === 0) return { n, median: NaN, spread: NaN, spreadRule: "mad" };
  const m = median(f);
  const s = MAD_TO_SD * mad(f, m);
  if (s > 0) return { n, median: m, spread: s, spreadRule: "mad" };
  let a = 0;
  for (let i = 0; i < n; i++) a += Math.abs(f[i] - m);
  return { n, median: m, spread: (1.2533 * a) / n, spreadRule: "mean_abs" };
}

/** A scale that is never 0 or NaN: robust spread, then standard deviation, then 1. */
export function safeScale(xs: ArrayLike<number>): number {
  const s = robustSummary(xs).spread;
  if (s > 0 && Number.isFinite(s)) return s;
  const f = finite(xs);
  if (f.length > 1) {
    let m = 0;
    for (const v of f) m += v;
    m /= f.length;
    let ss = 0;
    for (const v of f) ss += (v - m) * (v - m);
    const sd = Math.sqrt(ss / (f.length - 1));
    if (sd > 0) return sd;
  }
  return 1;
}

/**
 * The day-to-day noise of a series, from successive differences of its finite values in order:
 * σ ≈ sd(differences) / √2. The differences' spread is the normal-consistent mean absolute
 * deviation after dropping gross outliers (beyond 5 robust spreads), so a few level shifts or
 * spikes barely move it and whole-number data are not rounded to a coarse MAD.
 */
export function diffNoise(values: ArrayLike<number>): number {
  const f = finite(values);
  if (f.length < 3) return NaN;
  const d = new Float64Array(f.length - 1);
  for (let i = 1; i < f.length; i++) d[i - 1] = f[i] - f[i - 1];
  const md = median(d);
  const coarse = MAD_TO_SD * mad(d, md);
  let s = 0;
  let n = 0;
  for (const v of d) {
    const a = Math.abs(v - md);
    if (coarse > 0 && a > 5 * coarse) continue;
    s += a;
    n++;
  }
  if (n === 0) return NaN;
  return (1.2533 * (s / n)) / Math.SQRT2;
}

/** Lag-1 autocorrelation of the values in order (NaN skipped, pairs only across adjacent entries). */
export function lag1(values: ArrayLike<number>): number {
  let m = 0;
  let n = 0;
  for (let i = 0; i < values.length; i++) {
    if (Number.isFinite(values[i])) {
      m += values[i];
      n++;
    }
  }
  if (n < 4) return 0;
  m /= n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < values.length; i++) {
    const a = values[i];
    if (!Number.isFinite(a)) continue;
    den += (a - m) * (a - m);
    const b = values[i + 1];
    if (i + 1 < values.length && Number.isFinite(b)) num += (a - m) * (b - m);
  }
  return den > 0 ? num / den : 0;
}

/** Running median with a centred window of `width` (odd) over the finite values in order. */
export function runningMedian(values: ArrayLike<number>, width: number): Float64Array {
  const n = values.length;
  const half = Math.floor(width / 2);
  const out = new Float64Array(n);
  const buf: number[] = [];
  for (let i = 0; i < n; i++) {
    buf.length = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(n - 1, i + half); j++) if (Number.isFinite(values[j])) buf.push(values[j]);
    buf.sort((a, b) => a - b);
    out[i] = quantileSorted(buf, 0.5);
  }
  return out;
}

/** Clamp each value to [lo, hi]; NaN stays NaN. */
export function winsorize(values: ArrayLike<number>, lo: number, hi: number): Float64Array {
  const out = new Float64Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    out[i] = Number.isFinite(v) ? (v < lo ? lo : v > hi ? hi : v) : NaN;
  }
  return out;
}
