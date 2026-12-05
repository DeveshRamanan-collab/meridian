/**
 * The planner's exact arithmetic (PLAN.md 21.3): sleep opportunity per night and per week, free
 * time, conflicts between blocks and their buffers, and broken rules. Every figure is a sum of
 * real elapsed minutes through the plan's zone, so it is exact and labelled "=".
 *
 * Pure and fast, so the interface may call it on every frame of a drag; the core's
 * `planner.arithmetic` runs the same function when the drag ends, and that is what is shown.
 */
import type { BlockKind, IsoWeek, PlanArithmetic, PlanBlock, PlanConflict, PlanConstraint, PlanDay, PlanNight, PlanViolation } from "../contracts";
import { weekdayName } from "../util/format";
import { weekdayOf } from "../util/tz";
import { dayIndex, elapsed, mondayOf, planChange, planClock, planDate, planDuration, PLAN_MINUTE_MAX, PLAN_MINUTE_MIN, WEEK_MINUTES } from "./time";

export const BLOCK_KINDS: readonly BlockKind[] = ["sleep", "class", "shift", "study", "meal", "workout", "commute", "commitment", "free"];

const KIND_WORD: Record<BlockKind, string> = {
  sleep: "Sleep",
  class: "Class",
  shift: "Shift",
  study: "Study",
  meal: "Meal",
  workout: "Workout",
  commute: "Commute",
  commitment: "Commitment",
  free: "Free time",
};

const ID = /^[A-Za-z0-9_-]{1,40}$/;
const MAX_BLOCKS = 400;
const MAX_BUFFER = 240;

/** The first problem with a set of blocks, or null when they can be planned with. */
export function checkBlocks(blocks: PlanBlock[]): string | null {
  if (!Array.isArray(blocks)) return "Blocks must be a list.";
  if (blocks.length > MAX_BLOCKS) return `A plan holds at most ${MAX_BLOCKS} blocks.`;
  const seen = new Set<string>();
  for (const b of blocks) {
    if (!b || typeof b !== "object") return "A block is not an object.";
    if (typeof b.id !== "string" || !ID.test(b.id)) return "A block id must be 1 to 40 letters, digits, '-' or '_'.";
    if (seen.has(b.id)) return `Two blocks share the id ${b.id}.`;
    seen.add(b.id);
    if (!BLOCK_KINDS.includes(b.kind)) return `Block ${b.id} has an unknown kind.`;
    for (const [k, v] of [["start", b.start], ["end", b.end]] as const) {
      if (!Number.isInteger(v) || v < PLAN_MINUTE_MIN || v > PLAN_MINUTE_MAX) return `Block ${b.id} has a ${k} outside the plan's range (whole minutes from ${PLAN_MINUTE_MIN} to ${PLAN_MINUTE_MAX}).`;
    }
    if (b.end <= b.start) return `Block ${b.id} ends before it starts.`;
    if (b.end - b.start > WEEK_MINUTES) return `Block ${b.id} is longer than a week.`;
    for (const v of [b.bufferBefore, b.bufferAfter]) if (v !== undefined && (!Number.isInteger(v) || v < 0 || v > MAX_BUFFER)) return `Block ${b.id} has a buffer outside 0 to ${MAX_BUFFER} minutes.`;
    if (typeof b.locked !== "boolean") return `Block ${b.id} must say whether it is locked.`;
    if (!["you", "usual", "calendar"].includes(b.source)) return `Block ${b.id} has an unknown source.`;
    if (b.label !== undefined && (typeof b.label !== "string" || b.label.length > 120)) return `Block ${b.id}'s label must be text of at most 120 characters.`;
    if (b.activity !== undefined && (typeof b.activity !== "string" || b.activity.length > 60)) return `Block ${b.id}'s activity must be text of at most 60 characters.`;
  }
  return null;
}

/** The first problem with a set of rules, or null. */
export function checkConstraints(cs: PlanConstraint[]): string | null {
  if (!Array.isArray(cs)) return "Constraints must be a list.";
  for (const c of cs) {
    if (!c || typeof c !== "object") return "A constraint is not an object.";
    const kindOk = (k: unknown) => BLOCK_KINDS.includes(k as BlockKind);
    const min = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;
    switch (c.type) {
      case "noOverlap":
        break;
      case "minDuration":
        if (!kindOk(c.kind) || !min(c.minutes)) return "A minimum-duration rule needs a block kind and minutes.";
        break;
      case "window":
        if (!kindOk(c.kind) || !min(c.earliest) || !min(c.latest) || c.latest <= c.earliest || c.latest - c.earliest > 2880) return "A window rule needs a block kind and an earliest start before a latest end, in minutes from the day's midnight.";
        break;
      case "keep":
        if (typeof c.blockId !== "string" || !ID.test(c.blockId)) return "A keep rule needs a block id.";
        break;
      case "weeklyTotal":
        if (!kindOk(c.kind) || (c.min === undefined && c.max === undefined) || (c.min !== undefined && !min(c.min)) || (c.max !== undefined && !min(c.max))) return "A weekly-total rule needs a block kind and a minimum or a maximum in minutes.";
        break;
      default:
        return "A constraint has an unknown type.";
    }
  }
  return null;
}

/** A block's name in a sentence: its label, or its kind. */
export function blockName(b: PlanBlock): string {
  return b.label?.trim() || KIND_WORD[b.kind];
}

/** "Tue 09:00–Tue 11:00": a block's start and end as plan clocks. */
export const span = (b: PlanBlock) => `${planClock(b.start)}–${planClock(b.end)}`;

/** Sorted, merged intervals. */
export function union(iv: [number, number][]): [number, number][] {
  const s = iv.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const [a, b] of s) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

export function clip(iv: [number, number][], a: number, b: number): [number, number][] {
  return iv.map(([x, y]) => [Math.max(x, a), Math.min(y, b)] as [number, number]).filter(([x, y]) => y > x);
}

function nightsOf(zone: string, monday: number, blocks: PlanBlock[]): { inBed: number[]; ids: string[][] } {
  const inBed = [0, 0, 0, 0, 0, 0, 0];
  const ids: string[][] = [[], [], [], [], [], [], []];
  for (const b of blocks) {
    if (b.kind !== "sleep") continue;
    const i = dayIndex(b.end - 1);
    if (i < 0 || i > 6) continue;
    inBed[i] = (inBed[i] ?? 0) + elapsed(zone, monday, b.start, b.end);
    ids[i]!.push(b.id);
  }
  return { inBed, ids };
}

function freeOf(zone: string, monday: number, blocks: PlanBlock[]): { days: PlanDay[]; free: number } {
  const busy = blocks.filter((b) => b.kind !== "free");
  const cores = union(busy.map((b) => [b.start, b.end]));
  const padded = union(busy.map((b) => [b.start - (b.bufferBefore ?? 0), b.end + (b.bufferAfter ?? 0)]));
  const days: PlanDay[] = [];
  let free = 0;
  for (let i = 0; i < 7; i++) {
    const a = i * 1440;
    const z = a + 1440;
    const lengthMin = elapsed(zone, monday, a, z);
    const len = (iv: [number, number][]) => clip(iv, a, z).reduce((s, [x, y]) => s + elapsed(zone, monday, x, y), 0);
    const busyMin = len(padded);
    const coreMin = len(cores);
    const freeMin = lengthMin - busyMin;
    free += freeMin;
    days.push({ date: planDate(monday, i), lengthMin, freeMin, bufferMin: busyMin - coreMin });
  }
  return { days, free };
}

function conflictsOf(zone: string, monday: number, blocks: PlanBlock[]): PlanConflict[] {
  const busy = blocks.filter((b) => b.kind !== "free");
  const out: PlanConflict[] = [];
  for (let i = 0; i < busy.length; i++) {
    for (let j = i + 1; j < busy.length; j++) {
      const a = busy[i]!;
      const b = busy[j]!;
      const locked = a.locked || b.locked;
      const from = Math.max(a.start, b.start);
      const to = Math.min(a.end, b.end);
      if (from < to) {
        const minutes = elapsed(zone, monday, from, to);
        out.push({ a: a.id, b: b.id, from, to, minutes, kind: "overlap", locked, text: `${blockName(a)} (${span(a)}) overlaps ${blockName(b)} (${span(b)}) by ${planDuration(minutes)}.` });
        continue;
      }
      const pa: [number, number] = [a.start - (a.bufferBefore ?? 0), a.end + (a.bufferAfter ?? 0)];
      const pb: [number, number] = [b.start - (b.bufferBefore ?? 0), b.end + (b.bufferAfter ?? 0)];
      const pf = Math.max(pa[0], pb[0]);
      const pt = Math.min(pa[1], pb[1]);
      if (pf < pt) {
        const minutes = elapsed(zone, monday, pf, pt);
        const first = a.start <= b.start ? a : b;
        const second = first === a ? b : a;
        out.push({ a: a.id, b: b.id, from: pf, to: pt, minutes, kind: "buffer", locked, text: `The time needed around ${blockName(first)} and ${blockName(second)} (travel, changing) overlaps by ${planDuration(minutes)}: ${blockName(first)} ends ${planClock(first.end)}, ${blockName(second)} starts ${planClock(second.start)}.` });
      }
    }
  }
  return out.sort((x, y) => x.from - y.from || x.a.localeCompare(y.a));
}

function violationsOf(zone: string, monday: number, blocks: PlanBlock[], base: PlanBlock[] | undefined, cs: PlanConstraint[], totals: Record<BlockKind, number>): PlanViolation[] {
  const out: PlanViolation[] = [];
  for (const c of cs) {
    if (c.type === "minDuration") {
      for (const b of blocks.filter((x) => x.kind === c.kind)) {
        const d = elapsed(zone, monday, b.start, b.end);
        if (d < c.minutes) out.push({ constraint: c, blockIds: [b.id], text: `${blockName(b)} (${span(b)}) is ${planDuration(d)}, shorter than the ${planDuration(c.minutes)} it needs.` });
      }
    } else if (c.type === "window") {
      for (const b of blocks.filter((x) => x.kind === c.kind)) {
        const d = dayIndex(b.start);
        const fits = [d, d - 1].some((anchor) => b.start - anchor * 1440 >= c.earliest && b.end - anchor * 1440 <= c.latest);
        if (!fits) out.push({ constraint: c, blockIds: [b.id], text: `${blockName(b)} (${span(b)}) falls outside its allowed hours (${clockOfDay(c.earliest)} to ${clockOfDay(c.latest)}).` });
      }
    } else if (c.type === "keep") {
      const now = blocks.find((b) => b.id === c.blockId);
      const was = base?.find((b) => b.id === c.blockId);
      if (!now) out.push({ constraint: c, blockIds: [c.blockId], text: was ? `${blockName(was)} (${span(was)}) was to be kept but is gone.` : `A block to be kept (${c.blockId}) is not in the plan.` });
      else if (was && (was.start !== now.start || was.end !== now.end)) out.push({ constraint: c, blockIds: [c.blockId], text: `${blockName(now)} was to be kept at ${span(was)} but is now ${span(now)}.` });
    } else if (c.type === "weeklyTotal") {
      const t = totals[c.kind];
      const name = KIND_WORD[c.kind].toLowerCase();
      if (c.min !== undefined && t < c.min) out.push({ constraint: c, blockIds: blocks.filter((b) => b.kind === c.kind).map((b) => b.id), text: `Weekly ${name} = ${planDuration(t)}, ${planDuration(c.min - t)} short of the ${planDuration(c.min)} you set.` });
      if (c.max !== undefined && t > c.max) out.push({ constraint: c, blockIds: blocks.filter((b) => b.kind === c.kind).map((b) => b.id), text: `Weekly ${name} = ${planDuration(t)}, ${planDuration(t - c.max)} over the ${planDuration(c.max)} you set.` });
    }
  }
  return out;
}

function clockOfDay(m: number): string {
  const d = Math.floor(m / 1440);
  const r = m - d * 1440;
  return `${String(Math.floor(r / 60)).padStart(2, "0")}:${String(r % 60).padStart(2, "0")}${d > 0 ? " the next day" : ""}`;
}

function totalsOf(zone: string, monday: number, blocks: PlanBlock[], sleep: number): Record<BlockKind, number> {
  const t = Object.fromEntries(BLOCK_KINDS.map((k) => [k, 0])) as Record<BlockKind, number>;
  for (const b of blocks) {
    if (b.kind === "sleep") continue;
    const a = Math.max(b.start, 0);
    const z = Math.min(b.end, WEEK_MINUTES);
    if (z > a) t[b.kind] += elapsed(zone, monday, a, z);
  }
  t.sleep = sleep;
  return t;
}

/** "45 min × 4 nights" when every changed night moved by the same amount, else each night. */
export function breakdown(monday: number, nights: PlanNight[]): string {
  const changed = nights.filter((n) => n.changeMin !== null && n.changeMin !== 0);
  if (!changed.length) return "";
  const same = changed.every((n) => n.changeMin === changed[0]!.changeMin);
  if (same && changed.length > 1) return ` (${planChange(changed[0]!.changeMin!).replace(/^\+/, "")} × ${changed.length} nights)`;
  return ` (${changed.map((n) => `${planChange(n.changeMin!)} ${weekdayName(weekdayOf(monday + nights.indexOf(n)))}`).join(", ")})`;
}

export interface ArithmeticQuery {
  week: IsoWeek;
  zone: string;
  blocks: PlanBlock[];
  base?: PlanBlock[];
  constraints?: PlanConstraint[];
}

/** The exact arithmetic of a plan. Throws a plain `Error` naming the first problem with the input. */
export function planArithmetic(q: ArithmeticQuery): PlanArithmetic {
  const monday = mondayOf(q.week);
  if (monday === null) throw new Error(`"${String(q.week)}" is not an ISO week like 2026-W49.`);
  const problem = checkBlocks(q.blocks) ?? (q.base ? checkBlocks(q.base) : null) ?? checkConstraints(q.constraints ?? []);
  if (problem) throw new Error(problem);
  const { zone, blocks, base } = q;

  const now = nightsOf(zone, monday, blocks);
  const was = base ? nightsOf(zone, monday, base) : null;
  const nights: PlanNight[] = now.inBed.map((inBedMin, i) => {
    const baseInBedMin = was ? was.inBed[i]! : null;
    return { date: planDate(monday, i), inBedMin, baseInBedMin, changeMin: baseInBedMin === null ? null : inBedMin - baseInBedMin, blockIds: now.ids[i]! };
  });
  const sleepOpportunityMin = now.inBed.reduce((s, v) => s + v, 0);
  const baseSleepOpportunityMin = was ? was.inBed.reduce((s, v) => s + v, 0) : null;
  const { days, free } = freeOf(zone, monday, blocks);
  const baseFree = base ? freeOf(zone, monday, base).free : null;
  const totals = totalsOf(zone, monday, blocks, sleepOpportunityMin);
  const conflicts = conflictsOf(zone, monday, blocks);
  const violations = violationsOf(zone, monday, blocks, base, q.constraints ?? [], totals);

  const lines: string[] = [...conflicts.map((c) => c.text), ...violations.map((v) => v.text)];
  lines.push(`Sleep opportunity = ${planDuration(sleepOpportunityMin)} this week.`);
  if (baseSleepOpportunityMin !== null) lines.push(`Change = ${planChange(sleepOpportunityMin - baseSleepOpportunityMin)}${breakdown(monday, nights)}.`);
  lines.push(`Free time = ${planDuration(free)} this week${baseFree !== null ? ` (${planChange(free - baseFree)})` : ""}.`);

  return {
    week: q.week,
    zone,
    nights,
    sleepOpportunityMin,
    baseSleepOpportunityMin,
    sleepChangeMin: baseSleepOpportunityMin === null ? null : sleepOpportunityMin - baseSleepOpportunityMin,
    days,
    freeMin: free,
    baseFreeMin: baseFree,
    totals,
    conflicts,
    violations,
    blocked: conflicts.length > 0 || violations.length > 0,
    lines,
  };
}
