/**
 * Bayesian change points in the level of a daily series (PLAN.md 19.3).
 *
 * Model: the series is a run of segments; within a segment values are normal around the
 * segment's own mean with a known noise σ (estimated beforehand); each mean has a normal prior
 * N(0, σ²/κ0) around the series centre; segment lengths are geometric with hazard h and at least
 * `minLen` values. The forward pass is the run-length recursion of Bayesian online change-point
 * detection (Adams and MacKay 2007): it can be extended one day at a time as data arrive. A
 * backward pass (Fearnhead 2006) then smooths, giving each day the posterior probability that a
 * new segment starts there given the whole window. Summing that probability around a peak gives
 * the probability of a change there, and its quantiles a credible interval for the start.
 *
 * Everything runs in log space; cost is O(n²) with O(1) segment likelihoods from prefix sums.
 */

export interface ChangeModel {
  /** Prior probability that a segment ends after any given value (geometric lengths). */
  hazard: number;
  /** Shortest segment, in values. */
  minLen: number;
  /** Prior precision of a segment mean relative to the noise (σ_mean = σ / √κ0). */
  kappa0: number;
}

export const DEFAULT_CHANGE_MODEL: ChangeModel = { hazard: 1 / 180, minLen: 7, kappa0: 0.25 };

export interface ChangePosterior {
  /** startProb[t]: posterior probability that a new segment starts at value t (t ≥ 1). */
  startProb: Float64Array;
  logEvidence: number;
}

/**
 * Posterior start probabilities for standardised values y (finite, noise σ = 1, centred near 0).
 */
export function changePosterior(y: ArrayLike<number>, model: ChangeModel = DEFAULT_CHANGE_MODEL): ChangePosterior {
  const n = y.length;
  const L = Math.max(1, Math.floor(model.minLen));
  const startProb = new Float64Array(n);
  if (n < 2 * L) return { startProb, logEvidence: NaN };
  const k0 = model.kappa0;
  const h = model.hazard;
  const logH = Math.log(h);
  const log1mH = Math.log1p(-h);
  const S = new Float64Array(n + 1);
  const SS = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    S[i + 1] = S[i] + y[i];
    SS[i + 1] = SS[i] + y[i] * y[i];
  }
  // Per-length part of a segment's log marginal likelihood, so each term needs no log.
  const HALF_LOG_2PI = 0.5 * Math.log(2 * Math.PI);
  const pen = new Float64Array(n + 1);
  const inv = new Float64Array(n + 1);
  for (let m = 1; m <= n; m++) {
    pen[m] = -m * HALF_LOG_2PI - 0.5 * Math.log1p(m / k0);
    inv[m] = 1 / (m + k0);
  }
  // log marginal likelihood of values s..e (0-based, inclusive) as one segment
  const seg = (s: number, e: number): number => {
    const m = e - s + 1;
    const sum = S[e + 1] - S[s];
    return pen[m] - 0.5 * (SS[e + 1] - SS[s] - sum * sum * inv[m]);
  };
  // length prior: P(len = ℓ) = h (1−h)^(ℓ−L); P(len ≥ ℓ) = (1−h)^(ℓ−L), for ℓ ≥ L
  const logG = (len: number): number => logH + (len - L) * log1mH;
  const logSurv = (len: number): number => (len - L) * log1mH;
  // Each log-sum is taken as max + log Σ exp(term − max): one exp per term.
  const terms = new Float64Array(n + 1);

  // F[t] = log P(y_0..y_{t−1}, a segment ends after value t−1); F[0] = 0.
  const F = new Float64Array(n + 1).fill(-Infinity);
  F[0] = 0;
  for (let t = L; t <= n; t++) {
    let max = -Infinity;
    const hi = t - L;
    for (let s = 0; s <= hi; s++) {
      const v = F[s] === -Infinity ? -Infinity : F[s] + seg(s, t - 1) + logG(t - s);
      terms[s] = v;
      if (v > max) max = v;
    }
    if (max === -Infinity) continue;
    let sum = 0;
    for (let s = 0; s <= hi; s++) sum += Math.exp(terms[s] - max);
    F[t] = max + Math.log(sum);
  }
  // B[s] = log P(y_s..y_{n−1} | a segment starts at value s); the last segment is censored.
  const B = new Float64Array(n + 1).fill(-Infinity);
  for (let s = n - L; s >= 0; s--) {
    let max = seg(s, n - 1) + logSurv(n - s);
    const first = max;
    let k = 0;
    for (let e = s + L - 1; e <= n - 1 - L; e++, k++) {
      const v = B[e + 1] === -Infinity ? -Infinity : seg(s, e) + logG(e - s + 1) + B[e + 1];
      terms[k] = v;
      if (v > max) max = v;
    }
    let sum = Math.exp(first - max);
    for (let j = 0; j < k; j++) sum += Math.exp(terms[j] - max);
    B[s] = max + Math.log(sum);
  }
  const Z = B[0];
  for (let t = 1; t < n; t++) {
    const v = F[t] + B[t] - Z;
    startProb[t] = v === -Infinity || Number.isNaN(v) ? 0 : Math.min(1, Math.exp(v));
  }
  return { startProb, logEvidence: Z };
}

export interface DetectedChange {
  /** Posterior median start (value index). */
  index: number;
  /** 2.5% and 97.5% posterior quantiles of the start (value indices). */
  low: number;
  high: number;
  /** Posterior probability of a change in the cluster (capped at 1). */
  probability: number;
}

/**
 * Greedy peak extraction: the window of ±`halfWidth` values with the most posterior start mass
 * becomes a change when that mass reaches `minProb`; its location is the mass's median and its
 * interval the 2.5% and 97.5% quantiles; then ±`halfWidth` around it is set aside and the search
 * repeats, up to `maxChanges`.
 */
export function extractChanges(startProb: Float64Array, opts: { halfWidth?: number; minProb?: number; maxChanges?: number } = {}): DetectedChange[] {
  const n = startProb.length;
  const w = opts.halfWidth ?? 10;
  const minProb = opts.minProb ?? 0.5;
  const maxChanges = opts.maxChanges ?? 3;
  const p = Float64Array.from(startProb);
  const out: DetectedChange[] = [];
  while (out.length < maxChanges) {
    let best = -1;
    let bestMass = 0;
    let run = 0;
    for (let i = 0; i < Math.min(n, w + 1); i++) run += p[i];
    for (let c = 0; c < n; c++) {
      if (c > 0) {
        if (c + w < n) run += p[c + w];
        if (c - w - 1 >= 0) run -= p[c - w - 1];
      }
      if (run > bestMass + 1e-12) {
        bestMass = run;
        best = c;
      }
    }
    if (best < 0 || bestMass < minProb) break;
    const a = Math.max(0, best - w);
    const b = Math.min(n - 1, best + w);
    let mass = 0;
    for (let i = a; i <= b; i++) mass += p[i];
    const q = (frac: number): number => {
      let acc = 0;
      for (let i = a; i <= b; i++) {
        acc += p[i];
        if (acc >= frac * mass - 1e-12) return i;
      }
      return b;
    };
    out.push({ index: q(0.5), low: q(0.025), high: q(0.975), probability: Math.min(1, mass) });
    for (let i = a; i <= b; i++) p[i] = 0;
  }
  return out.sort((x, y) => x.index - y.index);
}
