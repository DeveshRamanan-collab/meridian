/**
 * The two comparisons the insight lifecycle makes (NOTES I2): a difference of means with Welch's
 * interval, and one value against a set of usual values (a prediction-interval test, for a single
 * week against the weeks before it). Plain arithmetic on the t distribution of the engine's
 * special functions; no randomness, so an evaluation repeats exactly.
 */
import { tCdf, tQuantile, tTwoSided } from "../engine/stats/special";
import { mean, variance } from "../util/num";

export interface Difference {
  estimate: number;
  low: number;
  high: number;
  /** Two-sided. */
  p: number;
  /** One-sided in the direction asked (`sameWay`), when given. */
  pSameWay: number;
  df: number;
}

const LEVEL = 0.95;

function finish(estimate: number, se: number, df: number, dir: 1 | -1): Difference {
  if (!(se > 0)) {
    // no spread at all: the difference is exact
    const same = estimate * dir > 0;
    return { estimate, low: estimate, high: estimate, p: estimate === 0 ? 1 : 0, pSameWay: estimate === 0 ? 0.5 : same ? 0 : 1, df };
  }
  const t = estimate / se;
  const half = tQuantile(0.5 + LEVEL / 2, df) * se;
  const pSameWay = dir > 0 ? 1 - tCdf(t, df) : tCdf(t, df);
  return { estimate, low: estimate - half, high: estimate + half, p: tTwoSided(t, df), pSameWay, df };
}

/**
 * mean(a) − mean(b) with Welch's standard error and Welch–Satterthwaite degrees of freedom. Null
 * when either side has fewer than two values. `dir` is the direction the one-sided p-value asks
 * about (+1: a is higher).
 */
export function welch(a: number[], b: number[], dir: 1 | -1 = 1): Difference | null {
  if (a.length < 2 || b.length < 2) return null;
  const va = variance(a) / a.length;
  const vb = variance(b) / b.length;
  const se = Math.sqrt(va + vb);
  const df = se > 0 ? (va + vb) ** 2 / ((va * va) / (a.length - 1) + (vb * vb) / (b.length - 1)) : a.length + b.length - 2;
  return finish(mean(a) - mean(b), se, Math.max(1, df), dir);
}

/**
 * One value (or the mean of a few) against `b`: x − mean(b), with the spread a new value of b
 * would have (sd(b)·√(1/m + 1/k), m values averaged, k usual values) and k − 1 degrees of
 * freedom. Null with fewer than three usual values.
 */
export function againstUsual(x: number[], b: number[], dir: 1 | -1 = 1): Difference | null {
  if (!x.length || b.length < 3) return null;
  const sd = Math.sqrt(variance(b));
  const se = sd * Math.sqrt(1 / x.length + 1 / b.length);
  return finish(mean(x) - mean(b), se, b.length - 1, dir);
}

/** a when it has two or more values, else the single-value test: the weekly comparison of a change. */
export function compareWeeks(since: number[], usual: number[], dir: 1 | -1): Difference | null {
  return since.length >= 2 ? (welch(since, usual, dir) ?? againstUsual(since, usual, dir)) : againstUsual(since, usual, dir);
}
