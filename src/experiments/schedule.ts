/**
 * Allocating trial days to conditions (PLAN.md 22.2, A62, A63; NOTES T2).
 *
 * With weekday blocking, each weekday's trial days are taken in date order in pairs, and each pair
 * gets one day of each condition in a random order; an odd last day of a weekday is drawn alone.
 * So every weekday gets both conditions equally often (to within one), and early and late weeks
 * are balanced too. Without blocking, the whole trial is one shuffled list with half of each.
 * Everything is drawn from the stored seed, so the same seed gives the same schedule.
 *
 * A carryover day follows a switch: with `carryoverDays` k, a day is left out of the primary
 * analysis when any of the k trial days before it had the other condition. Pure.
 */
import type { Assignment, ConditionKey } from "../contracts/experiments";
import { createRng, type Rng } from "../util/random";
import { isoDate, weekdayOf } from "../util/tz";

export interface DayAssignment {
  day: number;
  condition: ConditionKey;
  analysed: boolean;
}

export const otherCondition = (c: ConditionKey): ConditionKey => (c === "a" ? "b" : "a");

/** A random condition for a pair's first day, the other for its second. */
function pair(rng: Rng): [ConditionKey, ConditionKey] {
  return rng.next() < 0.5 ? ["a", "b"] : ["b", "a"];
}

/** The conditions for `days` trial days from day number `start`, before carryover is marked. */
export function allocate(start: number, days: number, blocking: "weekday" | "none", seed: string): ConditionKey[] {
  const out: ConditionKey[] = new Array(days);
  if (blocking === "weekday") {
    for (let w = 0; w < 7; w++) {
      const rng = createRng(`experiment|${seed}|weekday|${w}`);
      const idx: number[] = [];
      for (let i = 0; i < days; i++) if (weekdayOf(start + i) === w) idx.push(i);
      for (let j = 0; j < idx.length; j += 2) {
        const [x, y] = pair(rng);
        out[idx[j]!] = x;
        if (j + 1 < idx.length) out[idx[j + 1]!] = y;
      }
    }
    return out;
  }
  const rng = createRng(`experiment|${seed}|none`);
  const list: ConditionKey[] = Array.from({ length: days }, (_, i) => (i < Math.floor(days / 2) ? "a" : "b"));
  // an odd day out goes either way
  if (days % 2 === 1) list[days - 1] = rng.next() < 0.5 ? "a" : "b";
  for (let i = days - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    [list[i], list[j]] = [list[j]!, list[i]!];
  }
  return list;
}

/** Which days follow a switch within `carryoverDays` and so are left out of the primary analysis. */
export function markCarryover(conditions: ConditionKey[], carryoverDays: number): boolean[] {
  return conditions.map((c, i) => {
    for (let k = 1; k <= carryoverDays && i - k >= 0; k++) if (conditions[i - k] !== c) return false;
    return true;
  });
}

/** The full schedule: each day's condition and whether it counts in the primary analysis. */
export function drawSchedule(start: number, days: number, blocking: "weekday" | "none", carryoverDays: number, seed: string): DayAssignment[] {
  const conditions = allocate(start, days, blocking, seed);
  const analysed = markCarryover(conditions, carryoverDays);
  return conditions.map((condition, i) => ({ day: start + i, condition, analysed: analysed[i]! }));
}

export function toAssignments(s: DayAssignment[]): Assignment[] {
  return s.map((a) => ({ date: isoDate(a.day), condition: a.condition, analysed: a.analysed }));
}

/** Per weekday (0 Monday), how many days each condition got. */
export function weekdayBalance(s: DayAssignment[]): { weekday: number; a: number; b: number }[] {
  const rows = Array.from({ length: 7 }, (_, weekday) => ({ weekday, a: 0, b: 0 }));
  for (const x of s) rows[weekdayOf(x.day)]![x.condition]++;
  return rows;
}

/** A fresh seed: 12 hex digits from the platform's random source. */
export function newSeed(): string {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

