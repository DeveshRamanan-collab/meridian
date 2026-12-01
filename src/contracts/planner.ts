/**
 * The What if? planner's contract (PLAN.md 10.5 and 21, F3).
 *
 * A plan is one future week laid out as blocks on a Monday-to-Sunday calendar. Times are wall
 * clock minutes from 00:00 on the week's Monday in the plan's time zone (`PlanMinute`), so a
 * block can cross midnight and the arithmetic still measures real elapsed time across a
 * daylight-saving change. Plans live in the vault under `stores/plans/` and never touch history:
 * the planner reads history only for the usual week and, later, for analogues.
 *
 * Built in this order (NOTES.md A7 onward): the usual week, the exact arithmetic and the scenario
 * store first; then the history and forecast panels; then minimum-change search and the trade-off
 * frontier; then saving for next week and plan versus actual. Methods are added to
 * `PlannerClient` as they are built, so the interface never calls one that does not exist.
 */
import type { IsoDate, IsoWeek, SnapshotId, UtcSeconds } from "./types";

/**
 * Minutes from 00:00 on the plan week's Monday, wall clock, in the plan's zone. From −1440 (the
 * Sunday before, so Monday's night can start the evening before) to 11520 (the Monday after, so
 * Sunday's night can end the next morning).
 */
export type PlanMinute = number;

export type BlockKind = "sleep" | "class" | "shift" | "study" | "meal" | "workout" | "commute" | "commitment" | "free";

export interface PlanBlock {
  /** Made by the caller or the planner; letters, digits, "-" and "_" only, at most 40 characters. */
  id: string;
  kind: BlockKind;
  start: PlanMinute;
  end: PlanMinute;
  /** A locked block is never moved by the solver. Classes and shifts start locked. */
  locked: boolean;
  /** Time the block needs around it (travel, changing, a shower), in minutes. */
  bufferBefore?: number;
  bufferAfter?: number;
  source: "you" | "usual" | "calendar";
  /** Your words; shown with `textContent`. */
  label?: string;
  /** A workout's activity ("running"), so history compares like with like. */
  activity?: string;
}

/**
 * Rules a plan must keep. Conflicts between blocks are always reported; `noOverlap` also makes
 * the solver refuse any schedule with one. `window` times are minutes from the block's own day's
 * midnight (an overnight shift may end after 1440).
 */
export type PlanConstraint =
  | { type: "noOverlap" }
  | { type: "minDuration"; kind: BlockKind; minutes: number }
  | { type: "window"; kind: BlockKind; earliest: number; latest: number }
  | { type: "keep"; blockId: string }
  | { type: "weeklyTotal"; kind: BlockKind; min?: number; max?: number };

export type PriorityKind = "sleep_opportunity" | "workout_hours" | "evening_flexibility" | "study_hours";

export interface PlanPriority {
  kind: PriorityKind;
  /** Relative weight, 0 to 1. */
  weight: number;
}

// ───────────────────────────────────────────────────────────── the usual week (21.2)

/** A typical value with its spread: the median and the middle half of the weeks. */
export interface Spread {
  median: number;
  low: number;
  high: number;
  /** Weeks it was drawn from. */
  n: number;
}

export interface UsualNight {
  /** 0 = the night that ends on Monday morning (wake-date rule), 6 = Sunday morning. */
  wakeWeekday: number;
  /** In bed, as minutes from midnight at the start of the evening (1500 = 1:00 am). */
  bedtime: Spread | null;
  /** Out of bed, as minutes from midnight on the wake day. */
  wake: Spread | null;
}

export interface UsualWorkout {
  /** 0 = Monday. */
  weekday: number;
  activity: string;
  label: string;
  /** Minutes from the day's midnight. */
  start: Spread;
  durationMin: Spread;
  /** Of the comparable weeks, how many had this workout. */
  weeks: number;
}

export interface UsualWeek {
  /** The week the usual pattern is laid onto. */
  week: IsoWeek;
  snapshot: SnapshotId;
  zone: string;
  /** The comparable weeks it was drawn from, newest first (up to eight). */
  fromWeeks: IsoWeek[];
  /** Weeks passed over and why ("travel", "exam tag", "fewer than four nights recorded"). */
  excluded: { week: IsoWeek; reason: string }[];
  nights: UsualNight[];
  workouts: UsualWorkout[];
  /** The usual week as blocks at the medians, `source: "usual"`, ready to start a scenario. */
  blocks: PlanBlock[];
}

// ───────────────────────────────────────────────────────────── exact arithmetic (21.3)

export interface PlanNight {
  /** The wake date: a night belongs to the day it ends on. */
  date: IsoDate;
  inBedMin: number;
  /** The same night in the base plan, when one was given. */
  baseInBedMin: number | null;
  changeMin: number | null;
  blockIds: string[];
}

export interface PlanDay {
  date: IsoDate;
  /** The day's length in minutes: 1380 or 1500 across a daylight-saving change. */
  lengthMin: number;
  /** Time not covered by any block other than "free", nor by a buffer. */
  freeMin: number;
  /** Minutes of buffers that fall on this day and are not inside another block. */
  bufferMin: number;
}

export interface PlanConflict {
  a: string;
  b: string;
  from: PlanMinute;
  to: PlanMinute;
  minutes: number;
  /** "overlap": the blocks themselves overlap. "buffer": only a buffer runs into the other block or its buffer. */
  kind: "overlap" | "buffer";
  /** Either block is locked. */
  locked: boolean;
  text: string;
}

export interface PlanViolation {
  constraint: PlanConstraint;
  blockIds: string[];
  text: string;
}

export interface PlanArithmetic {
  week: IsoWeek;
  zone: string;
  /** The week's seven nights by wake date, Monday first. */
  nights: PlanNight[];
  sleepOpportunityMin: number;
  baseSleepOpportunityMin: number | null;
  sleepChangeMin: number | null;
  days: PlanDay[];
  freeMin: number;
  baseFreeMin: number | null;
  /** Minutes of each kind inside the week (sleep by wake date, the same as `sleepOpportunityMin`). */
  totals: Record<BlockKind, number>;
  conflicts: PlanConflict[];
  violations: PlanViolation[];
  /** A conflict or a broken rule: the interface shows these before any benefit. */
  blocked: boolean;
  /** The arithmetic in plain, exact sentences, conflicts first. */
  lines: string[];
}

// ───────────────────────────────────────────────────────────── scenarios

export interface Scenario {
  id: string;
  /** Your words; shown with `textContent`. */
  title: string;
  week: IsoWeek;
  zone: string;
  /** Where it started: the usual week, a calendar, an empty week, or another scenario's id. */
  base: "usual" | "calendar" | "empty" | string;
  blocks: PlanBlock[];
  /** The blocks it started from, for "against the usual week" (kept as they were when it started). */
  baseBlocks: PlanBlock[];
  constraints: PlanConstraint[];
  priorities: PlanPriority[];
  createdAt: UtcSeconds;
  updatedAt: UtcSeconds;
  /** Times this scenario was saved for its week (frozen versions arrive with A59). */
  saved: { id: string; at: UtcSeconds }[];
}

export type ScenarioInput = Omit<Scenario, "id" | "createdAt" | "updatedAt" | "saved" | "zone"> & { id?: string; zone?: string };

export interface ScenarioSummary {
  id: string;
  title: string;
  week: IsoWeek;
  updatedAt: UtcSeconds;
  blocks: number;
}

export interface PlannerClient {
  /**
   * The usual week (21.2) laid onto `week`: by weekday, the median bedtime, wake time and
   * workout slots of the last eight comparable weeks, with their spreads. Weeks with a travel
   * day or an "exam" tag are left out unless `includeMarked`.
   */
  usualWeek(week: IsoWeek, o?: { includeMarked?: boolean; snapshot?: SnapshotId }): Promise<UsualWeek>;
  /**
   * The exact arithmetic (21.3) for a set of blocks, against `base` when given. The same
   * function is exported from `src/planner/arithmetic.ts` so a drag can update every frame; the
   * interface calls this one when the drag ends, so the numbers shown are the core's.
   */
  arithmetic(q: { week: IsoWeek; blocks: PlanBlock[]; base?: PlanBlock[]; constraints?: PlanConstraint[]; zone?: string }): Promise<PlanArithmetic>;
  /** Saved scenarios, most recently changed first. */
  scenarios(): Promise<ScenarioSummary[]>;
  scenario(id: string): Promise<Scenario>;
  /** Creates (no `id`) or replaces a scenario. Blocks are checked; `invalid_query` names the first problem. */
  save(s: ScenarioInput): Promise<Scenario>;
  /** Hides a scenario from the list. Its file stays in the vault (the app deletes nothing of yours). */
  archive(id: string): Promise<void>;
}
