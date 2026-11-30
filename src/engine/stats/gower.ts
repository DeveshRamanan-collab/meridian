/**
 * Gower distance (Gower 1971) for matching, look-alikes and analogues (PLAN.md 19.5): mixed
 * numeric and categorical features with missing values. Each feature contributes a distance in
 * [0, 1] (numeric: |a − b| / range, capped at 1; categorical: 0 if equal, else 1) and the result
 * is their weighted mean over the features present on both sides. A pair sharing no feature has
 * distance NaN.
 */
import { quantileSorted, sortedFinite } from "../../util/num";

export interface GowerFeature {
  kind: "numeric" | "categorical";
  /** Numeric range; 0 or NaN makes the feature contribute 0 when both values are present. */
  range?: number;
  weight?: number;
}

/**
 * A robust range for a numeric feature: the spread between the 2.5% and 97.5% quantiles (so one
 * extreme day does not shrink every other difference), falling back to max − min.
 */
export function robustRange(values: ArrayLike<number>): number {
  const s = sortedFinite(values);
  if (s.length < 2) return NaN;
  const r = quantileSorted(s, 0.975) - quantileSorted(s, 0.025);
  return r > 0 ? r : s[s.length - 1] - s[0];
}

export function gowerDistance(a: ArrayLike<number>, b: ArrayLike<number>, features: GowerFeature[]): number {
  let num = 0;
  let den = 0;
  for (let k = 0; k < features.length; k++) {
    const x = a[k];
    const y = b[k];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const f = features[k];
    const w = f.weight ?? 1;
    let d: number;
    if (f.kind === "categorical") d = x === y ? 0 : 1;
    else {
      const r = f.range ?? NaN;
      d = r > 0 ? Math.min(1, Math.abs(x - y) / r) : 0;
    }
    num += w * d;
    den += w;
  }
  return den > 0 ? num / den : NaN;
}

/** Share of the total feature weight present on both sides (1 = every feature compared). */
export function gowerOverlap(a: ArrayLike<number>, b: ArrayLike<number>, features: GowerFeature[]): number {
  let have = 0;
  let all = 0;
  for (let k = 0; k < features.length; k++) {
    const w = features[k].weight ?? 1;
    all += w;
    if (Number.isFinite(a[k]) && Number.isFinite(b[k])) have += w;
  }
  return all > 0 ? have / all : 0;
}
