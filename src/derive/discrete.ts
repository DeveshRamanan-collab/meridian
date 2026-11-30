/**
 * Source resolution for discrete types (PLAN.md 16.7): heart rate, HRV, weight, blood oxygen,
 * blood pressure and every other sampled quantity.
 *
 * Every sample is kept and tagged with its source. A sample is marked as overridden only when a
 * sample from a higher-priority source starts within 5 seconds of it, so a phone and a watch both
 * writing heart rate during the same minute keep both readings unless they are the same reading.
 */

import type { Samples } from "./samples";

export const DISCRETE_WINDOW_S = 5;

/** 1 where sample i won resolution, 0 where a higher-priority source overrode it. */
export function resolveDiscrete(s: Samples, rank: ArrayLike<number>, window = DISCRETE_WINDOW_S): Uint8Array {
  const kept = new Uint8Array(s.n).fill(1);
  const { t0, src } = s;
  let lo = 0;
  for (let i = 0; i < s.n; i++) {
    const t = t0[i]!;
    const r = rank[src[i]!]!;
    while (t0[lo]! < t - window) lo++;
    for (let j = lo; j < s.n && t0[j]! <= t + window; j++) {
      if (j !== i && src[j] !== src[i] && rank[src[j]!]! < r) {
        kept[i] = 0;
        break;
      }
    }
  }
  return kept;
}
