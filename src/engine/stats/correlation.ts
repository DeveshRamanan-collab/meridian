/**
 * Rank correlations with serial dependence handled (PLAN.md 19.6, 19.17 gate 2). Spearman's ρ is
 * Pearson's correlation of mid-ranks (ties share their mean rank). Its p-value uses a t test on
 * an effective sample size: for two series with lag-1 autocorrelations r_x and r_y,
 * n_eff = n (1 − r_x r_y) / (1 + r_x r_y) (Bartlett; Pyper and Peterman 1998), capped at n.
 */
import { ranks } from "../../util/num";
import { normInv } from "../../util/num";
import { tTwoSided } from "./special";

export function pearson(x: ArrayLike<number>, y: ArrayLike<number>): number {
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
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const a = x[i] - mx;
    const b = y[i] - my;
    sxy += a * b;
    sxx += a * a;
    syy += b * b;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : NaN;
}

/** Spearman's ρ with ties (all inputs finite, same length). NaN when either side is constant. */
export function spearman(x: ArrayLike<number>, y: ArrayLike<number>): number {
  return pearson(ranks(x), ranks(y));
}

/** n (1 − r_x r_y) / (1 + r_x r_y), clamped to [3, n]. */
export function effectiveN(n: number, rx: number, ry: number): number {
  const prod = Math.max(-0.95, Math.min(0.95, (Number.isFinite(rx) ? rx : 0) * (Number.isFinite(ry) ? ry : 0)));
  const ne = (n * (1 - prod)) / (1 + prod);
  return Math.max(Math.min(3, n), Math.min(n, ne));
}

/** Two-sided p for a correlation r on `nEff` effectively independent pairs (t with nEff − 2 df). */
export function correlationP(r: number, nEff: number): number {
  if (!Number.isFinite(r) || nEff < 4) return 1;
  if (Math.abs(r) >= 1) return 0;
  const df = nEff - 2;
  return tTwoSided(r * Math.sqrt(df / (1 - r * r)), df);
}

/** Fisher-z interval for a correlation on `nEff` effectively independent pairs. */
export function correlationInterval(r: number, nEff: number, level = 0.95): { low: number; high: number } {
  if (!Number.isFinite(r) || nEff <= 3) return { low: -1, high: 1 };
  const z = Math.atanh(Math.max(-0.999999, Math.min(0.999999, r)));
  const h = normInv(1 - (1 - level) / 2) / Math.sqrt(nEff - 3);
  return { low: Math.tanh(z - h), high: Math.tanh(z + h) };
}
