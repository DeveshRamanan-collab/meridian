/**
 * Bootstrap-t intervals and tests for statistics resampled by whole weeks (NOTES.md N28). The
 * standard error is the spread of the week-block replicates, scaled by √(G/(G−1)) for G weeks
 * (the bootstrap's variance of a mean of G clusters is (G−1)/G of the unbiased one); the
 * interval and the two-sided p-value both use Student's t with G − 1 degrees of freedom, so an
 * interval excludes 0 exactly when p < 1 − level. This is the same widening as N4's
 * `fewBlocksFactor`, written as a test.
 */
import { tQuantile, tTwoSided } from "./special";

export interface WeekT {
  estimate: number;
  low: number;
  high: number;
  level: number;
  se: number;
  p: number;
  df: number;
}

/** Fewer finite replicates than this, or fewer than 3 weeks, give NaN for the interval and p. */
const MIN_REPLICATES = 20;

export function weekT(estimate: number, reps: ArrayLike<number>, weeks: number, level = 0.95): WeekT {
  const df = weeks - 1;
  let n = 0;
  let mean = 0;
  let m2 = 0;
  for (let i = 0; i < reps.length; i++) {
    const v = reps[i];
    if (!Number.isFinite(v)) continue;
    n++;
    const d = v - mean;
    mean += d / n;
    m2 += d * (v - mean);
  }
  const none = { estimate, low: NaN, high: NaN, level, se: NaN, p: NaN, df };
  if (!Number.isFinite(estimate) || df < 2 || n < MIN_REPLICATES) return none;
  const se = Math.sqrt(m2 / (n - 1)) * Math.sqrt(weeks / (weeks - 1));
  if (!Number.isFinite(se)) return none;
  if (se === 0) return { estimate, low: estimate, high: estimate, level, se, p: estimate === 0 ? 1 : 0, df };
  const t = tQuantile(1 - (1 - level) / 2, df);
  return { estimate, low: estimate - t * se, high: estimate + t * se, level, se, p: tTwoSided(estimate / se, df), df };
}

/**
 * Week multiplicities of one bootstrap replicate: G weeks drawn with replacement, as counts per
 * week, so a statistic built from per-week sums is a weighted sum.
 */
export function drawWeeks(G: number, rng: { int(n: number): number }, into: Float64Array): Float64Array {
  into.fill(0);
  for (let k = 0; k < G; k++) into[rng.int(G)] += 1;
  return into;
}
