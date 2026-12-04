/**
 * The false-discovery check between a candidate and the inbox (PLAN.md 19.8, 20.3). The lifecycle
 * asks a gate whether each candidate may be shown; the gate sees what a test is (its family, the
 * size of the family, the estimate with its interval, the p-value, the weeks it was seen in and
 * the threshold) and answers with a decision and a reason.
 *
 * The discovery helper is building the real gate (Benjamini–Hochberg within families and a holdout
 * that grows with each import, in src/engine). Until it lands, `placeholderGate` stands in
 * (NOTES I4): Benjamini–Hochberg within each family at q ≤ 0.05, counting every test in the family
 * (not only the candidates), plus an estimate at least the threshold and, for an association,
 * exposed days in at least three weeks. A real gate plugs in through `InsightsDeps.gate`.
 */
import type { InsightGateDecision, IsoDate, SnapshotId } from "../contracts";
import { benjaminiHochberg } from "../engine/stats/multiplicity";

export interface GateCandidate {
  key: string;
  family: string;
  /** Every test run in the family, candidates or not. */
  familySize: number;
  /** p-values of the family's other tests (those that are not candidates), so the gate can rank within the whole family. */
  others: number[];
  estimate: number;
  low: number;
  high: number;
  p: number;
  weeksSeen: number;
  threshold: number;
  kind: "change" | "association";
  window: { from: IsoDate; to: IsoDate };
}

export interface GateContext {
  snapshot: SnapshotId;
  through: IsoDate;
}

export type InsightGate = (candidates: GateCandidate[], ctx: GateContext) => Map<string, InsightGateDecision>;

export const PLACEHOLDER_RULE = "placeholder-bh@1";
const Q_MAX = 0.05;
const MIN_WEEKS_ASSOCIATION = 3;

function pWords(q: number): string {
  if (q < 0.001) return "below 0.001";
  return q < 0.01 ? q.toFixed(3) : q.toFixed(2);
}

export const placeholderGate: InsightGate = (candidates) => {
  const out = new Map<string, InsightGateDecision>();
  const families = new Map<string, GateCandidate[]>();
  for (const c of candidates) families.set(c.family, [...(families.get(c.family) ?? []), c]);
  for (const [, members] of families) {
    // the whole family: the candidates' p-values, the other tests', and p = 1 for any test not reported
    const size = Math.max(...members.map((m) => m.familySize), members.length + members[0]!.others.length);
    const ps = [...members.map((m) => m.p), ...members[0]!.others];
    while (ps.length < size) ps.push(1);
    const q = benjaminiHochberg(ps);
    members.forEach((c, i) => {
      const qi = q[i]!;
      const tests = `${size} ${size === 1 ? "test" : "tests"}`;
      let promoted = false;
      let reason: string;
      if (Math.abs(c.estimate) < c.threshold) reason = "The difference is smaller than your threshold.";
      else if (c.kind === "association" && c.weeksSeen < MIN_WEEKS_ASSOCIATION) reason = `It was seen in ${c.weeksSeen === 1 ? "one week" : `${c.weeksSeen} weeks`} only; three are needed.`;
      else if (!(qi <= Q_MAX)) reason = `After allowing for the ${tests} in its group, the chance of a false alarm is too high (adjusted p ${pWords(qi)}).`;
      else {
        promoted = true;
        reason = `It passed the false-discovery check among the ${tests} in its group (adjusted p ${pWords(qi)}).`;
      }
      out.set(c.key, { promoted, reason, rule: PLACEHOLDER_RULE, q: qi });
    });
  }
  return out;
};
