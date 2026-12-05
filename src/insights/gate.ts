/**
 * The false-discovery gate between the scan and the inbox (PLAN.md 19.8, 20.3; NOTES I4): a thin
 * adapter over the engine's promotion gate (`src/engine/promotion.ts`, NOTES N37).
 *
 * The lifecycle hands the gate each candidate as `promotionGate` takes it: the family it was
 * tested in and the family's size, the estimate with its interval and p-value on the weeks it was
 * found on (with its q-value over the whole family, which `familyQ` works out), the threshold, and
 * every weekly look at the holdout so far (the complete weeks after the last day it was found on).
 * The gate answers whether it was found (q ≤ 0.05 within the family and at least the threshold)
 * and whether it replicated on the holdout (look k, from 4 holdout weeks on, at 0.025 × 6 / (π² k²)).
 * A gate is passed in, so tests can use another.
 */
import { lookLevel as promotionLookLevel, promotionGate, PROMOTION_RULES, type HoldoutLook, type PromotionCandidate, type PromotionDecision } from "../engine/promotion";
import { benjaminiHochberg } from "../engine/stats/multiplicity";

export type { HoldoutLook };
export type GateCandidate = PromotionCandidate;
export type GateDecision = PromotionDecision;
export type InsightGate = (candidates: GateCandidate[]) => GateDecision[];

/** Recorded with each decision, so an evaluation says which rule made it. */
export const GATE_RULE = "promotion-gate (NOTES N37)";
export const FDR = PROMOTION_RULES.fdr;
export const REPLICATION_LEVEL = PROMOTION_RULES.level;
export const MIN_HOLDOUT_WEEKS = PROMOTION_RULES.minHoldoutWeeks;

/** Benjamini–Hochberg q-values over a whole family of p-values, in the order given. */
export function familyQ(ps: number[]): number[] {
  return Array.from(benjaminiHochberg(ps));
}

export function lookLevel(k: number): number {
  return promotionLookLevel(k, REPLICATION_LEVEL);
}

/** The gate the lifecycle uses: the engine's promotion gate with its published settings. */
export const insightGate: InsightGate = (candidates) => promotionGate(candidates);
