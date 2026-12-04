/**
 * The promotion gate (PLAN.md 19.8, 19.17 gate 3; A49): false-discovery control within families,
 * then reproduction on weeks the finding was not found on.
 *
 * A finding from a broad search starts **exploratory**. `promotionGate` promotes it to
 * **replicated** only when both hold:
 *
 * 1. *Found.* Its p-value clears Benjamini–Hochberg at q ≤ 0.05 within its family (one metric's
 *    relationship map, or one pair across lags, or one exposure across outcomes), any second line
 *    of evidence the caller requires agrees (`supported`), and its size reaches `threshold`.
 * 2. *Reproduced on unseen weeks.* The same test, run only on the complete weeks after the last
 *    day it was found on (a holdout that grows with every weekly import), goes the same way with a
 *    one-sided p-value at or below that look's level. Looks start once the holdout has 4 weeks
 *    and come once a week; look k is held to 0.025 × 6 / (π² k²). Those levels add up to 0.025
 *    however many weeks pass, so looking every week cannot raise the chance that a finding with
 *    nothing behind it is ever promoted above 2.5% (a union bound over the looks, which holds
 *    whatever the dependence between them). Look 1 is held to 1.5%, look 2 to 0.38%, look 4 to 0.095%.
 *
 * Promotion is final: the decision reports the first look that passed, so passing every look so
 * far (oldest first) gives the same answer each week. Weakening and retiring a replicated finding
 * belong to the insight lifecycle (A73), not to this gate.
 *
 * Pure and synchronous: no DOM, no clock, no storage. The insight lifecycle and the relationship
 * map (A10) both call it.
 */
import type { IsoDate } from "../contracts/types";
import { benjaminiHochberg } from "./stats/multiplicity";

/** The gate's settings: false-discovery level, the replication budget and the shortest holdout. */
export const PROMOTION_RULES = { fdr: 0.05, level: 0.025, minHoldoutWeeks: 4 } as const;

export interface PromotionOptions {
  /** Benjamini–Hochberg level within a family (default 0.05). */
  fdr?: number;
  /** One-sided error budget for reproduction, spread over all looks (default 0.025). */
  level?: number;
  /** Complete weeks the holdout needs before its first look (default 4). */
  minHoldoutWeeks?: number;
}

/** The same test on the complete weeks after the finding's last day of discovery. */
export interface HoldoutLook {
  from: IsoDate;
  to: IsoDate;
  /** Complete calendar weeks in the holdout; look k has minHoldoutWeeks + k − 1 weeks. */
  weeks: number;
  /** Distinct days (or pairs of days) the holdout estimate rests on. */
  days: number;
  estimate: number;
  low: number;
  high: number;
  /** Two-sided p-value on the holdout alone. */
  p: number;
}

export interface PromotionCandidate {
  /** Stable key of the finding, e.g. "daylight.min>sleep.deep@2". */
  key: string;
  /** The family it was tested in, e.g. "map:sleep.deep"; Benjamini–Hochberg runs within it. */
  family: string;
  /** Every test in the family when it was found, candidates or not (tests not passed in count as p = 1). */
  familySize: number;
  /** The estimate on the weeks it was found on, with its interval and two-sided p-value. */
  estimate: number;
  low: number;
  high: number;
  p: number;
  /** Its q-value within the full family when found, if the caller has it; otherwise the gate works it out from the candidates. */
  q?: number;
  /** The weeks it was found on: the data from `from` to `to` (the end of the week it was first found), `weeks` calendar weeks. */
  found: { from: IsoDate; to: IsoDate; weeks: number };
  /** A second line of evidence the caller requires (the map's matched days); false keeps it unfound. Default true. */
  supported?: boolean;
  /** The smallest |estimate| that matters, in the estimate's unit (default 0). */
  threshold?: number;
  /** The holdout at each look so far, oldest first; or just the latest; empty before the holdout has a complete week. */
  holdout: HoldoutLook[];
}

export type PromotionReason =
  | "not_significant"
  | "not_supported"
  | "too_small"
  | "holdout_short"
  | "holdout_against"
  | "holdout_unclear"
  | "replicated";

export interface PromotionDecision {
  key: string;
  family: string;
  /** Benjamini–Hochberg q-value within the family when it was found. */
  q: number;
  /** Cleared false-discovery control (and support and threshold) on the weeks it was found on. */
  found: boolean;
  promoted: boolean;
  status: "replicated" | "exploratory" | "not_found";
  reason: PromotionReason;
  /** The look that promoted it, or else the latest look; null before the first look. */
  look: { number: number; from: IsoDate; to: IsoDate; weeks: number; days: number; estimate: number; pOneSided: number; level: number } | null;
  /** Complete holdout weeks so far. */
  holdoutWeeks: number;
  /** One plain sentence saying where it stands and why. */
  words: string;
}

/** The one-sided level look `k` (1, 2, …) must reach: level × 6 / (π² k²). */
export function lookLevel(k: number, level: number = PROMOTION_RULES.level): number {
  return k >= 1 ? (level * 6) / (Math.PI * Math.PI * k * k) : 0;
}

/** One-sided p-value in the direction of `sign` from a two-sided p and the estimate. */
export function oneSidedP(p: number, estimate: number, sign: number): number {
  if (!Number.isFinite(p)) return 1;
  if (!Number.isFinite(estimate) || estimate === 0 || sign === 0) return Math.max(0.5, 1 - p / 2);
  return Math.sign(estimate) === Math.sign(sign) ? p / 2 : 1 - p / 2;
}

function pWords(p: number): string {
  if (p < 0.0001) return "under 0.0001";
  return p < 0.01 ? p.toPrecision(2) : p.toFixed(2);
}

function weeksWords(n: number): string {
  return `${n} week${n === 1 ? "" : "s"}`;
}

/**
 * Decides, for each candidate, whether it is promoted to replicated, stays exploratory or was not
 * found at all, and why. Candidates of several families can be passed together.
 */
export function promotionGate(candidates: PromotionCandidate[], opts: PromotionOptions = {}): PromotionDecision[] {
  const fdr = opts.fdr ?? PROMOTION_RULES.fdr;
  const level = opts.level ?? PROMOTION_RULES.level;
  const minWeeks = opts.minHoldoutWeeks ?? PROMOTION_RULES.minHoldoutWeeks;

  // q within each family: the candidates' p-values, the family's other tests at p = 1
  const qOf = new Map<PromotionCandidate, number>();
  const families = new Map<string, PromotionCandidate[]>();
  for (const c of candidates) {
    let f = families.get(c.family);
    if (!f) families.set(c.family, (f = []));
    f.push(c);
  }
  for (const members of families.values()) {
    const m = Math.max(members.length, ...members.map((c) => (Number.isFinite(c.familySize) ? Math.floor(c.familySize) : 0)));
    const ps = new Float64Array(m).fill(1);
    members.forEach((c, i) => (ps[i] = Number.isFinite(c.p) ? c.p : 1));
    const q = benjaminiHochberg(ps);
    members.forEach((c, i) => qOf.set(c, c.q !== undefined && Number.isFinite(c.q) ? c.q : q[i]));
  }

  return candidates.map((c): PromotionDecision => {
    const q = qOf.get(c)!;
    const base = { key: c.key, family: c.family, q };
    const holdoutWeeks = c.holdout.length ? Math.max(...c.holdout.map((h) => h.weeks)) : 0;
    const sign = Math.sign(c.estimate);
    const notFound = (reason: PromotionReason, words: string): PromotionDecision => ({ ...base, found: false, promoted: false, status: "not_found", reason, look: null, holdoutWeeks, words });
    if (!(q <= fdr) || !Number.isFinite(c.estimate) || sign === 0) {
      return notFound("not_significant", `Not found: after allowing for the ${c.familySize} comparisons in its family, the chance of a false lead (q = ${pWords(q)}) is above ${fdr}.`);
    }
    if (c.supported === false) return notFound("not_supported", "Not found: it cleared the false-discovery threshold, but the matched days did not show a clear difference in the same direction.");
    if (c.threshold !== undefined && Math.abs(c.estimate) < c.threshold) return notFound("too_small", "Not found: it is smaller than the smallest change that matters.");

    // the looks, oldest first; the first that passes promotes
    const looks = c.holdout.filter((h) => h.weeks >= minWeeks).sort((u, v) => u.weeks - v.weeks);
    let latest: PromotionDecision["look"] = null;
    for (const h of looks) {
      const number = h.weeks - minWeeks + 1;
      const pOne = oneSidedP(h.p, h.estimate, sign);
      const lv = lookLevel(number, level);
      latest = { number, from: h.from, to: h.to, weeks: h.weeks, days: h.days, estimate: h.estimate, pOneSided: pOne, level: lv };
      if (pOne <= lv) {
        return {
          ...base,
          found: true,
          promoted: true,
          status: "replicated",
          reason: "replicated",
          look: latest,
          holdoutWeeks,
          words: `Replicated: on the ${weeksWords(h.weeks)} after it was found (${h.from} to ${h.to}), which were not used to find it, it went the same way again (one-sided p ${pWords(pOne)}, needed ${pWords(lv)} at look ${number}).`,
        };
      }
    }
    const exploratory = (reason: PromotionReason, words: string): PromotionDecision => ({ ...base, found: true, promoted: false, status: "exploratory", reason, look: latest, holdoutWeeks, words });
    if (!latest) {
      return exploratory(
        "holdout_short",
        `Exploratory: found on the weeks to ${c.found.to}; it is checked on later weeks once ${weeksWords(minWeeks)} have passed (${weeksWords(holdoutWeeks)} so far).`,
      );
    }
    if (Math.sign(latest.estimate) !== sign) {
      return exploratory("holdout_against", `Exploratory: on the ${weeksWords(latest.weeks)} since it was found it went the other way, so it has not reproduced.`);
    }
    return exploratory(
      "holdout_unclear",
      `Exploratory: on the ${weeksWords(latest.weeks)} since it was found it went the same way, but not clearly enough yet (one-sided p ${pWords(latest.pOneSided)}, needed ${pWords(latest.level)}).`,
    );
  });
}
