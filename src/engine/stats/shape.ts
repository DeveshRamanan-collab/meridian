/**
 * Shape search over a daily series (PLAN.md 19.12): windows are compared after z-normalisation
 * (the same distance MASS computes with an FFT; at Meridian's series lengths the direct sum is
 * faster), then the best candidates are re-ranked by dynamic time warping inside a Sakoe–Chiba
 * band whose half-width is the timing tolerance in days.
 */

/** Linear interpolation over NaN gaps inside a window; leading and trailing gaps copy the nearest value. */
export function fillGaps(v: ArrayLike<number>): Float64Array {
  const n = v.length;
  const out = Float64Array.from(v);
  let prev = -1;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(out[i])) continue;
    if (prev < 0) for (let j = 0; j < i; j++) out[j] = out[i];
    else for (let j = prev + 1; j < i; j++) out[j] = out[prev] + ((out[i] - out[prev]) * (j - prev)) / (i - prev);
    prev = i;
  }
  if (prev >= 0) for (let j = prev + 1; j < n; j++) out[j] = out[prev];
  return out;
}

/** z-normalised copy; a flat window (sd below `eps`) becomes all zeros. */
export function zNormalize(v: ArrayLike<number>, eps = 1e-9): Float64Array {
  const n = v.length;
  let m = 0;
  for (let i = 0; i < n; i++) m += v[i];
  m /= n;
  let s = 0;
  for (let i = 0; i < n; i++) s += (v[i] - m) * (v[i] - m);
  const sd = Math.sqrt(s / n);
  const out = new Float64Array(n);
  if (sd > eps) for (let i = 0; i < n; i++) out[i] = (v[i] - m) / sd;
  return out;
}

/** Root-mean-square difference of two equal-length vectors. */
export function rmsDistance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) * (a[i] - b[i]);
  return Math.sqrt(s / a.length);
}

/**
 * Dynamic time warping with a Sakoe–Chiba band of half-width `band`, squared-difference cost,
 * returned as a root mean over the warping path length (comparable with `rmsDistance`).
 */
export function dtwBand(a: ArrayLike<number>, b: ArrayLike<number>, band: number): number {
  const n = a.length;
  const m = b.length;
  const INF = Infinity;
  const cost = new Float64Array((n + 1) * (m + 1)).fill(INF);
  const steps = new Float64Array((n + 1) * (m + 1));
  const at = (i: number, j: number) => i * (m + 1) + j;
  cost[at(0, 0)] = 0;
  for (let i = 1; i <= n; i++) {
    const lo = Math.max(1, i - band);
    const hi = Math.min(m, i + band);
    for (let j = lo; j <= hi; j++) {
      const d = (a[i - 1] - b[j - 1]) * (a[i - 1] - b[j - 1]);
      let best = cost[at(i - 1, j - 1)];
      let bs = steps[at(i - 1, j - 1)];
      if (cost[at(i - 1, j)] < best) {
        best = cost[at(i - 1, j)];
        bs = steps[at(i - 1, j)];
      }
      if (cost[at(i, j - 1)] < best) {
        best = cost[at(i, j - 1)];
        bs = steps[at(i, j - 1)];
      }
      cost[at(i, j)] = best + d;
      steps[at(i, j)] = bs + 1;
    }
  }
  const c = cost[at(n, m)];
  return Number.isFinite(c) ? Math.sqrt(c / Math.max(1, steps[at(n, m)])) : INF;
}
