/**
 * Special functions behind the engine's p-values: log-gamma, the regularised incomplete beta
 * and gamma functions, and the tail areas of the t, chi-square and normal distributions built
 * on them. Accurate to about 1e-12 relative in the ranges the engine uses, including far
 * tails (a p-value of 1e-20 comes back as such, not as 0 or a rounding artefact).
 */

const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905,
  -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];

/** ln Γ(x) for x > 0 (Lanczos, g = 7). */
export function logGamma(x: number): number {
  if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - logGamma(1 - x);
  const z = x - 1;
  let a = LANCZOS[0];
  const t = z + 7.5;
  for (let i = 1; i < 9; i++) a += LANCZOS[i] / (z + i);
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

const FPMIN = 1e-300;
const EPS = 1e-15;

/** Continued fraction for the incomplete beta function (modified Lentz). */
function betaCf(a: number, b: number, x: number): number {
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 500; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

/** Regularised incomplete beta function I_x(a, b). */
export function betaIncReg(a: number, b: number, x: number): number {
  if (!(x > 0)) return 0;
  if (x >= 1) return 1;
  const lbt = logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log1p(-x);
  if (x < (a + 1) / (a + b + 2)) return (Math.exp(lbt) * betaCf(a, b, x)) / a;
  return 1 - (Math.exp(lbt) * betaCf(b, a, 1 - x)) / b;
}

/** Regularised lower incomplete gamma P(a, x) and upper Q(a, x) = 1 − P, each computed directly. */
function gammaParts(a: number, x: number): { p: number; q: number } {
  if (!(x > 0)) return { p: 0, q: 1 };
  const lead = -x + a * Math.log(x) - logGamma(a);
  if (x < a + 1) {
    let ap = a;
    let sum = 1 / a;
    let del = sum;
    for (let n = 0; n < 1000; n++) {
      ap += 1;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * EPS) break;
    }
    const p = sum * Math.exp(lead);
    return { p, q: 1 - p };
  }
  let b = x + 1 - a;
  let c = 1 / FPMIN;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = b + an / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  const q = Math.exp(lead) * h;
  return { p: 1 - q, q };
}

export function gammaIncRegP(a: number, x: number): number {
  return gammaParts(a, x).p;
}

export function gammaIncRegQ(a: number, x: number): number {
  return gammaParts(a, x).q;
}

/** Two-sided p-value of a t statistic with `df` degrees of freedom. */
export function tTwoSided(t: number, df: number): number {
  if (!Number.isFinite(t)) return Number.isNaN(t) ? NaN : 0;
  if (!(df > 0)) return NaN;
  return Math.min(1, betaIncReg(df / 2, 0.5, df / (df + t * t)));
}

/** P(T ≤ t) for Student's t with `df` degrees of freedom. */
export function tCdf(t: number, df: number): number {
  const half = 0.5 * tTwoSided(t, df);
  return t >= 0 ? 1 - half : half;
}

/** The q quantile of Student's t (bisection on the CDF; df > 0). */
export function tQuantile(q: number, df: number): number {
  if (q <= 0) return -Infinity;
  if (q >= 1) return Infinity;
  if (q === 0.5) return 0;
  const upper = q > 0.5;
  const target = upper ? 1 - q : q; // lower-tail area to hit
  let lo = 0;
  let hi = 1;
  while (0.5 * tTwoSided(hi, df) > target) hi *= 2;
  for (let i = 0; i < 200; i++) {
    const mid = 0.5 * (lo + hi);
    if (0.5 * tTwoSided(mid, df) > target) lo = mid;
    else hi = mid;
    if (hi - lo < 1e-12 * Math.max(1, hi)) break;
  }
  const t = 0.5 * (lo + hi);
  return upper ? t : -t;
}

/** Upper tail P(X > x) of a chi-square variable with k degrees of freedom. */
export function chiSquareSf(x: number, k: number): number {
  if (!(x > 0)) return 1;
  return gammaIncRegQ(k / 2, x / 2);
}

/** Two-sided normal p-value 2·P(Z > |z|), accurate in the far tails (erfc via the incomplete gamma). */
export function normTwoSided(z: number): number {
  if (Number.isNaN(z)) return NaN;
  return Math.min(1, gammaIncRegQ(0.5, (z * z) / 2));
}
