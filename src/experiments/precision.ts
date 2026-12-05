/**
 * The precision preview (PLAN.md 22.4, A66; NOTES T6).
 *
 * From your own past values of the outcome, a weekday profile plus an AR(1) wander around it is
 * fitted, with the share of days the outcome was missing. Trials of several lengths are then
 * simulated with the protocol's own design (blocking, carryover days left out, missing days) and
 * read out exactly as a real trial would be, with no true difference. The preview reports the
 * median width of the 95% interval, and how often a true difference of the meaningful size would
 * have given an interval wholly on the right side of zero: the readout's interval moves with an
 * added effect exactly (both of its parts are shift-equivariant), so that share is read from the
 * same simulations, smoothed across them (NOTES T14). A width worked out on paper for independent
 * days is given beside it as a check. Pure and seeded.
 */
import type { PrecisionPreview } from "../contracts/experiments";
import type { CanonicalUnit } from "../contracts/types";
import { createRng } from "../util/random";
import { weekdayOf } from "../util/tz";
import { estimateDifference, sizeWords, type Obs } from "./readout";
import { drawSchedule } from "./schedule";

export const PREVIEW_LENGTHS = [14, 28, 42];
/** Past days the model is fitted on, and the fewest recorded among them for a preview. */
export const FIT_DAYS = 180;
export const MIN_FIT_DAYS = 28;
const SIMS = 200;
const K = 199;
const B = 199;
const Z = 1.959963984540054;

export interface Ar1Fit {
  profile: number[];
  phi: number;
  /** The innovation's standard deviation. */
  sd: number;
  /** The standard deviation around the profile (the AR(1)'s stationary spread). */
  marginalSd: number;
  missingShare: number;
  days: number;
}

/** The weekday profile and AR(1) around it, from `s` over days [a, b]; null with too few recorded days. */
export function fitAr1(s: (day: number) => number, a: number, b: number): Ar1Fit | null {
  const sum = new Float64Array(7);
  const cnt = new Float64Array(7);
  let all = 0;
  let n = 0;
  for (let d = a; d <= b; d++) {
    const v = s(d);
    if (!Number.isFinite(v)) continue;
    sum[weekdayOf(d)] += v;
    cnt[weekdayOf(d)]++;
    all += v;
    n++;
  }
  if (n < MIN_FIT_DAYS) return null;
  const mean = all / n;
  // a weekday seen fewer than 3 times borrows the overall mean
  const profile = Array.from(sum, (x, w) => (cnt[w]! >= 3 ? x / cnt[w]! : mean));
  const r = (d: number) => s(d) - profile[weekdayOf(d)]!;
  let ss = 0;
  for (let d = a; d <= b; d++) if (Number.isFinite(s(d))) ss += r(d) ** 2;
  const marginalSd = Math.sqrt(ss / Math.max(1, n - 7));
  let num = 0;
  let den = 0;
  for (let d = a + 1; d <= b; d++) {
    const x = s(d - 1);
    const y = s(d);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      num += r(d - 1) * r(d);
      den += r(d - 1) ** 2;
    }
  }
  const phi = den > 0 ? Math.max(-0.9, Math.min(0.95, num / den)) : 0;
  return { profile, phi, sd: marginalSd * Math.sqrt(1 - phi * phi), marginalSd, missingShare: 1 - n / (b - a + 1), days: n };
}

export interface PreviewDesign {
  start: number;
  blocking: "weekday" | "none";
  carryoverDays: number;
  seed: string;
  m: number;
  column: string;
  unit: CanonicalUnit;
}

/** The simulated widths for one trial length: the median, the share that would detect m, and the analytic check. */
export function simulateLength(fit: Ar1Fit, days: number, d: PreviewDesign, sims = SIMS): { days: number; medianWidth: number; detect: number; analyticWidth: number } {
  const widths: number[] = [];
  // per simulated trial with a bounded interval: the distance from the estimate down to the interval's low end, and up to its high end
  const below: number[] = [];
  const above: number[] = [];
  // the estimate in units of that distance, from each trial and from its mirror image (no true difference, so both are as likely)
  const pivots: number[] = [];
  for (let s = 0; s < sims; s++) {
    const rng = createRng(`precision|${d.seed}|${days}|${s}`);
    const plan = drawSchedule(d.start, days, d.blocking, d.carryoverDays, `${d.seed}-sim-${days}-${s}`);
    const obs: Obs[] = [];
    let e = rng.normal() * fit.marginalSd;
    for (let i = 0; i < days; i++) {
      if (i > 0) e = fit.phi * e + rng.normal() * fit.sd;
      const p = plan[i]!;
      if (!p.analysed || rng.next() < fit.missingShare) continue;
      obs.push({ day: p.day, condition: p.condition, value: fit.profile[weekdayOf(p.day)]! + e });
    }
    const est = estimateDifference(obs, d.blocking, rng, { K, B });
    // too few analysed days for an estimate, or for a bounded interval: such a trial cannot tell any difference
    if (!est || !Number.isFinite(est.low) || !Number.isFinite(est.high)) {
      widths.push(Infinity);
      continue;
    }
    widths.push(est.high - est.low);
    const lo = est.difference - est.low;
    const hi = est.high - est.difference;
    if (!(lo > 0 && hi > 0)) continue;
    below.push(lo);
    above.push(hi);
    pivots.push(est.difference / lo, -est.difference / hi);
  }
  widths.sort((x, y) => x - y);
  // NaN when at least half the simulated trials could not bound the difference
  const mid = widths.length ? widths[Math.floor(widths.length / 2)]! : NaN;
  const median = Number.isFinite(mid) ? mid : NaN;
  // With a true difference of m the interval moves by m (either way round), so a trial whose low end is
  // a below its estimate tells m from none when estimate / a > 1 − m / a. Counting that one trial at a
  // time gives a share that jumps by several points between nearby lengths when it is small, so each
  // trial's chance is read from every trial's estimate in units of its own distance (a near-pivotal
  // ratio), and its mirror image. Trials that could not bound the difference count as unable to tell.
  pivots.sort((x, y) => x - y);
  const shareAbove = (t: number) => {
    let a = 0;
    let b = pivots.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if (pivots[m]! > t) b = m;
      else a = m + 1;
    }
    return (pivots.length - a) / pivots.length;
  };
  let chance = 0;
  for (let i = 0; i < below.length; i++) chance += (shareAbove(1 - d.m / below[i]!) + shareAbove(1 - d.m / above[i]!)) / 2;
  // independent days, half each way, none left out but the missing ones
  const n = days * (1 - fit.missingShare);
  const analytic = 2 * Z * fit.marginalSd * Math.sqrt(4 / Math.max(1, n));
  return { days, medianWidth: median, detect: widths.length ? chance / widths.length : 0, analyticWidth: analytic };
}

const lengthWords = (days: number) => (days % 7 === 0 ? `${days / 7} weeks` : `${days} days`);

/** The preview for the protocol's outcome: lengths 14, 28, 42 and the protocol's own. */
export function precisionPreview(fit: Ar1Fit | null, protocolDays: number, d: PreviewDesign): PrecisionPreview {
  if (!fit)
    return {
      outcome: d.column,
      fit: null,
      lengths: [],
      lines: [`There are fewer than ${MIN_FIT_DAYS} recorded days of this outcome in the last ${FIT_DAYS}, so Meridian cannot yet say how precise a trial would be.`],
    };
  const lengths = [...new Set([...PREVIEW_LENGTHS, protocolDays])].sort((a, b) => a - b).map((L) => simulateLength(fit, L, d));
  const size = sizeWords(d.column, d.unit, d.m);
  const lines = lengths.map((l) => {
    if (!Number.isFinite(l.medianWidth)) return `With ${lengthWords(l.days)} you would usually have too few counted days to pin the difference down at all.`;
    const pct = Math.round(l.detect * 100);
    if (l.detect >= 0.8) return `With ${lengthWords(l.days)} you could usually tell ${size} (${pct}% of simulated trials).`;
    if (l.detect >= 0.5) return `With ${lengthWords(l.days)}, about ${pct}% of the time you could tell ${size}.`;
    return `With ${lengthWords(l.days)} you would usually be unable to tell ${size} (${pct}% of simulated trials could).`;
  });
  return { outcome: d.column, fit: { days: fit.days, phi: fit.phi, sd: fit.marginalSd, missingShare: fit.missingShare }, lengths, lines };
}
