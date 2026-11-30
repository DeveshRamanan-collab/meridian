/**
 * Small regression tools: simple least squares, ridge regression on a handful of features
 * (forecast backtests, PLAN.md 19.9) and weighted isotonic regression by pool-adjacent-violators
 * (response-curve shapes, 19.10).
 */

/** Least-squares slope of y on x (finite, same length). NaN when x is constant. */
export function olsSlope(x: ArrayLike<number>, y: ArrayLike<number>): number {
  const n = x.length;
  if (n < 2) return NaN;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += x[i];
    my += y[i];
  }
  mx /= n;
  my /= n;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (x[i] - mx) * (x[i] - mx);
    sxy += (x[i] - mx) * (y[i] - my);
  }
  return sxx > 0 ? sxy / sxx : NaN;
}

/** Solves A x = b for a small symmetric positive-definite A (Cholesky). Returns null if not SPD. */
export function solveSpd(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const Lm = A.map(() => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i][j];
      for (let k = 0; k < j; k++) s -= Lm[i][k] * Lm[j][k];
      if (i === j) {
        if (!(s > 0)) return null;
        Lm[i][i] = Math.sqrt(s);
      } else Lm[i][j] = s / Lm[j][j];
    }
  }
  const z = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    let s = b[i];
    for (let k = 0; k < i; k++) s -= Lm[i][k] * z[k];
    z[i] = s / Lm[i][i];
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = z[i];
    for (let k = i + 1; k < n; k++) s -= Lm[k][i] * x[k];
    x[i] = s / Lm[i][i];
  }
  return x;
}

export interface RidgeModel {
  intercept: number;
  coef: number[];
  means: number[];
  scales: number[];
}

/**
 * Ridge regression with standardised features and an unpenalised intercept:
 * minimises Σ (y − a − Σ β_j z_j)² + λ Σ β_j² with z_j = (x_j − mean_j) / sd_j.
 * Constant features get a zero coefficient.
 */
export function fitRidge(X: number[][], y: number[], lambda: number): RidgeModel {
  const n = y.length;
  const p = X.length ? X[0].length : 0;
  const means = new Array<number>(p).fill(0);
  const scales = new Array<number>(p).fill(1);
  for (let j = 0; j < p; j++) {
    let m = 0;
    for (let i = 0; i < n; i++) m += X[i][j];
    m /= n || 1;
    let s = 0;
    for (let i = 0; i < n; i++) s += (X[i][j] - m) * (X[i][j] - m);
    const sd = Math.sqrt(s / Math.max(1, n - 1));
    means[j] = m;
    scales[j] = sd > 1e-12 ? sd : 0;
  }
  let my = 0;
  for (let i = 0; i < n; i++) my += y[i];
  my /= n || 1;
  const A = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const b = new Array<number>(p).fill(0);
  for (let i = 0; i < n; i++) {
    const z = X[i].map((v, j) => (scales[j] ? (v - means[j]) / scales[j] : 0));
    for (let j = 0; j < p; j++) {
      b[j] += z[j] * (y[i] - my);
      for (let k = 0; k <= j; k++) A[j][k] += z[j] * z[k];
    }
  }
  for (let j = 0; j < p; j++) {
    for (let k = 0; k < j; k++) A[k][j] = A[j][k];
    A[j][j] += lambda + (scales[j] ? 0 : 1);
  }
  const coef = (p ? solveSpd(A, b) : []) ?? new Array<number>(p).fill(0);
  return { intercept: my, coef, means, scales };
}

export function predictRidge(m: RidgeModel, x: number[]): number {
  let v = m.intercept;
  for (let j = 0; j < m.coef.length; j++) if (m.scales[j]) v += (m.coef[j] * (x[j] - m.means[j])) / m.scales[j];
  return v;
}

/** Weighted isotonic (non-decreasing) regression by pool-adjacent-violators. */
export function isotonicIncreasing(y: ArrayLike<number>, w: ArrayLike<number>): Float64Array {
  const n = y.length;
  const val: number[] = [];
  const wt: number[] = [];
  const len: number[] = [];
  for (let i = 0; i < n; i++) {
    val.push(y[i]);
    wt.push(w[i]);
    len.push(1);
    while (val.length > 1 && val[val.length - 2] > val[val.length - 1]) {
      const v2 = val.pop()!;
      const w2 = wt.pop()!;
      const l2 = len.pop()!;
      const j = val.length - 1;
      const ww = wt[j] + w2;
      val[j] = ww > 0 ? (val[j] * wt[j] + v2 * w2) / ww : (val[j] + v2) / 2;
      wt[j] = ww;
      len[j] += l2;
    }
  }
  const out = new Float64Array(n);
  let k = 0;
  for (let b = 0; b < val.length; b++) for (let i = 0; i < len[b]; i++) out[k++] = val[b];
  return out;
}

/** Weighted residual sum of squares. */
export function weightedRss(y: ArrayLike<number>, fit: ArrayLike<number>, w: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < y.length; i++) s += w[i] * (y[i] - fit[i]) * (y[i] - fit[i]);
  return s;
}
