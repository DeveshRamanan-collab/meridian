/**
 * The trial's estimate and verdict (PLAN.md 22.6, A63, A65, A67, A68, A69; NOTES T4 and T5).
 *
 * The difference is the mean outcome on condition-a days minus the mean on condition-b days, over
 * the analysed days with a value. Its 95% interval comes from randomisation inference: the labels
 * are re-drawn K times the way the design drew them (within weekdays when blocked), and the
 * interval is every difference δ that a test of "the effect is δ on every day" does not reject at
 * 5%. The test statistic is linear in δ, so each δ costs one pass over the K re-draws. This holds
 * however the days are correlated, because the inference rests on the randomisation itself.
 *
 * A week-block bootstrap (widened for few weeks, NOTES N4) is computed beside it as a check that
 * allows the effect to vary from week to week; the readout says when it would change the verdict.
 * It is not the primary interval because a trial has few weeks: with 2 the bootstrap is too narrow
 * and with 6 the few-weeks widening makes it about 1.4 times the exact width (NOTES T4).
 *
 * The verdict compares the interval with the meaningful difference m chosen in advance: better
 * (or worse) when the whole interval lies beyond m in the good (or bad) direction, no meaningful
 * difference when it lies within m on both sides, and inconclusive when it reaches across m or
 * −m. Pure.
 */
import type { Adherence, AdherenceSummary, ConditionKey, ReadoutEstimate, Verdict } from "../contracts/experiments";
import type { CanonicalUnit } from "../contracts/types";
import { blockReplicates, weekBlocks, widenedInterval } from "../engine/stats/bootstrap";
import { formatAmount, formatDelta, plural } from "../engine/format";
import type { Rng } from "../util/random";
import { weekdayOf, weekStartOf } from "../util/tz";
import { lowerLabel } from "../util/format";

export const ALPHA = 0.05;
export const PERMUTATIONS = 2000;
export const BOOTSTRAPS = 1000;

export interface Obs {
  day: number;
  condition: ConditionKey;
  value: number;
}

/**
 * The difference with both intervals, from analysed days with a value; null with fewer than 2
 * days of either condition.
 */
export function estimateDifference(obs: Obs[], blocking: "weekday" | "none", rng: Rng, o: { K?: number; B?: number } = {}): ReadoutEstimate | null {
  const K = o.K ?? PERMUTATIONS;
  const B = o.B ?? BOOTSTRAPS;
  const n = obs.length;
  const y = Float64Array.from(obs, (x) => x.value);
  const z = Uint8Array.from(obs, (x) => (x.condition === "a" ? 1 : 0));
  let nA = 0;
  let S = 0;
  let sA = 0;
  for (let i = 0; i < n; i++) {
    S += y[i]!;
    if (z[i]) (nA++, (sA += y[i]!));
  }
  const nB = n - nA;
  if (nA < 2 || nB < 2) return null;
  const diff = sA / nA - (S - sA) / nB;

  // re-draws of the labels within the design's blocks (each weekday, or the whole trial)
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const g = blocking === "weekday" ? weekdayOf(obs[i]!.day) : 0;
    let list = groups.get(g);
    if (!list) groups.set(g, (list = []));
    list.push(i);
  }
  const c1 = new Float64Array(K);
  const c2 = new Float64Array(K);
  const perm = new Uint8Array(n);
  for (let k = 0; k < K; k++) {
    for (const idx of groups.values()) {
      // shuffle this group's labels among its days
      const labels = idx.map((i) => z[i]!);
      for (let j = labels.length - 1; j > 0; j--) {
        const r = rng.int(j + 1);
        [labels[j], labels[r]] = [labels[r]!, labels[j]!];
      }
      idx.forEach((i, j) => (perm[i] = labels[j]!));
    }
    let ya = 0;
    let za = 0;
    for (let i = 0; i < n; i++)
      if (perm[i]) {
        ya += y[i]!;
        za += z[i]!;
      }
    c1[k] = ya / nA - (S - ya) / nB;
    c2[k] = za / nA - (nA - za) / nB;
  }
  const pAt = (delta: number): number => {
    const t = Math.abs(diff - delta) - 1e-9 * (1 + Math.abs(diff - delta));
    let c = 0;
    for (let k = 0; k < K; k++) if (Math.abs(c1[k]! - delta * c2[k]!) >= t) c++;
    return (1 + c) / (K + 1);
  };
  let spread = 0;
  for (let i = 0; i < n; i++) spread = Math.max(spread, Math.abs(y[i]! - S / n));
  const bound = (dir: 1 | -1): number => {
    let step = Math.max(spread, 1e-6);
    let far = diff + dir * step;
    let tries = 0;
    while (pAt(far) > ALPHA && tries++ < 60) {
      step *= 2;
      far = diff + dir * step;
    }
    if (tries > 60) return dir * Infinity;
    let near = diff;
    for (let it = 0; it < 60; it++) {
      const mid = (near + far) / 2;
      if (pAt(mid) > ALPHA) near = mid;
      else far = mid;
    }
    return (near + far) / 2;
  };
  const randomisation = { low: bound(-1), high: bound(1), p: pAt(0) };

  // the week-block bootstrap
  const blocks = weekBlocks(obs.map((x) => x.day));
  const stat = (items: number[]) => {
    let a = 0;
    let na = 0;
    let b = 0;
    let nb = 0;
    for (const i of items)
      if (z[i]) (a += y[i]!, na++);
      else (b += y[i]!, nb++);
    return na && nb ? a / na - b / nb : NaN;
  };
  const reps = blockReplicates(blocks, stat, B, rng);
  const boot = blocks.length >= 2 && reps.length >= 0.5 * B ? widenedInterval(diff, reps, blocks.length) : { low: NaN, high: NaN };
  const bootstrap = { low: boot.low, high: boot.high };
  const { low, high } = randomisation;

  // weeks with analysed days of both conditions
  const weeks = new Map<number, number>();
  for (const x of obs) weeks.set(weekStartOf(x.day), (weeks.get(weekStartOf(x.day)) ?? 0) | (x.condition === "a" ? 1 : 2));
  let both = 0;
  for (const v of weeks.values()) if (v === 3) both++;
  return { difference: diff, low, high, randomisation, bootstrap, n: { a: nA, b: nB }, blocks: both };
}

/** The verdict against the meaningful difference `m` (above 0), with "better" in the stated direction. */
export function verdictOf(e: Pick<ReadoutEstimate, "low" | "high">, m: number, better: "higher" | "lower"): Verdict {
  const s = better === "higher" ? 1 : -1;
  const lo = Math.min(s * e.low, s * e.high);
  const hi = Math.max(s * e.low, s * e.high);
  if (lo >= m) return "better";
  if (hi <= -m) return "worse";
  if (lo > -m && hi < m) return "no_meaningful_difference";
  return "inconclusive";
}

export interface AdherenceDay {
  day: number;
  condition: ConditionKey;
  adherence: Adherence | null;
  /** The outcome was recorded on the day. */
  recorded: boolean;
  /** Steps on the day, for finding the busiest days; NaN when unknown. */
  steps: number;
  /** The day has passed (only past days count as missing). */
  past: boolean;
}

/** Busy days are the top third by steps among past trial days with steps; one condition losing 25 points more of them warns. */
export const BUSY_SHARE = 1 / 3;
export const BUSY_GAP = 0.25;

/** Adherence and missing outcomes per condition, and the busy-day warning (A67). */
export function adherenceSummary(days: AdherenceDay[], labels: [string, string], outcomeLabel: string): AdherenceSummary {
  const per = { a: { assigned: 0, done: 0, notDone: 0, unknown: 0, outcomeMissing: 0 }, b: { assigned: 0, done: 0, notDone: 0, unknown: 0, outcomeMissing: 0 } };
  for (const d of days) {
    if (!d.past) continue;
    const p = per[d.condition];
    p.assigned++;
    if (d.adherence === "done") p.done++;
    else if (d.adherence === "not_done") p.notDone++;
    else p.unknown++;
    if (!d.recorded) p.outcomeMissing++;
  }
  const withSteps = days.filter((d) => d.past && Number.isFinite(d.steps)).sort((x, y) => y.steps - x.steps);
  const busy = withSteps.slice(0, Math.floor(withSteps.length * BUSY_SHARE));
  let warning: string | null = null;
  const lost = (c: ConditionKey) => {
    const mine = busy.filter((d) => d.condition === c);
    return { n: mine.length, lost: mine.filter((d) => !d.recorded || d.adherence === "not_done").length };
  };
  const A = lost("a");
  const Bc = lost("b");
  if (A.n >= 3 && Bc.n >= 3) {
    const ra = A.lost / A.n;
    const rb = Bc.lost / Bc.n;
    const [worse, better, w, b] = ra >= rb ? (["a", "b", A, Bc] as const) : (["b", "a", Bc, A] as const);
    if (Math.abs(ra - rb) >= BUSY_GAP && w.lost >= 3) {
      const name = (c: ConditionKey) => `"${labels[c === "a" ? 0 : 1]}"`;
      warning = `${name(worse)} keeps losing its busiest days: on ${w.lost} of its ${w.n} busiest days ${lowerLabel(outcomeLabel)} was not recorded or the condition was not followed, against ${b.lost} of ${b.n} for ${name(better)}, so the comparison may be biased.`;
    }
  }
  return { perCondition: per, warning };
}

export interface ReadoutWords {
  labels: [string, string];
  outcome: { column: string; label: string; unit: CanonicalUnit };
  m: number;
  better: "higher" | "lower";
}

/** "a 1-point difference" for ratings, else "a difference of 30 min". */
export function sizeWords(col: string, unit: CanonicalUnit, m: number): string {
  if (unit === "score") return `a ${formatAmount(col, unit, m)}-point difference`;
  return `a difference of ${formatAmount(col, unit, m)}`;
}

const range = (w: ReadoutWords, e: Pick<ReadoutEstimate, "low" | "high">) => {
  const f = (v: number) => (Number.isFinite(v) ? formatDelta(w.outcome.column, w.outcome.unit, v) : v > 0 ? "no upper limit" : "no lower limit");
  return `${f(e.low)} to ${f(e.high)}`;
};

/** The verdict sentence. */
export function verdictLine(v: Verdict, e: ReadoutEstimate, w: ReadoutWords): string {
  const [a, b] = w.labels.map((l) => `"${l}"`);
  const label = w.outcome.label;
  const amt = formatAmount(w.outcome.column, w.outcome.unit, Math.abs(e.difference));
  const dir = e.difference >= 0 ? "higher" : "lower";
  const m = formatAmount(w.outcome.column, w.outcome.unit, w.m);
  const r = range(w, e);
  switch (v) {
    case "better":
      return `${a} looks better: ${lowerLabel(label)} was ${amt} ${dir} on its days than with ${b}, and the whole 95% interval, ${r}, lies beyond the ${m} you chose in advance.`;
    case "worse":
      return `${a} looks worse: ${lowerLabel(label)} was ${amt} ${dir} on its days than with ${b}, and the whole 95% interval, ${r}, lies beyond the ${m} you chose in advance, the wrong way.`;
    case "no_meaningful_difference":
      return `No meaningful difference: the 95% interval for ${a} against ${b}, ${r}, stays within the ${m} you chose in advance on both sides.`;
    default:
      return `Inconclusive: the 95% interval for ${a} against ${b}, ${r}, reaches past the ${m} you chose in advance, so this trial cannot tell whether the difference matters.`;
  }
}

/** The sentence on what the estimate rests on. */
export function basisLine(e: ReadoutEstimate, w: ReadoutWords): string {
  const [a, b] = w.labels.map((l) => `"${l}"`);
  const p = e.randomisation.p < 0.001 ? "below 0.001" : `${(Math.round(e.randomisation.p * 1000) / 1000).toFixed(3)}`;
  return `It rests on ${plural(e.n.a, "day")} with ${a} and ${plural(e.n.b, "day")} with ${b}, across ${plural(e.blocks, "week")} with both; a randomisation test of no difference gives p ${e.randomisation.p < 0.001 ? "" : "= "}${p}.`;
}

/** The sentence on carryover: the difference with 0, 1 and 2 days after each switch left out. */
export function carryoverLine(rows: { days: number; estimate: ReadoutEstimate | null }[], w: ReadoutWords): string {
  const parts = rows.map((r) => `${r.estimate ? formatDelta(w.outcome.column, w.outcome.unit, r.estimate.difference) : "too few days"} leaving out ${r.days === 0 ? "no days" : plural(r.days, "day")}`);
  return `After a switch, yesterday's routine may carry over: the difference is ${parts.slice(0, -1).join(", ")} and ${parts.at(-1)} after each switch.`;
}

/** The adherence sentence, when anything was marked or missed; "so far" only while the trial runs. */
export function adherenceLine(s: AdherenceSummary, w: ReadoutWords, running = true): string | null {
  const [a, b] = w.labels.map((l) => `"${l}"`);
  const pa = s.perCondition.a;
  const pb = s.perCondition.b;
  if (pa.notDone + pb.notDone + pa.outcomeMissing + pb.outcomeMissing === 0) return null;
  return `${a} was not followed on ${pa.notDone} of its ${pa.assigned} days${running ? " so far" : ""} and ${b} on ${pb.notDone} of ${pb.assigned}; ${lowerLabel(w.outcome.label)} is missing on ${pa.outcomeMissing} and ${pb.outcomeMissing} of them.`;
}

/** A69: inverse-variance combination of trial estimates, each variance from its 95% interval's width. */
export function combine(rows: { difference: number; low: number; high: number }[]): { difference: number; low: number; high: number; weights: number[] } {
  const z = 1.959963984540054;
  const weights = rows.map((r) => {
    const se = (r.high - r.low) / (2 * z);
    return se > 0 && Number.isFinite(se) ? 1 / (se * se) : 0;
  });
  const W = weights.reduce((s, x) => s + x, 0);
  if (!(W > 0)) return { difference: NaN, low: NaN, high: NaN, weights };
  const d = rows.reduce((s, r, i) => s + weights[i]! * r.difference, 0) / W;
  const se = 1 / Math.sqrt(W);
  return { difference: d, low: d - z * se, high: d + z * se, weights };
}
