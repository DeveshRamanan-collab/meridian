/**
 * Weekday-adjusted rank association between two daily series at a lag (PLAN.md 19.6: "Spearman
 * and partial rank correlations between daily features at lags from 0 to 7 days, controlling for
 * weekday"). Used by the relationship map (A10) and by the reproduction check on later weeks (A49).
 *
 * Each series is ranked once over the window (mid-ranks for ties, missing days left out). For a
 * lag, the pairs are (x on day d, y on day d + lag) with both days in the window; within the pairs,
 * each side's ranks are centred on their weekday mean (the weekday of d), which is the partial
 * correlation given seven weekday groups; ρ is the correlation of the centred ranks.
 *
 * Consecutive days are not independent. The p-value and the interval use an effective number of
 * pairs from Bartlett's formula, n_eff = n / (1 + 2 Σ_k r_x(k) r_y(k)) over lags k = 1 … K, where
 * r(k) is the autocorrelation of each series' weekday-centred ranks across the window; capped at n.
 * The t test has n_eff − 1 − g degrees of freedom and the Fisher-z interval a standard error of
 * 1 / √(n_eff − 2 − g), for g weekday groups present (g − 1 covariates).
 */
import { ranks } from "../../util/num";
import { normInv } from "../../util/num";
import { weekdayOf } from "../../util/tz";
import { tTwoSided } from "./special";

/** Pairs needed by default before a lag is tested; fewer gives p = 1. */
export const MIN_ASSOCIATION_PAIRS = 30;
/** Autocorrelation lags summed in Bartlett's formula. */
export const ACF_LAGS = 10;

/** One series over a window of consecutive days, ready for association tests. */
export interface PreparedSeries {
  /** Day number of index 0. */
  first: number;
  /** Mid-ranks over the window (NaN where the day has no value). */
  ranks: Float64Array;
  /** Autocorrelations of the weekday-centred ranks at lags 1 … ACF_LAGS. */
  acf: Float64Array;
  /** Days with a value. */
  days: number;
}

export interface Association {
  lag: number;
  rho: number;
  /** Pairs used. */
  n: number;
  /** Effective number of independent pairs. */
  nEff: number;
  /** Two-sided p-value. */
  p: number;
  /** 95% interval for ρ. */
  low: number;
  high: number;
}

/** Ranks `values` (index i is day `first + i`) and measures their autocorrelation after weekday centring. */
export function prepareSeries(values: ArrayLike<number>, first: number): PreparedSeries {
  const r = ranks(values);
  const n = r.length;
  const sum = new Float64Array(7);
  const cnt = new Float64Array(7);
  let days = 0;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(r[i])) continue;
    const w = weekdayOf(first + i);
    sum[w] += r[i];
    cnt[w]++;
    days++;
  }
  const c = new Float64Array(n).fill(NaN);
  for (let i = 0; i < n; i++) if (Number.isFinite(r[i])) c[i] = r[i] - sum[weekdayOf(first + i)] / cnt[weekdayOf(first + i)];
  return { first, ranks: r, acf: autocorrelations(c, ACF_LAGS), days };
}

/** Autocorrelation at lags 1 … K of a series with gaps (pairs only where both days have a value). */
export function autocorrelations(c: ArrayLike<number>, K: number): Float64Array {
  const out = new Float64Array(K);
  let m = 0;
  let n = 0;
  for (let i = 0; i < c.length; i++) {
    if (Number.isFinite(c[i])) {
      m += c[i];
      n++;
    }
  }
  if (n < 8) return out;
  m /= n;
  let den = 0;
  for (let i = 0; i < c.length; i++) if (Number.isFinite(c[i])) den += (c[i] - m) * (c[i] - m);
  if (!(den > 0)) return out;
  for (let k = 1; k <= K; k++) {
    let num = 0;
    let pairs = 0;
    for (let i = 0; i + k < c.length; i++) {
      const a = c[i];
      const b = c[i + k];
      if (Number.isFinite(a) && Number.isFinite(b)) {
        num += (a - m) * (b - m);
        pairs++;
      }
    }
    // scaled to the share of pairs present, so gaps do not shrink the estimate towards zero
    out[k - 1] = pairs >= 4 ? (num / den) * (n / pairs) : 0;
  }
  return out;
}

/** Bartlett's effective number of independent pairs for two series with autocorrelations ax, ay, capped at n. */
export function bartlettN(n: number, ax: ArrayLike<number>, ay: ArrayLike<number>): number {
  let s = 0;
  const K = Math.min(ax.length, ay.length);
  for (let k = 0; k < K; k++) s += ax[k] * ay[k];
  const f = 1 + 2 * s;
  if (!(f > 0)) return n;
  return Math.max(Math.min(3, n), Math.min(n, n / f));
}

/**
 * The weekday-adjusted rank association of x on day d with y on day d + lag, for d and d + lag in
 * the prepared window (both series prepared over the same days). Fewer than `minPairs` pairs (at
 * least 10) gives ρ = NaN and p = 1.
 */
export function lagAssociation(x: PreparedSeries, y: PreparedSeries, lag: number, minPairs: number = MIN_ASSOCIATION_PAIRS): Association {
  const rx = x.ranks;
  const ry = y.ranks;
  const N = Math.min(rx.length, ry.length);
  const sx = new Float64Array(7);
  const sy = new Float64Array(7);
  const cnt = new Float64Array(7);
  let n = 0;
  for (let i = 0; i + lag < N; i++) {
    const u = rx[i];
    const v = ry[i + lag];
    if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
    const w = weekdayOf(x.first + i);
    sx[w] += u;
    sy[w] += v;
    cnt[w]++;
    n++;
  }
  const none: Association = { lag, rho: NaN, n, nEff: n, p: 1, low: -1, high: 1 };
  if (n < Math.max(10, minPairs)) return none;
  let g = 0;
  for (let w = 0; w < 7; w++) {
    if (cnt[w] > 0) {
      g++;
      sx[w] /= cnt[w];
      sy[w] /= cnt[w];
    }
  }
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i + lag < N; i++) {
    const u = rx[i];
    const v = ry[i + lag];
    if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
    const w = weekdayOf(x.first + i);
    const a = u - sx[w];
    const b = v - sy[w];
    sxy += a * b;
    sxx += a * a;
    syy += b * b;
  }
  if (!(sxx > 0 && syy > 0)) return none;
  const rho = sxy / Math.sqrt(sxx * syy);
  const nEff = bartlettN(n, x.acf, y.acf);
  const df = nEff - 1 - g;
  if (!(df >= 2)) return { ...none, rho, nEff };
  const p = Math.abs(rho) >= 1 ? 0 : tTwoSided(rho * Math.sqrt(df / (1 - rho * rho)), df);
  const z = Math.atanh(Math.max(-0.999999, Math.min(0.999999, rho)));
  const h = normInv(0.975) / Math.sqrt(Math.max(1, nEff - 2 - g));
  return { lag, rho, n, nEff, p, low: Math.tanh(z - h), high: Math.tanh(z + h) };
}
