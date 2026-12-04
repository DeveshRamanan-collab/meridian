/**
 * The false-discovery gate between the scan and the inbox (PLAN.md 19.8, 20.3; NOTES I4).
 *
 * The lifecycle hands the gate each candidate as the discovery helper's `promotionGate`
 * (src/engine/promotion.ts on branch opus/f5-discovery, NOTES N37 there) takes it: the family it
 * was tested in and the family's size, the estimate with its interval and p-value on the data it
 * was found on (with its q-value over the whole family, which this module works out), the
 * threshold, and every weekly look at the holdout so far (the complete weeks after the last day it
 * was found on). The gate answers whether it was found (false-discovery control within the family
 * and at least the threshold) and whether it replicated on the holdout.
 *
 * `placeholderGate` applies that gate's published rule until the gate lands on main: found when
 * q ≤ 0.05 and |estimate| ≥ threshold; looks start once the holdout has 4 complete weeks, look k
 * must go the same way with a one-sided p-value at or below 0.025 × 6 / (π² k²), and the first
 * look that passes decides for good. When both branches are merged, `placeholderGate` becomes a
 * call to `promotionGate` (the shapes here are the same), and nothing else changes.
 */
import type { IsoDate } from "../contracts";
import { benjaminiHochberg } from "../engine/stats/multiplicity";

export interface HoldoutLook {
  from: IsoDate;
  to: IsoDate;
  /** Complete weeks in the holdout. */
  weeks: number;
  /** Days (or for a weekly change, days in the weeks) the holdout estimate rests on. */
  days: number;
  estimate: number;
  low: number;
  high: number;
  /** Two-sided, on the holdout alone. */
  p: number;
}

export interface GateCandidate {
  key: string;
  family: string;
  familySize: number;
  estimate: number;
  low: number;
  high: number;
  p: number;
  /** The q-value within the whole family, worked out by `familyQ`. */
  q?: number;
  found: { from: IsoDate; to: IsoDate; weeks: number };
  threshold?: number;
  holdout: HoldoutLook[];
}

export interface GateDecision {
  key: string;
  family: string;
  q: number;
  found: boolean;
  promoted: boolean;
  status: "replicated" | "exploratory" | "not_found";
  reason: "not_significant" | "not_supported" | "too_small" | "holdout_short" | "holdout_against" | "holdout_unclear" | "replicated";
  look: { number: number; from: IsoDate; to: IsoDate; weeks: number; days: number; estimate: number; pOneSided: number; level: number } | null;
  holdoutWeeks: number;
  /** One plain sentence. */
  words: string;
}

export type InsightGate = (candidates: GateCandidate[]) => GateDecision[];

export const GATE_RULE = "placeholder-promotion@1";
export const FDR = 0.05;
export const REPLICATION_LEVEL = 0.025;
export const MIN_HOLDOUT_WEEKS = 4;

/** Benjamini–Hochberg q-values over a whole family of p-values, in the order given. */
export function familyQ(ps: number[]): number[] {
  return Array.from(benjaminiHochberg(ps));
}

export function lookLevel(k: number): number {
  return k >= 1 ? (REPLICATION_LEVEL * 6) / (Math.PI * Math.PI * k * k) : 0;
}

function oneSided(p: number, estimate: number, sign: number): number {
  if (!Number.isFinite(p)) return 1;
  if (!Number.isFinite(estimate) || estimate === 0) return Math.max(0.5, 1 - p / 2);
  return Math.sign(estimate) === Math.sign(sign) ? p / 2 : 1 - p / 2;
}

function pWords(p: number): string {
  if (p < 0.0001) return "under 0.0001";
  return p < 0.01 ? p.toPrecision(2) : p.toFixed(2);
}

const weeksWords = (n: number) => `${n} week${n === 1 ? "" : "s"}`;

export const placeholderGate: InsightGate = (candidates) => {
  // q within each family when not given: the candidates' p-values, the family's other tests at p = 1
  const qOf = new Map<GateCandidate, number>();
  const families = new Map<string, GateCandidate[]>();
  for (const c of candidates) families.set(c.family, [...(families.get(c.family) ?? []), c]);
  for (const members of families.values()) {
    const m = Math.max(members.length, ...members.map((c) => c.familySize));
    const ps = Array.from({ length: m }, (_, i) => (i < members.length && Number.isFinite(members[i]!.p) ? members[i]!.p : 1));
    const q = familyQ(ps);
    members.forEach((c, i) => qOf.set(c, c.q !== undefined && Number.isFinite(c.q) ? c.q : q[i]!));
  }
  return candidates.map((c): GateDecision => {
    const q = qOf.get(c)!;
    const sign = Math.sign(c.estimate);
    const holdoutWeeks = c.holdout.length ? Math.max(...c.holdout.map((h) => h.weeks)) : 0;
    const base = { key: c.key, family: c.family, q, holdoutWeeks };
    if (!(q <= FDR) || sign === 0) return { ...base, found: false, promoted: false, status: "not_found", reason: "not_significant", look: null, words: `Not found: after allowing for the ${c.familySize} comparisons in its group, the chance of a false lead (q = ${pWords(q)}) is above ${FDR}.` };
    if (c.threshold !== undefined && Math.abs(c.estimate) < c.threshold) return { ...base, found: false, promoted: false, status: "not_found", reason: "too_small", look: null, words: "Not found: it is smaller than the smallest change that matters." };
    let latest: GateDecision["look"] = null;
    for (const h of c.holdout.filter((x) => x.weeks >= MIN_HOLDOUT_WEEKS).sort((u, v) => u.weeks - v.weeks)) {
      const number = h.weeks - MIN_HOLDOUT_WEEKS + 1;
      const pOneSided = oneSided(h.p, h.estimate, sign);
      const level = lookLevel(number);
      latest = { number, from: h.from, to: h.to, weeks: h.weeks, days: h.days, estimate: h.estimate, pOneSided, level };
      if (pOneSided <= level) {
        return { ...base, found: true, promoted: true, status: "replicated", reason: "replicated", look: latest, words: `Replicated: on the ${weeksWords(h.weeks)} after it was found (${h.from} to ${h.to}), which were not used to find it, it went the same way again (one-sided p ${pWords(pOneSided)}, needed ${pWords(level)} at look ${number}).` };
      }
    }
    const exploratory = (reason: GateDecision["reason"], words: string): GateDecision => ({ ...base, found: true, promoted: false, status: "exploratory", reason, look: latest, words });
    if (!latest) return exploratory("holdout_short", `Exploratory: found on the weeks to ${c.found.to}; it is checked on later weeks once ${weeksWords(MIN_HOLDOUT_WEEKS)} have passed (${weeksWords(holdoutWeeks)} so far).`);
    if (Math.sign(latest.estimate) !== sign) return exploratory("holdout_against", `Exploratory: on the ${weeksWords(latest.weeks)} since it was found it went the other way, so it has not reproduced.`);
    return exploratory("holdout_unclear", `Exploratory: on the ${weeksWords(latest.weeks)} since it was found it went the same way, but not clearly enough yet (one-sided p ${pWords(latest.pOneSided)}, needed ${pWords(latest.level)}).`);
  });
};
