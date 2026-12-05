/**
 * The planner's smallest-change search (PLAN.md 21.5, A60): given a goal, the edit to the plan
 * that achieves it at the lowest cost, where cost is the real minutes the blocks' edges move plus
 * a penalty of 60 minutes for each day changed. Locked blocks and blocks under a "keep" rule never
 * move, and no edit may add a conflict or break a rule the plan kept.
 *
 * Sleep and weekly-total goals separate by night or by day: each night (or day) has a room, the
 * most it can grow before it meets another block, its buffers, its allowed hours or the per-night
 * cap. A dynamic programme over the seven nights then finds the exact optimum and counts every
 * tie. Evening goals move whole blocks, which interact, so they use beam search and report the
 * gap to a lower bound.
 *
 * Plain TypeScript, no DOM.
 */
import type { BlockKind, PlanArithmetic, PlanBlock, PlanConstraint, PlanEdit, PlanGoal, PlanRoom, PlanSearch, PlanSolution } from "../contracts";
import { formatClock, weekdayName } from "../util/format";
import { weekdayOf } from "../util/tz";
import { blockName, checkBlocks, checkConstraints, clip, planArithmetic, union } from "./arithmetic";
import { dayIndex, elapsed, mondayOf, planChange, planClock, planDate, planDuration, planSpan, PLAN_MINUTE_MAX, PLAN_MINUTE_MIN } from "./time";

export const PENALTY_PER_DAY = 60;
const STEP = 15;
export const DEFAULT_MAX_PER_NIGHT = 90;
export const DEFAULT_MAX_PER_DAY = 120;
const MAX_TIES_LISTED = 50;
const MAX_PATHS = 5000;
const MAX_GOAL = 7 * 24 * 60;
/** Weekly-total goals add time only inside waking hours. */
const WAKING: [number, number] = [7 * 60, 23 * 60];
/** The evening that evening goals free up, and the daytime blocks may move into. */
export const EVENING: [number, number] = [18 * 60, 23 * 60];
export const DAYTIME: [number, number] = [7 * 60, 18 * 60];
const BEAM_WIDTH = 32;

export interface SearchQuery {
  week: string;
  zone: string;
  blocks: PlanBlock[];
  goal: PlanGoal;
  constraints?: PlanConstraint[];
}

const floor15 = (m: number) => Math.max(0, Math.floor(m / STEP) * STEP);
const padOf = (b: PlanBlock): [number, number] => [b.start - (b.bufferBefore ?? 0), b.end + (b.bufferAfter ?? 0)];
const spanOf = (b: { start: number; end: number }) => planSpan(b.start, b.end);

/** The first problem with a goal, or null. */
export function checkGoal(g: PlanGoal): string | null {
  if (!g || typeof g !== "object") return "A goal must be an object.";
  if (!["sleepOpportunity", "weeklyTotal", "eveningFree"].includes(g.type)) return "A goal's type is sleepOpportunity, weeklyTotal or eveningFree.";
  const minutes = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v > 0 && v <= MAX_GOAL;
  if (!minutes(g.addMin)) return `A goal needs addMin: whole minutes from 1 to ${MAX_GOAL}.`;
  switch (g.type) {
    case "sleepOpportunity":
      if (g.direction !== undefined && !["earlier", "later", "either"].includes(g.direction)) return 'A sleep goal\'s direction is "earlier", "later" or "either".';
      if (g.maxPerNightMin !== undefined && !(Number.isInteger(g.maxPerNightMin) && g.maxPerNightMin >= STEP && g.maxPerNightMin <= 720)) return "maxPerNightMin must be whole minutes from 15 to 720.";
      return null;
    case "weeklyTotal":
      if (!["class", "shift", "study", "meal", "workout", "commute", "commitment"].includes(g.kind)) return "A weekly-total goal needs a block kind other than sleep or free.";
      if (g.maxPerDayMin !== undefined && !(Number.isInteger(g.maxPerDayMin) && g.maxPerDayMin >= STEP && g.maxPerDayMin <= 960)) return "maxPerDayMin must be whole minutes from 15 to 960.";
      return null;
    case "eveningFree":
      return null;
    default:
      return "A goal's type is sleepOpportunity, weeklyTotal or eveningFree.";
  }
}

// ───────────────────────────────────────────────────────────── checking a solution

/** Conflicts and broken rules as keys, so a solution can be checked for new ones. */
export function problemKeys(a: PlanArithmetic, cs: PlanConstraint[]): Set<string> {
  const keys = new Set<string>();
  for (const c of a.conflicts) keys.add(`c:${[c.a, c.b].sort().join("|")}`);
  for (const v of a.violations) keys.add(`v:${cs.indexOf(v.constraint)}:${v.constraint.type === "weeklyTotal" ? "" : v.blockIds.join(",")}`);
  return keys;
}

export function newProblems(after: PlanArithmetic, before: Set<string>, cs: PlanConstraint[]): string[] {
  return [...problemKeys(after, cs)].filter((k) => !before.has(k));
}

// ───────────────────────────────────────────────────────────── the exact search

interface Option {
  /** Wall-clock minutes added (0 = unchanged). */
  x: number;
  /** Real minutes gained toward the goal. */
  gain: number;
  cost: number;
}

interface Unit {
  /** Plan day (0 = Monday): the wake day of a night, or the day of a weekly-total addition. */
  day: number;
  options: Option[];
  room: PlanRoom;
  /** Makes the edit for `x` minutes. */
  apply: (x: number) => { blocks: (bs: PlanBlock[]) => PlanBlock[]; edit: PlanEdit };
}

/**
 * Minimum total cost reaching `goal` minutes of gain, with the number of ways and up to
 * `MAX_PATHS` optimal choices (an option index per unit). Null when the goal cannot be reached.
 */
function dynamicProgramme(units: Unit[], goal: number): { cost: number; count: number; paths: number[][] } | null {
  const n = units.length;
  const best = Array.from({ length: n + 1 }, () => new Float64Array(goal + 1).fill(Infinity));
  const count = Array.from({ length: n + 1 }, () => new Float64Array(goal + 1));
  const preds: { g: number; k: number }[][][] = Array.from({ length: n + 1 }, () => Array.from({ length: goal + 1 }, () => []));
  best[0]![0] = 0;
  count[0]![0] = 1;
  for (let i = 0; i < n; i++) {
    const opts = units[i]!.options;
    for (let g = 0; g <= goal; g++) {
      const c0 = best[i]![g]!;
      if (!Number.isFinite(c0)) continue;
      for (let k = 0; k < opts.length; k++) {
        const o = opts[k]!;
        const g2 = Math.min(goal, g + o.gain);
        const c = c0 + o.cost;
        const cur = best[i + 1]![g2]!;
        if (c < cur) {
          best[i + 1]![g2] = c;
          count[i + 1]![g2] = count[i]![g]!;
          preds[i + 1]![g2] = [{ g, k }];
        } else if (c === cur) {
          count[i + 1]![g2] += count[i]![g]!;
          preds[i + 1]![g2]!.push({ g, k });
        }
      }
    }
  }
  const cost = best[n]![goal]!;
  if (!Number.isFinite(cost)) return null;
  const paths: number[][] = [];
  const walk = (i: number, g: number, tail: number[]) => {
    if (paths.length >= MAX_PATHS) return;
    if (i === 0) {
      paths.push(tail);
      return;
    }
    for (const p of preds[i]![g]!) walk(i - 1, p.g, [p.k, ...tail]);
  };
  walk(n, goal, []);
  return { cost, count: count[n]![goal]!, paths };
}

/** Doing nothing, or adding 15-minute steps from `minX` up to `cap`; each changed night or day pays the penalty. */
function optionsFor(cap: number, minX: number, gainOf: (x: number) => number): Option[] {
  const out: Option[] = [{ x: 0, gain: 0, cost: 0 }];
  for (let x = Math.max(STEP, minX); x <= cap; x += STEP) {
    const gain = gainOf(x);
    if (gain > 0) out.push({ x, gain, cost: gain + PENALTY_PER_DAY });
  }
  return out;
}

function solutionOf(q: SearchQuery, units: Unit[], choice: number[]): PlanSolution {
  let blocks = q.blocks.map((b) => ({ ...b }));
  const edits: PlanEdit[] = [];
  let gain = 0;
  let cost = 0;
  let moved = 0;
  let days = 0;
  choice.forEach((k, i) => {
    const o = units[i]!.options[k]!;
    if (o.x === 0) return;
    const { blocks: f, edit } = units[i]!.apply(o.x);
    blocks = f(blocks);
    edits.push(edit);
    gain += o.gain;
    cost += o.cost;
    moved += edit.movedMin;
    days++;
  });
  const what = q.goal.type === "sleepOpportunity" ? "sleep opportunity" : q.goal.type === "weeklyTotal" ? `${q.goal.kind}` : "open evening time";
  const text = `${planChange(gain)} of ${what} by changing ${days} ${q.goal.type === "sleepOpportunity" ? (days === 1 ? "night" : "nights") : days === 1 ? "day" : "days"}: ${edits.map((e) => e.text).join(" ")}`;
  return { edits, blocks, gainMin: gain, movedMin: moved, daysChanged: days, cost, text };
}

/** Most evenly spread first, then the earliest days. */
function evenness(units: Unit[], choice: number[]): number[] {
  const xs = choice.map((k, i) => units[i]!.options[k]!.x);
  return [Math.max(...xs), xs.reduce((s, x) => s + x * x, 0), ...xs.map((x) => -x)];
}

const compare = (a: number[], b: number[]) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
};

// ───────────────────────────────────────────────────────────── rooms

/** The latest a block may start earlier to: other blocks before it, their buffers, the plan's range. */
function earliestStart(b: PlanBlock, others: PlanBlock[]): { at: number; limit: string } {
  let at = PLAN_MINUTE_MIN;
  let limit = "the start of the plan";
  for (const o of others) {
    if (o.kind === "free" || o.id === b.id || o.start >= b.start) continue;
    const bound = o.end + (o.bufferAfter ?? 0) + (b.bufferBefore ?? 0);
    if (bound > at) {
      at = bound;
      limit = `${blockName(o)} (${spanOf(o)})${o.bufferAfter ? ` and its ${o.bufferAfter} min after` : ""}`;
    }
  }
  return { at, limit };
}

/** The latest a block may end: other blocks after it and their buffers, the plan's range. */
function latestEnd(b: PlanBlock, others: PlanBlock[]): { at: number; limit: string } {
  let at = PLAN_MINUTE_MAX;
  let limit = "the end of the plan";
  for (const o of others) {
    if (o.kind === "free" || o.id === b.id || o.start < b.start || (o.start === b.start && o.end <= b.end)) continue;
    const bound = o.start - (o.bufferBefore ?? 0) - (b.bufferAfter ?? 0);
    if (bound < at) {
      at = bound;
      limit = `${o.bufferBefore ? `the ${o.bufferBefore} min before ` : ""}${blockName(o)} (${spanOf(o)})`;
    }
  }
  return { at, limit };
}

/** The window a block of its kind must stay in, anchored on the day it fits now; null without a rule. */
function windowOf(b: PlanBlock, cs: PlanConstraint[]): { lo: number; hi: number; text: string } | null {
  let lo = -Infinity;
  let hi = Infinity;
  let text = "";
  for (const c of cs) {
    if (c.type !== "window" || c.kind !== b.kind) continue;
    const d = dayIndex(b.start);
    const anchor = [d, d - 1].find((a) => b.start - a * 1440 >= c.earliest && b.end - a * 1440 <= c.latest);
    if (anchor === undefined) return { lo: b.start, hi: b.end, text: "its allowed hours, which it already breaks" };
    lo = Math.max(lo, anchor * 1440 + c.earliest);
    hi = Math.min(hi, anchor * 1440 + c.latest);
    text = `your allowed hours for ${blockName(b).toLowerCase()}`;
  }
  return Number.isFinite(lo) || Number.isFinite(hi) ? { lo, hi, text } : null;
}

const nightName = (monday: number, i: number) => `the night ending ${weekdayName(weekdayOf(monday + i))}`;

function sleepUnits(q: SearchQuery, monday: number, goal: Extract<PlanGoal, { type: "sleepOpportunity" }>, keep: Set<string>): Unit[] {
  const dir = goal.direction ?? "earlier";
  const cap = goal.maxPerNightMin ?? DEFAULT_MAX_PER_NIGHT;
  const cs = q.constraints ?? [];
  const units: Unit[] = [];
  for (let i = 0; i < 7; i++) {
    const date = planDate(monday, i);
    const b = q.blocks.filter((x) => x.kind === "sleep" && dayIndex(x.end - 1) === i).sort((u, v) => elapsed(q.zone, monday, v.start, v.end) - elapsed(q.zone, monday, u.start, u.end) || u.start - v.start)[0];
    const none = (limit: string): Unit => ({ day: i, options: [{ x: 0, gain: 0, cost: 0 }], room: { date, minutes: 0, limit }, apply: () => { throw new Error("no room"); } });
    if (!b) {
      units.push(none("no sleep is planned"));
      continue;
    }
    if (b.locked || keep.has(b.id)) {
      units.push(none(b.locked ? "a locked night" : "a rule that keeps it as it is"));
      continue;
    }
    const win = windowOf(b, cs);
    let early = 0;
    let earlyLimit = "";
    if (dir !== "later") {
      const e = earliestStart(b, q.blocks);
      let at = e.at;
      earlyLimit = e.limit;
      if (win && win.lo > at) [at, earlyLimit] = [win.lo, win.text];
      early = floor15(b.start - at);
    }
    let late = 0;
    let lateLimit = "";
    if (dir !== "earlier") {
      const l = latestEnd(b, q.blocks);
      let at = Math.min(l.at, (i + 1) * 1440);
      lateLimit = l.at <= (i + 1) * 1440 ? l.limit : "midnight, when the night would become the next day's";
      if (win && win.hi < at) [at, lateLimit] = [win.hi, win.text];
      late = floor15(at - b.end);
    }
    const room = Math.min(cap, early + late);
    const limit = early + late > cap ? `the ${planDuration(cap)} a night may move` : [earlyLimit, lateLimit].filter(Boolean).join("; ");
    const split = (x: number) => {
      const e = dir === "later" ? 0 : Math.min(x, early);
      return { e, l: x - e };
    };
    const edge = (x: number) => {
      const { e, l } = split(x);
      return { start: b.start - e, end: b.end + l };
    };
    const gainOf = (x: number) => {
      const t = edge(x);
      return elapsed(q.zone, monday, t.start, t.end) - elapsed(q.zone, monday, b.start, b.end);
    };
    units.push({
      day: i,
      options: optionsFor(room, STEP, gainOf),
      room: { date, minutes: room, limit },
      apply: (x) => {
        const t = edge(x);
        const { e, l } = split(x);
        const parts = [e ? `lights-out ${planClock(b.start)} → ${planClock(t.start)}` : "", l ? `up ${planClock(b.end)} → ${planClock(t.end)}` : ""].filter(Boolean).join(", ");
        const gained = gainOf(x);
        return {
          blocks: (bs) => bs.map((x2) => (x2.id === b.id ? { ...x2, ...t } : x2)),
          edit: { blockId: b.id, change: "lengthened", from: { start: b.start, end: b.end }, to: t, movedMin: gained, text: `${upperFirst(nightName(monday, i))}: ${parts} (${planChange(gained)}).` },
        };
      },
    });
  }
  return units;
}

const upperFirst = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** Open time on a day inside a window: gaps between the padded busy blocks (leisure counts as busy here). */
function openGaps(blocks: PlanBlock[], from: number, to: number, ignore?: string): [number, number][] {
  const busy = union(blocks.filter((b) => b.id !== ignore).map(padOf));
  const gaps: [number, number][] = [];
  let at = from;
  for (const [a, z] of clip(busy, from, to)) {
    if (a > at) gaps.push([at, a]);
    at = Math.max(at, z);
  }
  if (to > at) gaps.push([at, to]);
  return gaps;
}

function totalUnits(q: SearchQuery, monday: number, goal: Extract<PlanGoal, { type: "weeklyTotal" }>, keep: Set<string>, newId: () => string): Unit[] {
  const cap = goal.maxPerDayMin ?? DEFAULT_MAX_PER_DAY;
  const cs = q.constraints ?? [];
  const minDur = Math.max(STEP, ...cs.filter((c): c is Extract<PlanConstraint, { type: "minDuration" }> => c.type === "minDuration" && c.kind === goal.kind).map((c) => c.minutes));
  const word = goal.kind;
  const units: Unit[] = [];
  for (let d = 0; d < 7; d++) {
    const date = planDate(monday, d);
    const lo = d * 1440 + WAKING[0];
    const hi = d * 1440 + WAKING[1];
    // the first movable block of the kind that day, lengthened later then earlier
    const carrier = q.blocks.filter((b) => b.kind === goal.kind && dayIndex(b.start) === d && !b.locked && !keep.has(b.id)).sort((a, b) => a.start - b.start)[0];
    let extend = { room: 0, limit: "", early: 0, late: 0 };
    if (carrier) {
      const win = windowOf(carrier, cs);
      const e = earliestStart(carrier, q.blocks);
      const l = latestEnd(carrier, q.blocks);
      let eAt = Math.max(e.at, lo);
      let lAt = Math.min(l.at, hi);
      let eLimit = e.at >= lo ? e.limit : `${formatClock(WAKING[0])}, the start of waking hours`;
      let lLimit = l.at <= hi ? l.limit : `${formatClock(WAKING[1])}, the end of waking hours`;
      if (win && win.lo > eAt) [eAt, eLimit] = [win.lo, win.text];
      if (win && win.hi < lAt) [lAt, lLimit] = [win.hi, win.text];
      const early = floor15(carrier.start - eAt);
      const late = floor15(lAt - carrier.end);
      extend = { room: early + late, limit: [lLimit, eLimit].join("; "), early, late };
    }
    // or a new block in the day's longest open gap in waking hours
    const gaps = openGaps(q.blocks, lo, hi).map(([a, z]) => ({ a, z, len: floor15(z - a) }));
    const gap = gaps.sort((u, v) => v.len - u.len || u.a - v.a)[0];
    const fresh = gap && gap.len >= minDur ? gap : null;
    const useExtend = extend.room >= (fresh?.len ?? 0) && extend.room > 0;
    const roomRaw = useExtend ? extend.room : (fresh?.len ?? 0);
    const room = Math.min(cap, roomRaw);
    const limit = roomRaw > cap ? `the ${planDuration(cap)} a day may add` : useExtend ? extend.limit : fresh ? "the longest open stretch of the day" : "no open stretch long enough in waking hours";
    const apply = (x: number) => {
      if (useExtend && carrier) {
        const l = Math.min(x, extend.late);
        const e = x - l;
        const to = { start: carrier.start - e, end: carrier.end + l };
        return {
          blocks: (bs: PlanBlock[]) => bs.map((b) => (b.id === carrier.id ? { ...b, ...to } : b)),
          edit: { blockId: carrier.id, change: "lengthened" as const, from: { start: carrier.start, end: carrier.end }, to, movedMin: x, text: `${blockName(carrier)} on ${weekdayName(weekdayOf(monday + d))}: ${spanOf(carrier)} → ${spanOf(to)} (${planChange(x)}).` },
        };
      }
      const id = newId();
      const to = { start: fresh!.a, end: fresh!.a + x };
      const block: PlanBlock = { id, kind: goal.kind, start: to.start, end: to.end, locked: false, source: "you" };
      return {
        blocks: (bs: PlanBlock[]) => [...bs, block],
        edit: { blockId: id, change: "added" as const, from: null, to, movedMin: x, text: `New ${word} on ${weekdayName(weekdayOf(monday + d))}: ${spanOf(to)} (${planChange(x)}).` },
      };
    };
    units.push({ day: d, options: optionsFor(room, useExtend ? STEP : minDur, (x) => x), room: { date, minutes: room, limit }, apply });
  }
  return units;
}

// ───────────────────────────────────────────────────────────── evenings: beam search

/** Open minutes from 18:00 to 23:00 on each plan day: not inside a block other than "free", nor its buffers. */
export function eveningOpen(blocks: PlanBlock[]): number[] {
  const busy = union(blocks.filter((b) => b.kind !== "free").map(padOf));
  return Array.from({ length: 7 }, (_, d) => {
    const a = d * 1440 + EVENING[0];
    const z = d * 1440 + EVENING[1];
    return z - a - clip(busy, a, z).reduce((s, [x, y]) => s + y - x, 0);
  });
}

interface BeamState {
  blocks: PlanBlock[];
  moved: Map<string, { from: PlanBlock; to: PlanBlock }>;
  gain: number;
  movedMin: number;
  days: Set<number>;
  cost: number;
}

function eveningSearch(q: SearchQuery, monday: number, goal: number, keep: Set<string>, before: Set<string>): { best: BeamState | null; lowerBound: number } {
  const cs = q.constraints ?? [];
  const open0 = eveningOpen(q.blocks).reduce((s, v) => s + v, 0);
  const movable = q.blocks.filter((b) => b.kind !== "free" && b.kind !== "sleep" && !b.locked && !keep.has(b.id) && (() => {
    const d = dayIndex(b.start);
    const [a, z] = padOf(b);
    return z > d * 1440 + EVENING[0] && a < d * 1440 + EVENING[1];
  })());

  // lower bound: each block's least shift to leave the evening, and the fewest days that can free enough
  const freed = (b: PlanBlock) => {
    const d = dayIndex(b.start);
    const [a, z] = padOf(b);
    return Math.max(0, Math.min(z, d * 1440 + EVENING[1]) - Math.max(a, d * 1440 + EVENING[0]));
  };
  const minShift = (b: PlanBlock) => Math.max(1, padOf(b)[1] - (dayIndex(b.start) * 1440 + EVENING[0]));
  const items = movable.map((b) => ({ w: freed(b), c: minShift(b), d: dayIndex(b.start) }));
  const knap = new Float64Array(goal + 1).fill(Infinity);
  knap[0] = 0;
  for (const it of items) for (let g = goal; g >= 0; g--) if (Number.isFinite(knap[g]!)) knap[Math.min(goal, g + it.w)] = Math.min(knap[Math.min(goal, g + it.w)]!, knap[g]! + it.c);
  const perDay = [0, 0, 0, 0, 0, 0, 0];
  for (const it of items) perDay[it.d] += it.w;
  const sorted = [...perDay].sort((a, b) => b - a);
  let k = 0;
  for (let s = 0; k < 7 && s < goal; k++) s += sorted[k]!;
  const lowerBound = Number.isFinite(knap[goal]!) ? knap[goal]! + PENALTY_PER_DAY * k : Infinity;

  // candidate places for a block: daytime starts on its own day, closest first
  const places = (b: PlanBlock, blocks: PlanBlock[]): PlanBlock[] => {
    const d = dayIndex(b.start);
    const len = b.end - b.start;
    const out: PlanBlock[] = [];
    for (let s = d * 1440 + DAYTIME[0] + (b.bufferBefore ?? 0); s + len + (b.bufferAfter ?? 0) <= d * 1440 + DAYTIME[1]; s += STEP) {
      const c = { ...b, start: s, end: s + len };
      const [a, z] = padOf(c);
      if (blocks.some((o) => o.id !== b.id && o.kind !== "free" && padOf(o)[0] < z && a < padOf(o)[1])) continue;
      out.push(c);
    }
    return out.sort((u, v) => Math.abs(u.start - b.start) - Math.abs(v.start - b.start) || v.start - u.start).slice(0, 3);
  };

  let beam: BeamState[] = [{ blocks: q.blocks, moved: new Map(), gain: 0, movedMin: 0, days: new Set(), cost: 0 }];
  let best: BeamState | null = null;
  for (let depth = 0; depth < movable.length && beam.length; depth++) {
    const next: BeamState[] = [];
    for (const s of beam) {
      for (const b of movable) {
        if (s.moved.has(b.id)) continue;
        const cur = s.blocks.find((x) => x.id === b.id)!;
        for (const c of places(cur, s.blocks)) {
          const blocks = s.blocks.map((x) => (x.id === b.id ? c : x));
          const gain = eveningOpen(blocks).reduce((t, v) => t + v, 0) - open0;
          if (gain <= s.gain) continue;
          const movedMin = s.movedMin + Math.abs(elapsed(q.zone, monday, b.start, c.start));
          const days = new Set(s.days).add(dayIndex(b.start));
          const st: BeamState = { blocks, moved: new Map(s.moved).set(b.id, { from: b, to: c }), gain, movedMin, days, cost: movedMin + PENALTY_PER_DAY * days.size };
          if (gain >= goal) {
            const a = planArithmetic({ week: q.week, zone: q.zone, blocks, base: q.blocks, constraints: cs });
            if (newProblems(a, before, cs).length) continue;
            if (!best || st.cost < best.cost) best = st;
          } else next.push(st);
        }
      }
    }
    // keep the states that free the most evening per minute of cost, and drop any that cannot beat the best
    beam = next
      .filter((s) => !best || s.cost < best.cost)
      .sort((u, v) => v.gain / (v.cost || 1) - u.gain / (u.cost || 1) || u.cost - v.cost)
      .slice(0, BEAM_WIDTH);
  }
  return { best, lowerBound };
}

// ───────────────────────────────────────────────────────────── the search

/** The smallest change to `q.blocks` that achieves `q.goal`. Throws a plain `Error` for bad input. */
export function minimumChange(q: SearchQuery): PlanSearch {
  const monday = mondayOf(q.week);
  if (monday === null) throw new Error(`"${String(q.week)}" is not an ISO week like 2026-W49.`);
  const cs = q.constraints ?? [];
  const problem = checkBlocks(q.blocks) ?? checkConstraints(cs) ?? checkGoal(q.goal);
  if (problem) throw new Error(problem);
  const goal = q.goal;
  const keep = new Set(cs.flatMap((c) => (c.type === "keep" ? [c.blockId] : [])));
  const start = planArithmetic({ week: q.week, zone: q.zone, blocks: q.blocks, constraints: cs });
  const before = problemKeys(start, cs);
  const taken = new Set(q.blocks.map((b) => b.id));
  let serial = 0;
  const newId = () => {
    let id: string;
    do id = `added-${++serial}`;
    while (taken.has(id));
    taken.add(id);
    return id;
  };
  const base: PlanSearch = { week: q.week, zone: q.zone, goal, method: "exact", feasible: false, penaltyPerDayMin: PENALTY_PER_DAY, best: null, arithmetic: null, ties: [], tieCount: 0, lowerBound: null, gap: null, room: [], lines: [] };
  const what = goal.type === "sleepOpportunity" ? "sleep opportunity" : goal.type === "weeklyTotal" ? goal.kind : "open evening time (18:00 to 23:00)";

  // a weekly maximum the goal would break makes it impossible however the time is found
  const kind: BlockKind | null = goal.type === "sleepOpportunity" ? "sleep" : goal.type === "weeklyTotal" ? goal.kind : null;
  const max = kind ? cs.find((c): c is Extract<PlanConstraint, { type: "weeklyTotal" }> => c.type === "weeklyTotal" && c.kind === kind && c.max !== undefined) : undefined;
  if (kind && max && start.totals[kind] + goal.addMin > max.max!) {
    return { ...base, lines: [`No plan can add ${planDuration(goal.addMin)} of ${what}: your weekly limit is ${planDuration(max.max!)} and the plan already has ${planDuration(start.totals[kind])}.`] };
  }

  if (goal.type === "eveningFree") {
    const { best, lowerBound } = eveningSearch(q, monday, goal.addMin, keep, before);
    if (!best) {
      return { ...base, method: "beam", lowerBound: Number.isFinite(lowerBound) ? lowerBound : null, lines: [`No way was found to open ${planDuration(goal.addMin)} more of your evenings by moving blocks that are not locked into the same day's daytime (${formatClock(DAYTIME[0])} to ${formatClock(DAYTIME[1])}).`] };
    }
    const edits: PlanEdit[] = [...best.moved.values()].map(({ from, to }) => ({ blockId: from.id, change: "moved", from: { start: from.start, end: from.end }, to: { start: to.start, end: to.end }, movedMin: Math.abs(elapsed(q.zone, monday, from.start, to.start)), text: `${blockName(from)}: ${spanOf(from)} → ${spanOf(to)}.` }));
    const sol: PlanSolution = { edits, blocks: best.blocks, gainMin: best.gain, movedMin: best.movedMin, daysChanged: best.days.size, cost: best.cost, text: `${planChange(best.gain)} of open evening time by moving ${edits.length} ${edits.length === 1 ? "block" : "blocks"}: ${edits.map((e) => e.text).join(" ")}` };
    const lb = Math.min(lowerBound, best.cost);
    return {
      ...base,
      method: "beam",
      feasible: true,
      best: sol,
      arithmetic: planArithmetic({ week: q.week, zone: q.zone, blocks: best.blocks, base: q.blocks, constraints: cs }),
      tieCount: 1,
      lowerBound: lb,
      gap: best.cost - lb,
      lines: [sol.text, `Cost = ${planDuration(best.movedMin)} moved + ${PENALTY_PER_DAY} min × ${best.days.size} ${best.days.size === 1 ? "day" : "days"} changed = ${best.cost} min. Found by beam search; no change can cost less than ${lb} min, so it is at most ${best.cost - lb} min from the best possible.`],
    };
  }

  const units = goal.type === "sleepOpportunity" ? sleepUnits(q, monday, goal, keep) : totalUnits(q, monday, goal, keep, newId);
  const room = units.map((u) => u.room);
  const dp = dynamicProgramme(units, goal.addMin);
  const roomTotal = room.reduce((s, r) => s + r.minutes, 0);
  if (!dp) {
    const tight = room.filter((r) => r.minutes < (goal.type === "sleepOpportunity" ? (goal.maxPerNightMin ?? DEFAULT_MAX_PER_NIGHT) : (goal.maxPerDayMin ?? DEFAULT_MAX_PER_DAY)));
    return {
      ...base,
      room,
      lines: [
        `No plan can add ${planDuration(goal.addMin)} of ${what} without moving a locked block or making a conflict: the week has room for ${planDuration(roomTotal)}.`,
        ...tight.map((r) => `${weekdayName(weekdayOf(monday + room.indexOf(r)))}: ${r.minutes ? planDuration(r.minutes) : "no room"}, limited by ${r.limit}.`),
      ],
    };
  }
  const ordered = dp.paths.map((p) => ({ p, key: evenness(units, p) })).sort((a, b) => compare(a.key, b.key));
  const sols: PlanSolution[] = [];
  for (const { p } of ordered) {
    const sol = solutionOf(q, units, p);
    const a = planArithmetic({ week: q.week, zone: q.zone, blocks: sol.blocks, base: q.blocks, constraints: cs });
    if (newProblems(a, before, cs).length) continue; // rooms keep clear of every block; this is a guard
    sols.push(sol);
    if (sols.length > MAX_TIES_LISTED) break;
  }
  const best = sols[0] ?? null;
  if (!best) return { ...base, room, lines: [`No plan can add ${planDuration(goal.addMin)} of ${what} without making a conflict or breaking a rule.`] };
  const arithmetic = planArithmetic({ week: q.week, zone: q.zone, blocks: best.blocks, base: q.blocks, constraints: cs });
  const unit = goal.type === "sleepOpportunity" ? "night" : "day";
  return {
    ...base,
    feasible: true,
    best,
    arithmetic,
    ties: sols.slice(1, MAX_TIES_LISTED + 1),
    tieCount: dp.count,
    lowerBound: dp.cost,
    gap: 0,
    room,
    lines: [
      best.text,
      `Cost = ${planDuration(best.movedMin)} moved + ${PENALTY_PER_DAY} min × ${best.daysChanged} ${best.daysChanged === 1 ? unit : `${unit}s`} changed = ${best.cost} min, the least possible.`,
      dp.count > 1 ? `${dp.count - 1} other ${dp.count === 2 ? "plan costs" : "plans cost"} exactly the same; this one spreads the change most evenly.` : "No other plan costs as little.",
    ],
  };
}
