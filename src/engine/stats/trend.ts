/**
 * Monotone trends (PLAN.md 19.2): the Theil–Sen slope with Sen's rank-based interval, and the
 * Mann–Kendall test with the Hamed–Rao (1998) variance correction for autocorrelation. The same
 * corrected variance widens the slope interval, so serial dependence affects both.
 */
import { normInv, ranks } from "../../util/num";
import { normTwoSided } from "./special";

export interface MannKendall {
  n: number;
  s: number;
  /** Var(S) under independence, corrected for ties. */
  varS: number;
  /** Var(S) after the Hamed–Rao correction (equal to varS when not applied). */
  varCorrected: number;
  /** n / n* from Hamed–Rao (≥ 1). */
  correction: number;
  /** Kendall's tau-a: S / (n(n−1)/2). */
  tau: number;
  z: number;
  p: number;
}

export interface TheilSen {
  slope: number;
  intercept: number;
  /** Every pairwise slope, sorted ascending. */
  slopes: Float64Array;
}

/** Theil–Sen slope of y on t (t strictly increasing, all finite). Intercept: median of y − slope·t. */
export function theilSen(t: ArrayLike<number>, y: ArrayLike<number>): TheilSen {
  const n = y.length;
  const slopes = new Float64Array((n * (n - 1)) / 2);
  let k = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const dt = t[j] - t[i];
      slopes[k++] = dt !== 0 ? (y[j] - y[i]) / dt : 0;
    }
  }
  slopes.sort();
  const slope = medianSorted(slopes);
  const r = new Float64Array(n);
  for (let i = 0; i < n; i++) r[i] = y[i] - slope * t[i];
  r.sort();
  return { slope, intercept: medianSorted(r), slopes };
}

function medianSorted(s: Float64Array): number {
  const n = s.length;
  if (n === 0) return NaN;
  return n % 2 ? s[(n - 1) / 2] : 0.5 * (s[n / 2 - 1] + s[n / 2]);
}

/** Mann–Kendall S and its variance under independence, with the tie correction. */
export function mannKendallS(y: ArrayLike<number>): { s: number; varS: number } {
  const n = y.length;
  let s = 0;
  for (let i = 0; i < n - 1; i++) {
    const yi = y[i];
    for (let j = i + 1; j < n; j++) {
      const d = y[j] - yi;
      s += d > 0 ? 1 : d < 0 ? -1 : 0;
    }
  }
  const sorted = Float64Array.from(y).sort();
  let tieTerm = 0;
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && sorted[j + 1] === sorted[i]) j++;
    const tcount = j - i + 1;
    if (tcount > 1) tieTerm += tcount * (tcount - 1) * (2 * tcount + 5);
    i = j + 1;
  }
  return { s, varS: (n * (n - 1) * (2 * n + 5) - tieTerm) / 18 };
}

/**
 * Hamed–Rao n/n*: detrend with the Sen slope, rank the residuals, and add the autocorrelations
 * of the ranks that are significant at 5% (|ρ_k| > 1.96/√n), weighted (n−k)(n−k−1)(n−k−2).
 * Lags run to 10·log10(n) (the usual autocorrelation window): summing every lag up to n lets
 * hundreds of noisy, mutually correlated far-lag estimates in, and since sample autocorrelations
 * over all lags sum to −1/2 they drag the factor toward 1 on exactly the series that need it.
 * Clamped at 1 so a negative autocorrelation never makes the test more confident than
 * independence would.
 */
export function hamedRaoFactor(t: ArrayLike<number>, y: ArrayLike<number>, slope: number): number {
  const n = y.length;
  if (n < 4) return 1;
  const det = new Float64Array(n);
  for (let i = 0; i < n; i++) det[i] = y[i] - slope * t[i];
  const r = ranks(det);
  let m = 0;
  for (let i = 0; i < n; i++) m += r[i];
  m /= n;
  let den = 0;
  for (let i = 0; i < n; i++) den += (r[i] - m) * (r[i] - m);
  if (!(den > 0)) return 1;
  const bound = 1.959963984540054 / Math.sqrt(n);
  let sum = 0;
  const maxLag = Math.min(n - 3, Math.ceil(10 * Math.log10(n)));
  for (let k = 1; k <= maxLag; k++) {
    let num = 0;
    for (let i = 0; i + k < n; i++) num += (r[i] - m) * (r[i + k] - m);
    const rho = num / den;
    if (Math.abs(rho) > bound) sum += (n - k) * (n - k - 1) * (n - k - 2) * rho;
  }
  const f = 1 + (2 / (n * (n - 1) * (n - 2))) * sum;
  return Math.max(1, f);
}

/** The Mann–Kendall test, two-sided, with the continuity correction and optional Hamed–Rao. */
export function mannKendall(t: ArrayLike<number>, y: ArrayLike<number>, opts: { hamedRao?: boolean; slope?: number } = {}): MannKendall {
  const n = y.length;
  const { s, varS } = mannKendallS(y);
  let correction = 1;
  if (opts.hamedRao !== false && n >= 4) {
    const slope = opts.slope ?? theilSen(t, y).slope;
    correction = hamedRaoFactor(t, y, slope);
  }
  const varCorrected = varS * correction;
  const z = varCorrected > 0 && s !== 0 ? (s - Math.sign(s)) / Math.sqrt(varCorrected) : 0;
  const pairs = (n * (n - 1)) / 2;
  return { n, s, varS, varCorrected, correction, tau: pairs > 0 ? s / pairs : 0, z, p: n >= 3 ? normTwoSided(z) : 1 };
}

/**
 * Sen's (1968) interval for the slope: with N ordered pairwise slopes and C = z·√Var(S), the
 * limits are the (N − C)/2-th and ((N + C)/2 + 1)-th slopes (1-based), interpolated.
 */
export function senInterval(slopes: Float64Array, varS: number, level = 0.95): { low: number; high: number } {
  const N = slopes.length;
  if (N === 0) return { low: NaN, high: NaN };
  const c = normInv(1 - (1 - level) / 2) * Math.sqrt(Math.max(0, varS));
  const at = (pos1: number): number => {
    const p = Math.min(N, Math.max(1, pos1)) - 1;
    const lo = Math.floor(p);
    const hi = Math.min(N - 1, lo + 1);
    return slopes[lo] + (p - lo) * (slopes[hi] - slopes[lo]);
  };
  return { low: at((N - c) / 2), high: at((N + c) / 2 + 1) };
}
