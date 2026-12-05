/**
 * What if?, finding a change (PLAN.md 21.3 and 21.5): the small rules and the words of the three
 * tools under the calendar. Plain TypeScript with no DOM.
 *
 * Nothing here searches, scores or adds anything up. The smallest change, the places the time
 * could come from and the trade-off weeks are the planner's. These functions build what is asked
 * of it, say its answers in the screen's own clock style, and decide what the calendar outlines.
 */
import type { BlockKind, IsoDate, PlanBlock, PlanEdit, PlanFrontier, PlanFrontierPoint, PlanGoal, PlanPriority, PlanSearch, PlanSolution, PlanSubstitution, PlanSubstitutionOption, PriorityKind } from "@/contracts";
import { planChange, planDuration } from "@/planner/time";
import { formatWeekday } from "@/ui/format";
import { DAY_MIN, blockTitle, kindOf, newBlockId, spanWords } from "./plan-rules";

// ───────────────────────────────────────────────────────────── what is asked for

/** What a smallest change can be asked to give more of. */
export type GoalWhat = "sleep" | "evening" | "study" | "workout";
/** How a night may grow: lights-out earlier, up later, or lights-out first and then the wake time. */
export type SleepWay = "earlier" | "later" | "either";

export const GOALS: readonly { what: GoalWhat; label: string; of: string; tip: string }[] = [
  { what: "sleep", label: "Sleep opportunity", of: "sleep opportunity", tip: "Time in bed across the week's nights" },
  { what: "evening", label: "Open evenings", of: "open evening time", tip: "Time between 6:00 pm and 11:00 pm that no block or buffer covers" },
  { what: "study", label: "Study", of: "study", tip: "Time in study blocks across the week" },
  { what: "workout", label: "Workouts", of: "workout time", tip: "Time in workout blocks across the week" },
];

export const SLEEP_WAYS: readonly { way: SleepWay; label: string }[] = [
  { way: "earlier", label: "Lights-out earlier" },
  { way: "later", label: "Up later" },
  { way: "either", label: "Either" },
];

/** Amounts go in quarter hours, as blocks do. */
export const AMOUNT_STEP = 15;
export const AMOUNT_MIN = 15;
export const AMOUNT_MAX = 600;

/** An amount as the tools take it: whole quarter hours from 15 minutes to 10 hours. */
export function amountOf(minutes: number): number {
  if (!Number.isFinite(minutes)) return AMOUNT_MIN;
  return Math.min(Math.max(Math.round(minutes / AMOUNT_STEP) * AMOUNT_STEP, AMOUNT_MIN), AMOUNT_MAX);
}

/** The goal as the planner takes it. */
export function goalOf(what: GoalWhat, minutes: number, way: SleepWay): PlanGoal {
  const addMin = amountOf(minutes);
  if (what === "sleep") return { type: "sleepOpportunity", addMin, direction: way };
  if (what === "evening") return { type: "eveningFree", addMin };
  return { type: "weeklyTotal", kind: what, addMin };
}

/** "1 h 30 min more sleep opportunity", for a heading and for a screen reader. */
export function goalWords(goal: PlanGoal): string {
  const of = goal.type === "sleepOpportunity" ? "sleep opportunity" : goal.type === "eveningFree" ? "open evening time" : goal.kind === "workout" ? "workout time" : kindOf(goal.kind).label.toLowerCase();
  return `${planDuration(goal.addMin)} more ${of}`;
}

/** A goal as one string, to read an answer under. */
export function goalKey(goal: PlanGoal): string {
  return goal.type === "sleepOpportunity" ? `sleep:${goal.addMin}:${goal.direction ?? "earlier"}` : goal.type === "eveningFree" ? `evening:${goal.addMin}` : `total:${goal.kind}:${goal.addMin}`;
}

// ───────────────────────────────────────────────────────────── a proposed plan on the calendar

/** The blocks of a proposed plan that are somewhere else, another length or new: outlined where they would be. */
export function proposedBlocks(now: readonly PlanBlock[], proposed: readonly PlanBlock[]): PlanBlock[] {
  const have = new Map(now.map((b) => [b.id, b]));
  return proposed.filter((b) => {
    const was = have.get(b.id);
    return !was || was.start !== b.start || was.end !== b.end;
  });
}

/** The ids of blocks a proposed plan would take out. */
export function droppedIds(now: readonly PlanBlock[], proposed: readonly PlanBlock[]): Set<string> {
  const kept = new Set(proposed.map((b) => b.id));
  return new Set(now.filter((b) => !kept.has(b.id)).map((b) => b.id));
}

/**
 * A proposed plan as it lands on the screen. A block the planner made carries the planner's own
 * id ("added", "added-1"), which a second proposal would use again, so each one is given an id
 * of the plan's own, as a block added by hand has.
 */
export function adoptBlocks(now: readonly PlanBlock[], proposed: readonly PlanBlock[]): PlanBlock[] {
  const have = new Set(now.map((b) => b.id));
  const out: PlanBlock[] = [];
  for (const b of proposed) out.push(have.has(b.id) ? b : { ...b, id: newBlockId([...now, ...out], b.kind), source: "you" });
  return out;
}

// ───────────────────────────────────────────────────────────── a change, row by row

export interface EditRow {
  id: string;
  kind: BlockKind;
  /** The block's name; a night says which morning it ends on. */
  title: string;
  /** Where it is now, or null for a block that is not in the plan yet. */
  was: string | null;
  /** Where it would be, or null for a block that would be taken out. */
  now: string | null;
  /** What that does to the block's time: "+1 h 30 min" for a longer or a new block, "−45 min" for a shorter one or one taken out, "1 h 15 min earlier" for one that only moves. */
  change: string;
  way: "more" | "less" | "moved";
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** A night by the evening it starts and the morning it ends, as the answers beside the calendar name it: "Sun night, to Mon". `morning` is a plan day, 0 for Monday. */
export function nightTitle(morning: number): string {
  const day = ((Math.round(morning) % 7) + 7) % 7;
  return `${WEEKDAYS[(day + 6) % 7]} night, to ${WEEKDAYS[day]}`;
}

/** A block's name in a list of changes. Seven nights are all called "Sleep", so a night says which one it is. */
export function editTitle(b: Pick<PlanBlock, "kind" | "label" | "end">): string {
  return b.kind === "sleep" ? nightTitle(Math.floor((b.end - 1) / DAY_MIN)) : blockTitle(b);
}

/** One edit as a row, said from the planner's own minutes. */
export function editRow(e: PlanEdit, before: readonly PlanBlock[], after: readonly PlanBlock[]): EditRow {
  const b = after.find((x) => x.id === e.blockId) ?? before.find((x) => x.id === e.blockId);
  const kind = b?.kind ?? "commitment";
  const title = b ? editTitle(e.to ? { ...b, end: e.to.end } : b) : "A block";
  const length = (s: { start: number; end: number } | null) => (s ? s.end - s.start : 0);
  let change: string;
  let way: EditRow["way"];
  if (e.change === "added") {
    change = planChange(length(e.to));
    way = "more";
  } else if (e.change === "removed") {
    change = planChange(-length(e.from));
    way = "less";
  } else if (e.change === "moved" && e.from && e.to) {
    const by = e.to.start - e.from.start;
    change = by === 0 ? "same time" : `${planDuration(by)} ${by < 0 ? "earlier" : "later"}`;
    way = "moved";
  } else {
    const by = length(e.to) - length(e.from);
    change = planChange(by);
    way = by < 0 ? "less" : "more";
  }
  return { id: e.blockId, kind, title, was: e.from ? spanWords(e.from) : null, now: e.to ? spanWords(e.to) : null, change, way };
}

export function editRows(edits: readonly PlanEdit[], before: readonly PlanBlock[], after: readonly PlanBlock[]): EditRow[] {
  return edits.map((e) => editRow(e, before, after));
}

// ───────────────────────────────────────────────────────────── the smallest change

/** Every change that costs the least, the planner's first choice first. */
export function waysOf(s: PlanSearch): PlanSolution[] {
  return s.best ? [s.best, ...s.ties] : [];
}

/** What "smallest" means, and how sure the planner is that nothing is smaller. */
export function smallestWords(s: PlanSearch): string {
  const unit = s.goal.type === "sleepOpportunity" ? "night" : "day";
  const measure = `Smallest means the fewest minutes moved, with each ${unit} changed counted as ${planDuration(s.penaltyPerDayMin)} more.`;
  if (s.method === "exact") return `No smaller change reaches it. ${measure}`;
  if (s.gap === null || s.gap <= 0) return `The best change found, and none can be smaller. ${measure}`;
  return `The best change found. It is at most ${planDuration(s.gap)} from the smallest possible. ${measure}`;
}

/** "20 other changes cost exactly the same.", or null when the change stands alone. */
export function tieWords(s: PlanSearch): string | null {
  const others = Math.max(s.tieCount, waysOf(s).length) - 1;
  if (others <= 0) return null;
  const listed = waysOf(s).length - 1;
  const head = `${others} other ${others === 1 ? "change costs" : "changes cost"} exactly the same.`;
  return listed < others ? `${head} The ${listed} most evenly spread are listed.` : head;
}

/** How far each night or day could change, with what stops it: the planner's own words for the limit. A night's date is the morning it ends on. */
export function roomRows(s: PlanSearch): { date: IsoDate; name: string; minutes: string; limit: string }[] {
  const nights = s.goal.type === "sleepOpportunity";
  return s.room.map((r) => ({ date: r.date, name: nights ? nightTitle(WEEKDAYS.indexOf(formatWeekday(r.date))) : formatWeekday(r.date, "long"), minutes: r.minutes > 0 ? planDuration(r.minutes) : "none", limit: r.limit }));
}

// ───────────────────────────────────────────────────────────── fitting something in

/** A kind that can be fitted in: not a night or leisure, which are where the time comes from. */
export type FitKind = Exclude<BlockKind, "sleep" | "free">;

/** The kinds offered. A class and a shift are left out: they come with fixed times, so there is nothing to place. */
export const FIT_KINDS: readonly FitKind[] = ["study", "workout", "meal", "commute", "commitment"];

export const FIT_MAX = 240;

export function fitAsk(kind: FitKind, minutes: number, day: number): PlanSubstitution["add"] {
  return { kind, minutes: Math.min(amountOf(minutes), FIT_MAX), day: Math.min(Math.max(Math.round(day), 0), 6) };
}

export function fitKey(add: PlanSubstitution["add"]): string {
  return `${add.kind}:${add.minutes}:${add.day}`;
}

const SOURCES: Record<PlanSubstitutionOption["source"], { title: string; from: string }> = {
  leisure: { title: "From leisure", from: "A leisure block that day gives up the time." },
  gap: { title: "From open time", from: "It goes where nothing is planned that day." },
  sleep: { title: "From that night", from: "The night ending that morning is cut short." },
};

export interface FitOption {
  source: PlanSubstitutionOption["source"];
  title: string;
  from: string;
  feasible: boolean;
  /** Why not, in the planner's words. */
  reason: string | null;
  /** Where the new block would go. */
  placed: string | null;
  /**
   * The planner's own arithmetic for this choice, sentence by sentence: leisure, free time and
   * sleep opportunity. Its first sentence says where the block goes, which `placed` already
   * says in the screen's words, so it is left out. `changed` marks a sum that is not the same as before.
   */
  sums: { text: string; changed: boolean }[];
}

export function fitOption(o: PlanSubstitutionOption): FitOption {
  const feasible = o.feasible && o.blocks !== null && o.placed !== null;
  return {
    source: o.source,
    ...SOURCES[o.source],
    feasible,
    reason: o.reason,
    placed: o.placed ? spanWords(o.placed) : null,
    sums: feasible ? o.lines.slice(1).map((text) => ({ text, changed: text.includes(" = ") })) : [],
  };
}

// ───────────────────────────────────────────────────────────── trade-offs

export const MEASURES: readonly { kind: PriorityKind; label: string; axis: string }[] = [
  { kind: "sleep_opportunity", label: "Sleep opportunity", axis: "Sleep opportunity" },
  { kind: "evening_flexibility", label: "Open evenings", axis: "Open evening time" },
  { kind: "workout_hours", label: "Workouts", axis: "Workout time" },
  { kind: "study_hours", label: "Study", axis: "Study" },
];

export function measureOf(kind: PriorityKind) {
  return MEASURES.find((m) => m.kind === kind)!;
}

/** What counts, as the planner takes it: each counted priority at the same weight. None counted means all four. */
export function prioritiesOf(counted: readonly PriorityKind[]): PlanPriority[] {
  return MEASURES.filter((m) => counted.includes(m.kind)).map((m) => ({ kind: m.kind, weight: 1 }));
}

export interface TradePoint {
  id: string;
  /** "A", "B", …; the plan as it is has no letter. */
  letter: string | null;
  current: boolean;
  point: PlanFrontierPoint;
}

/** The weeks the chart shows, the plan as it is first, each other week with a letter. */
export function tradePoints(f: PlanFrontier): TradePoint[] {
  const byId = new Map(f.points.map((p) => [p.id, p]));
  let n = 0;
  return f.shown.flatMap((id) => {
    const point = byId.get(id);
    if (!point) return [];
    const current = id === "current";
    return [{ id, letter: current ? null : String.fromCharCode(65 + n++), current, point }];
  });
}

/** The two things the chart sets against each other: of those counted, the two that differ most across the weeks shown. */
export function tradeAxes(points: readonly TradePoint[], counted: readonly PriorityKind[]): [PriorityKind, PriorityKind] {
  const kinds = (counted.length >= 2 ? MEASURES.filter((m) => counted.includes(m.kind)) : MEASURES).map((m) => m.kind);
  const spread = (k: PriorityKind) => {
    const v = points.map((p) => p.point.change[k]);
    return v.length ? Math.max(...v) - Math.min(...v) : 0;
  };
  const ranked = [...kinds].sort((a, b) => spread(b) - spread(a) || kinds.indexOf(a) - kinds.indexOf(b));
  const x = ranked[0] ?? "sleep_opportunity";
  const y = ranked[1] ?? (x === "evening_flexibility" ? "sleep_opportunity" : "evening_flexibility");
  // Sleep opportunity reads best up the side.
  return y === "sleep_opportunity" || x !== "sleep_opportunity" ? [x, y] : [y, x];
}

export interface AxisScale {
  min: number;
  max: number;
  /** Whole steps inside the range, in minutes; 0 is always one of them. */
  ticks: number[];
}

/** A range in minutes that holds every week's change and zero, with marks on round hours. */
export function axisScale(values: readonly number[]): AxisScale {
  const lo = Math.min(0, ...values);
  const hi = Math.max(0, ...values);
  const span = Math.max(hi - lo, 60);
  const step = [30, 60, 120, 180, 240, 360, 480, 720].find((s) => span / s <= 5) ?? 1440;
  const min = Math.floor(lo / step) * step;
  const max = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let t = min; t <= max; t += step) ticks.push(t);
  return { min: min === max ? min - step : min, max: min === max ? max + step : max, ticks };
}

/** A mark on an axis: "+2 h", "−1 h 30", "0". */
export function tickWords(min: number): string {
  if (min === 0) return "0";
  const m = Math.abs(min);
  const h = Math.floor(m / 60);
  const r = m % 60;
  return `${min > 0 ? "+" : "−"}${h > 0 ? `${h} h` : ""}${h > 0 && r > 0 ? " " : ""}${r > 0 ? (h > 0 ? String(r).padStart(2, "0") : `${r} min`) : ""}`;
}

/** What a week changes, thing by thing, for the row beside the chart. */
export function tradeChanges(p: PlanFrontierPoint): { kind: PriorityKind; label: string; value: string; way: "more" | "less" }[] {
  return MEASURES.filter((m) => Math.round(p.change[m.kind]) !== 0).map((m) => ({ kind: m.kind, label: m.label, value: planChange(p.change[m.kind]), way: p.change[m.kind] > 0 ? ("more" as const) : ("less" as const) }));
}

/** A week in one line, for a pointer over its dot: "Week A: Sleep opportunity +4 h 30 min, Open evenings +3 h 00 min". */
export function tradeLine(t: TradePoint): string {
  if (t.current) return "The plan as it is";
  const changes = tradeChanges(t.point);
  return `Week ${t.letter}: ${changes.length ? changes.map((c) => `${c.label} ${c.value}`).join(", ") : "the same on all four"}`;
}

/** "7 days changed, 8 h 00 min moved". */
export function tradeCost(p: PlanFrontierPoint): string {
  return `${p.daysChanged} ${p.daysChanged === 1 ? "day" : "days"} changed, ${planDuration(p.movedMin)} moved`;
}
