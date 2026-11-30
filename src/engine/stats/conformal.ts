/**
 * Split-conformal prediction intervals (PLAN.md 19.9): the interval around a new prediction is
 * set by out-of-sample residuals on calibration data, so an advertised 80% band contains about
 * 80% of outcomes whenever the residuals are exchangeable, whatever the model.
 */

/**
 * The finite-sample conformal quantile of nonnegative scores: the ⌈(n + 1)(1 − α)⌉-th smallest.
 * Infinity when there are too few scores to promise 1 − α.
 */
export function conformalQuantile(scores: ArrayLike<number>, alpha: number): number {
  const s = Float64Array.from(scores).filter(Number.isFinite).sort();
  const n = s.length;
  const k = Math.ceil((n + 1) * (1 - alpha));
  if (n === 0 || k > n) return Infinity;
  return s[Math.max(1, k) - 1];
}

/**
 * Asymmetric split-conformal offsets from signed residuals (actual − predicted): the interval is
 * [prediction + low, prediction + high] with low the ⌊(n + 1)α/2⌋-th smallest residual and high
 * the ⌈(n + 1)(1 − α/2)⌉-th smallest. With too few residuals for the level, the extreme residual
 * is used and `exact` is false.
 */
export function conformalOffsets(residuals: ArrayLike<number>, level: number): { low: number; high: number; exact: boolean; n: number } {
  const r = Float64Array.from(residuals).filter(Number.isFinite).sort();
  const n = r.length;
  if (n === 0) return { low: NaN, high: NaN, exact: false, n };
  const a = (1 - level) / 2;
  const kl = Math.floor((n + 1) * a);
  const kh = Math.ceil((n + 1) * (1 - a));
  const exact = kl >= 1 && kh <= n;
  return { low: r[Math.min(n, Math.max(1, kl)) - 1], high: r[Math.min(n, Math.max(1, kh)) - 1], exact, n };
}
