/**
 * Week-block bootstrap (PLAN.md 19.17 gate 2): consecutive days are not independent, so an
 * interval resamples whole calendar weeks with replacement rather than single days. Every call
 * takes a seeded `Rng`, so a result reproduces exactly for the same data and parameters.
 */
import { normInv, quantileSorted } from "../../util/num";
import type { Rng } from "../../util/random";
import { weekStartOf } from "../../util/tz";
import { tQuantile } from "./special";

export interface BootstrapResult {
  estimate: number;
  low: number;
  high: number;
  level: number;
  /** Replicates that produced a finite statistic. */
  replicates: number;
  /** Weeks resampled. */
  blocks: number;
}

/** Groups item indices by the Monday-start week of their day number. */
export function weekBlocks(days: ArrayLike<number>): number[][] {
  const byWeek = new Map<number, number[]>();
  for (let i = 0; i < days.length; i++) {
    const w = weekStartOf(days[i]);
    let b = byWeek.get(w);
    if (!b) byWeek.set(w, (b = []));
    b.push(i);
  }
  return [...byWeek.keys()].sort((a, b) => a - b).map((k) => byWeek.get(k)!);
}

/**
 * Resamples blocks with replacement `B` times and evaluates `stat` on the concatenated item
 * indices of each replicate. Returns the sorted finite replicate values.
 */
export function blockReplicates(blocks: number[][], stat: (items: number[]) => number, B: number, rng: Rng): Float64Array {
  const out: number[] = [];
  const nb = blocks.length;
  if (nb === 0) return new Float64Array(0);
  const items: number[] = [];
  for (let b = 0; b < B; b++) {
    items.length = 0;
    for (let k = 0; k < nb; k++) {
      const blk = blocks[rng.int(nb)];
      for (let j = 0; j < blk.length; j++) items.push(blk[j]);
    }
    const v = stat(items);
    if (Number.isFinite(v)) out.push(v);
  }
  return Float64Array.from(out).sort();
}

/** Percentile interval from sorted replicates. */
export function percentileInterval(sorted: Float64Array, level = 0.95): { low: number; high: number } {
  if (sorted.length === 0) return { low: NaN, high: NaN };
  const a = (1 - level) / 2;
  return { low: quantileSorted(sorted, a), high: quantileSorted(sorted, 1 - a) };
}

/**
 * Widening factor for a percentile interval resampled from only `blocks` weeks: the percentile
 * bootstrap is too narrow with few independent units, so the interval's distance from the
 * estimate is scaled by √(G/(G−1)) · t(G−1)/z, the usual few-clusters correction. It is 1.07
 * for 26 weeks and tends to 1 as weeks accumulate.
 */
export function fewBlocksFactor(blocks: number, level = 0.95): number {
  if (blocks < 3) return 1;
  const a = 1 - (1 - level) / 2;
  return Math.sqrt(blocks / (blocks - 1)) * (tQuantile(a, blocks - 1) / normInv(a));
}

/** A percentile interval widened around the estimate by `fewBlocksFactor`. */
export function widenedInterval(estimate: number, sorted: Float64Array, blocks: number, level = 0.95): { low: number; high: number } {
  const { low, high } = percentileInterval(sorted, level);
  if (!Number.isFinite(estimate) || !Number.isFinite(low) || !Number.isFinite(high)) return { low, high };
  const f = fewBlocksFactor(blocks, level);
  return { low: estimate - Math.max(0, estimate - low) * f, high: estimate + Math.max(0, high - estimate) * f };
}

/**
 * The statistic on all items with a week-block bootstrap interval (percentile, widened for few
 * weeks). `days` gives each item's day number; `stat` receives item indices (with repeats in
 * replicates).
 */
export function weekBlockBootstrap(days: ArrayLike<number>, stat: (items: number[]) => number, rng: Rng, opts: { B?: number; level?: number } = {}): BootstrapResult {
  const level = opts.level ?? 0.95;
  const all = Array.from({ length: days.length }, (_, i) => i);
  const estimate = stat(all);
  const blocks = weekBlocks(days);
  const reps = blockReplicates(blocks, stat, opts.B ?? 1000, rng);
  const { low, high } = widenedInterval(estimate, reps, blocks.length, level);
  return { estimate, low, high, level, replicates: reps.length, blocks: blocks.length };
}
