/**
 * The smooth response curve (PLAN.md 19.10, A54): a local linear regression (LOESS with tricube
 * weights) of an outcome on a driver, evaluated only between the lowest and highest driver values
 * observed, never beyond them.
 *
 * The span (the share of days each local fit uses) is the one, of a few, whose fits best predict
 * the weeks left out of them. Its bands are split-conformal prediction bands for a single day. Each observation's residual
 * comes from a fit that left out its whole fold of weeks (days in the same week are not
 * independent), and the band at a point is set by the residuals of the quarter of observations nearest it,
 * so it widens where the outcome varies more and the level holds wherever the residuals near a
 * point are exchangeable. A monotone option projects the curve onto the nearest rising (or
 * falling) curve, weighted by how many observations are near each point.
 *
 * Pure: arrays in, the curve out.
 */
import { conformalOffsets } from "./conformal";
import { isotonicIncreasing } from "./regression";

/** Fewer days than this draw no curve. */
export const CURVE_MIN_DAYS = 20;

/** The spans tried, smoothest last so that it wins a tie. */
export const SPANS = [0.3, 0.45, 0.6, 0.8] as const;

export interface SmoothCurveOptions {
  /** Prediction band level, default 0.8. */
  level?: number;
  /** Share of the observations each local fit uses; by default the one of SPANS with the least cross-validated error. */
  span?: number;
  /** Points along the curve, default 41. */
  grid?: number;
  /** Constrain the curve to rise or to fall. */
  monotone?: "up" | "down" | null;
}

export interface SmoothCurve {
  points: { x: number; y: number; low: number; high: number }[];
  /** The observed driver range: the curve starts and stops here. */
  range: { min: number; max: number };
  /** Each observed driver value (to 0.1) and how many days had it. */
  rug: { x: number; n: number }[];
  level: number;
  /** The share of the observations each local fit used. */
  span: number;
  /** False when a band had too few nearby residuals for its level and used the extremes. */
  exact: boolean;
}

/** The half-open window [l, r) of the k values of sorted `X` nearest `x0`, and any tied with the farthest of them. */
export function nearestWindow(X: ArrayLike<number>, x0: number, k: number): [number, number] {
  const n = X.length;
  const want = Math.min(Math.max(1, k), n);
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (X[m]! < x0) lo = m + 1;
    else hi = m;
  }
  let l = lo;
  let r = lo;
  while (r - l < want) {
    if (l <= 0) r++;
    else if (r >= n) l--;
    else if (x0 - X[l - 1]! <= X[r]! - x0) l--;
    else r++;
  }
  // a value tied with the farthest one is just as near: leaving it out would depend on the order
  const h = Math.max(x0 - X[l]!, X[r - 1]! - x0);
  while (l > 0 && x0 - X[l - 1]! <= h) l--;
  while (r < n && X[r]! - x0 <= h) r++;
  return [l, r];
}

/** The local linear fit at `x0` from the k nearest of sorted `X` (with `Y` alongside), tricube-weighted. */
export function localLinear(X: ArrayLike<number>, Y: ArrayLike<number>, x0: number, k: number): number {
  const [l, r] = nearestWindow(X, x0, k);
  const h = Math.max(x0 - X[l]!, X[r - 1]! - x0);
  let sw = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (let i = l; i < r; i++) {
    const dx = X[i]! - x0;
    // every point in the window counts a little, the farthest included
    const u = h > 0 ? Math.abs(dx) / (h * 1.0001) : 0;
    const t = 1 - u * u * u;
    const w = t * t * t;
    sw += w;
    sx += w * dx;
    sy += w * Y[i]!;
    sxx += w * dx * dx;
    sxy += w * dx * Y[i]!;
  }
  const mx = sx / sw;
  const my = sy / sw;
  const vxx = sxx / sw - mx * mx;
  if (!(vxx > 1e-9 * (h * h + 1e-12))) return my;
  const b = (sxy / sw - mx * my) / vxx;
  return my - b * mx;
}

/**
 * The curve of `ys` against `xs`, with `fold` grouping observations that are left out together
 * (whole weeks). Null with fewer than CURVE_MIN_DAYS observations.
 */
export function smoothCurve(xs: ArrayLike<number>, ys: ArrayLike<number>, fold: ArrayLike<number>, o: SmoothCurveOptions = {}): SmoothCurve | null {
  const n = xs.length;
  if (n < CURVE_MIN_DAYS) return null;
  const level = o.level ?? 0.8;
  const G = Math.max(2, o.grid ?? 41);
  const order = Array.from({ length: n }, (_, i) => i).sort((i, j) => xs[i]! - xs[j]! || i - j);
  const X = Float64Array.from(order, (i) => xs[i]!);
  const Y = Float64Array.from(order, (i) => ys[i]!);
  const F = Int32Array.from(order, (i) => fold[i]!);
  const kOf = (span: number, m: number) => Math.min(m, Math.max(10, Math.ceil(span * m)));

  // cross-validated residuals: each fold predicted by a fit on the others
  const folds: { rows: number[]; X: Float64Array; Y: Float64Array }[] = [];
  for (const f of new Set(F)) {
    const keep: number[] = [];
    const rows: number[] = [];
    for (let i = 0; i < n; i++) (F[i] !== f ? keep : rows).push(i);
    if (keep.length >= 10) folds.push({ rows, X: Float64Array.from(keep, (i) => X[i]!), Y: Float64Array.from(keep, (i) => Y[i]!) });
  }
  const residualsFor = (span: number) => {
    const r = new Float64Array(n).fill(NaN);
    for (const t of folds) {
      const kt = kOf(span, t.X.length);
      for (const i of t.rows) r[i] = Y[i]! - localLinear(t.X, t.Y, X[i]!, kt);
    }
    return r;
  };
  const meanSquare = (r: Float64Array) => {
    let s = 0;
    let m = 0;
    for (const v of r) if (Number.isFinite(v)) (s += v * v), m++;
    return m ? s / m : Infinity;
  };
  let span = o.span ?? SPANS[SPANS.length - 1];
  let resid = residualsFor(span);
  if (o.span === undefined) {
    // the smoothest span unless a rougher one predicts held-out weeks better
    let best = meanSquare(resid);
    for (const s of SPANS.slice(0, -1)) {
      const r = residualsFor(s);
      const e = meanSquare(r);
      if (e < best) (best = e), (span = s), (resid = r);
    }
  }

  const min = X[0]!;
  const max = X[n - 1]!;
  const gx = min === max ? [min] : Array.from({ length: G }, (_, g) => (g === G - 1 ? max : min + ((max - min) * g) / (G - 1)));
  const k = kOf(span, n);
  let fit = gx.map((x0) => localLinear(X, Y, x0, k));
  if (o.monotone) {
    // weighted by the observations nearest each point, so sparse stretches give way first
    const w = gx.map(() => 0.5);
    for (let i = 0; i < n; i++) w[gx.length > 1 ? Math.round(((X[i]! - min) / (max - min)) * (gx.length - 1)) : 0]! += 1;
    fit = o.monotone === "up" ? Array.from(isotonicIncreasing(fit, w)) : Array.from(isotonicIncreasing(fit.map((v) => -v), w), (v) => -v);
  }
  // each band from the residuals of the quarter of days nearest it (at least 20), whatever the span
  const kr = Math.min(n, Math.max(20, Math.ceil(0.25 * n)));
  let exact = true;
  const points = gx.map((x0, g) => {
    const [l, r] = nearestWindow(X, x0, kr);
    const off = conformalOffsets(resid.subarray(l, r), level);
    if (!off.exact) exact = false;
    const y = fit[g]!;
    return { x: x0, y, low: y + (Number.isFinite(off.low) ? off.low : 0), high: y + (Number.isFinite(off.high) ? off.high : 0) };
  });

  const rug: { x: number; n: number }[] = [];
  for (let i = 0; i < n; i++) {
    const v = Math.round(X[i]! * 10) / 10;
    const last = rug[rug.length - 1];
    if (last && last.x === v) last.n++;
    else rug.push({ x: v, n: 1 });
  }
  return { points, range: { min, max }, rug, level, span, exact };
}
