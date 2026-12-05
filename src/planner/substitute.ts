/**
 * Time-budget substitution (PLAN.md 21.3, A55): "add 30 minutes of walking on Tuesday" asks where
 * the time comes from, and shows the exact arithmetic for each answer.
 *
 * - **Leisure**: the day's longest "free" block gives up its first minutes. Free time and
 *   planned leisure both fall by the activity's length; sleep is untouched.
 * - **Open time**: the first open stretch of the day's waking hours (7 am to 11 pm) long
 *   enough, clear of every block and buffer. Free time falls; leisure and sleep are untouched.
 * - **Sleep**: the night that ends that day gives up its last minutes, and the activity starts
 *   when you would have got up. Sleep opportunity falls; free time is untouched (the time was
 *   already taken).
 *
 * Every figure comes from `planArithmetic` before and after, so it is the same exact arithmetic
 * the planner shows everywhere. Plain TypeScript, no DOM.
 */
import type { PlanArithmetic, PlanBlock, PlanConstraint, PlanSubstitution, PlanSubstitutionOption } from "../contracts";
import { formatClock, weekdayName } from "../util/format";
import { weekdayOf } from "../util/tz";
import { blockName, checkBlocks, checkConstraints, clip, planArithmetic, union } from "./arithmetic";
import { dayIndex, elapsed, mondayOf, planDuration, planSpan } from "./time";

const WAKING: [number, number] = [7 * 60, 23 * 60];

export interface SubstituteQuery {
  week: string;
  zone: string;
  blocks: PlanBlock[];
  add: PlanSubstitution["add"];
  constraints?: PlanConstraint[];
}

const padOf = (b: PlanBlock): [number, number] => [b.start - (b.bufferBefore ?? 0), b.end + (b.bufferAfter ?? 0)];

function checkAdd(a: PlanSubstitution["add"]): string | null {
  if (!a || typeof a !== "object") return "What to add must be an object.";
  if (!["class", "shift", "study", "meal", "workout", "commute", "commitment"].includes(a.kind)) return "What to add needs a block kind other than sleep or free.";
  if (!Number.isInteger(a.minutes) || a.minutes < 5 || a.minutes > 600) return "What to add needs whole minutes from 5 to 600.";
  if (!Number.isInteger(a.day) || a.day < 0 || a.day > 6) return "What to add needs a day from 0 (Monday) to 6 (Sunday).";
  if (a.label !== undefined && (typeof a.label !== "string" || a.label.length > 120)) return "A label must be text of at most 120 characters.";
  if (a.activity !== undefined && (typeof a.activity !== "string" || a.activity.length > 60)) return "An activity must be text of at most 60 characters.";
  return null;
}

/** "Free time = 40 h 00 min − 30 min = 39 h 30 min this week." or "… unchanged (40 h 00 min)." */
function line(name: string, before: number, after: number): string {
  const d = after - before;
  if (d === 0) return `${name} unchanged (${planDuration(before)}).`;
  return `${name} = ${planDuration(before)} ${d < 0 ? "−" : "+"} ${planDuration(Math.abs(d))} = ${planDuration(after)} this week.`;
}

export function substitute(q: SubstituteQuery): PlanSubstitution {
  const monday = mondayOf(q.week);
  if (monday === null) throw new Error(`"${String(q.week)}" is not an ISO week like 2026-W49.`);
  const cs = q.constraints ?? [];
  const problem = checkBlocks(q.blocks) ?? checkConstraints(cs) ?? checkAdd(q.add);
  if (problem) throw new Error(problem);
  const { add } = q;
  const d = add.day;
  const N = add.minutes;
  const dayName = weekdayName(weekdayOf(monday + d));
  const taken = new Set(q.blocks.map((b) => b.id));
  let id = "added";
  for (let k = 2; taken.has(id); k++) id = `added-${k}`;
  const block = (start: number): PlanBlock => ({ id, kind: add.kind, start, end: start + N, locked: false, source: "you", ...(add.label ? { label: add.label } : {}), ...(add.activity ? { activity: add.activity } : {}) });
  const name = add.label?.trim() || add.activity || add.kind;
  const before = planArithmetic({ week: q.week, zone: q.zone, blocks: q.blocks, constraints: cs });
  const conflictsBefore = new Set(before.conflicts.map((c) => [c.a, c.b].sort().join("|")));

  const option = (source: PlanSubstitutionOption["source"], placed: PlanBlock | null, blocks: PlanBlock[] | null, reason: string | null): PlanSubstitutionOption => {
    if (!placed || !blocks) return { source, feasible: false, reason, placed: null, blocks: null, freeChangeMin: null, leisureChangeMin: null, sleepChangeMin: null, lines: [] };
    let after: PlanArithmetic;
    try {
      after = planArithmetic({ week: q.week, zone: q.zone, blocks, base: q.blocks, constraints: cs });
    } catch (e) {
      return { source, feasible: false, reason: e instanceof Error ? e.message : String(e), placed: null, blocks: null, freeChangeMin: null, leisureChangeMin: null, sleepChangeMin: null, lines: [] };
    }
    const clash = after.conflicts.find((c) => !conflictsBefore.has([c.a, c.b].sort().join("|")));
    if (clash) return { source, feasible: false, reason: clash.text, placed: null, blocks: null, freeChangeMin: null, leisureChangeMin: null, sleepChangeMin: null, lines: [] };
    const broken = after.violations.find((v) => !before.violations.some((w) => w.text === v.text) && v.blockIds.includes(placed.id));
    if (broken) return { source, feasible: false, reason: broken.text, placed: null, blocks: null, freeChangeMin: null, leisureChangeMin: null, sleepChangeMin: null, lines: [] };
    const free = after.freeMin - before.freeMin;
    const leisure = after.totals.free - before.totals.free;
    const sleep = after.sleepOpportunityMin - before.sleepOpportunityMin;
    return {
      source,
      feasible: true,
      reason: null,
      placed,
      blocks,
      freeChangeMin: free,
      leisureChangeMin: leisure,
      sleepChangeMin: sleep,
      lines: [
        `${name[0]!.toUpperCase()}${name.slice(1)} on ${dayName}, ${planSpan(placed.start, placed.end)} (${planDuration(N)}).`,
        line("Leisure", before.totals.free, after.totals.free),
        line("Free time", before.freeMin, after.freeMin),
        line("Sleep opportunity", before.sleepOpportunityMin, after.sleepOpportunityMin),
      ],
    };
  };

  const options: PlanSubstitutionOption[] = [];

  // leisure: the day's longest free block that can hold it
  const leisure = q.blocks
    .filter((b) => b.kind === "free" && dayIndex(b.start) === d && !b.locked && elapsed(q.zone, monday, b.start, b.end) >= N)
    .sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start)[0];
  if (!leisure) options.push(option("leisure", null, null, `No unlocked leisure block on ${dayName} is ${planDuration(N)} or longer.`));
  else {
    const placed = block(leisure.start);
    const rest = leisure.end - placed.end > 0 ? [{ ...leisure, start: placed.end }] : [];
    options.push(option("leisure", placed, [...q.blocks.filter((b) => b.id !== leisure.id), ...rest, placed], null));
  }

  // open time: the first stretch of waking hours clear of every block and buffer
  const busy = union(q.blocks.map(padOf));
  const lo = d * 1440 + WAKING[0];
  const hi = d * 1440 + WAKING[1];
  let gapStart: number | null = null;
  let at = lo;
  for (const [a, z] of [...clip(busy, lo, hi), [hi, hi] as [number, number]]) {
    if (a - at >= N) {
      gapStart = at;
      break;
    }
    at = Math.max(at, z);
  }
  if (gapStart === null) options.push(option("gap", null, null, `${dayName} has no open stretch of ${planDuration(N)} between ${formatClock(WAKING[0])} and ${formatClock(WAKING[1])}.`));
  else {
    const placed = block(gapStart);
    options.push(option("gap", placed, [...q.blocks, placed], null));
  }

  // sleep: the night ending that day gives up its last minutes
  const night = q.blocks
    .filter((b) => b.kind === "sleep" && dayIndex(b.end - 1) === d)
    .sort((a, b) => elapsed(q.zone, monday, b.start, b.end) - elapsed(q.zone, monday, a.start, a.end) || a.start - b.start)[0];
  if (!night) options.push(option("sleep", null, null, `No sleep is planned for the night ending ${dayName}.`));
  else if (night.locked || cs.some((c) => c.type === "keep" && c.blockId === night.id)) options.push(option("sleep", null, null, `The night ending ${dayName} (${blockName(night)}) is locked.`));
  else if (night.end - N <= night.start) options.push(option("sleep", null, null, `The night ending ${dayName} is shorter than ${planDuration(N)}.`));
  else {
    const placed = block(night.end - N);
    options.push(option("sleep", placed, [...q.blocks.map((b) => (b.id === night.id ? { ...b, end: night.end - N } : b)), placed], null));
  }

  return { week: q.week, zone: q.zone, add, options };
}
