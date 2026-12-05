/**
 * The What if? planner's contract (PLAN.md 10.5 and 21, F3).
 *
 * A plan is one future week laid out as blocks on a Monday-to-Sunday calendar. Times are wall
 * clock minutes from 00:00 on the week's Monday in the plan's time zone (`PlanMinute`), so a
 * block can cross midnight and the arithmetic still measures real elapsed time across a
 * daylight-saving change. Plans live in the vault under `stores/plans/` and never touch history:
 * the planner reads history only for the usual week, the analogues and the forecasts.
 *
 * Built in this order (NOTES.md L1 onward): the usual week, the exact arithmetic and the scenario
 * store first; then the history and forecast panels; then minimum-change search and the trade-off
 * frontier; then saving for next week and plan versus actual. Methods are added to
 * `PlannerClient` as they are built, so the interface never calls one that does not exist.
 */
import type { CanonicalUnit, IsoDate, IsoWeek, SnapshotId, UtcSeconds, VersionStamps } from "./types";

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

// ───────────────────────────────────────────────────────────── history and forecast (21.4)

/** What the planner asks history about one plan: the blocks, the plan it is compared with, and the snapshot to read. */
export interface PlanQuery {
  week: IsoWeek;
  blocks: PlanBlock[];
  /** The plan it is compared with (usually the usual week); nights that differ from it are "changed". */
  base?: PlanBlock[];
  /** The plan's zone; the vault's display zone when left out. */
  zone?: string;
  snapshot?: SnapshotId;
}

/**
 * A night as the planner compares it with past nights. Planned nights and recorded nights use
 * the same features, so "a night like this one" means the same thing on both sides.
 */
export interface PlanNightFeatures {
  /** In bed, as minutes from midnight at the start of the evening (1500 = 1:00 am). */
  bedtime: number;
  /** Out of bed, as minutes from midnight on the wake day. */
  wake: number;
  /** Real minutes in bed. */
  inBedMin: number;
  /** Workout minutes on the day the night follows. */
  workoutMin: number;
  /** When that day's last workout ended, minutes from that day's midnight; null without one. */
  workoutEnd: number | null;
}

/** An outcome the planner reports: a day-table column or a rating from your log. */
export interface PlanOutcomeInfo {
  /** "sleep.asleep", "log.fog". */
  id: string;
  label: string;
  unit: CanonicalUnit;
}

/** A recorded night like a planned one (an analogue, PLAN.md 19.5), with what followed it. */
export interface PlanAnalogue {
  /** The wake date of the recorded night. */
  date: IsoDate;
  /** Gower distance from 0 (the same night) to 1 (nothing alike). */
  distance: number;
  features: PlanNightFeatures;
  /** What followed: each outcome's recorded value on the wake day, or null. Keys are `PlanHistory.outcomes` ids. */
  outcomes: Record<string, number | null>;
  /** One plain line with the night and what followed, numbers written by the core. */
  text: string;
}

export interface PlanOutlook {
  outcome: string;
  /** The median and range of what followed the analogues that recorded this outcome. */
  median: number;
  low: number;
  high: number;
  n: number;
  text: string;
}

export interface PlanNightHistory {
  /** The wake date. */
  date: IsoDate;
  /** Differs from the base plan's night (every planned night is changed when there is no base). */
  changed: boolean;
  /** Null when no sleep is planned that night. */
  features: PlanNightFeatures | null;
  /** The closest recorded nights, closest first (at most five). Listed even when none is close. */
  analogues: PlanAnalogue[];
  /** 1 − the median distance of the analogues: the "analogue quality" bar. Null without analogues. */
  quality: number | null;
  /** No recorded night is as close as past nights usually are to each other (A58). */
  outsideExperience: boolean;
  /** What followed the analogues. Empty when the night is outside your experience: no estimate is invented. */
  outlook: PlanOutlook[];
  text: string;
}

export interface PlanHistory {
  week: IsoWeek;
  snapshot: SnapshotId;
  /** The plan's zone. */
  zone: string;
  /** The recorded nights the analogues come from (the year before the snapshot). */
  from: IsoDate;
  to: IsoDate;
  historyNights: number;
  outcomes: PlanOutcomeInfo[];
  /**
   * The distance beyond which a night has no precedent: the 95th percentile of each recorded
   * night's distance to its closest other night (at least 0.05).
   */
  threshold: number;
  /** The week's seven nights by wake date, Monday first. */
  nights: PlanNightHistory[];
  changedNights: IsoDate[];
  /** A changed night is outside your experience. */
  outsideExperience: boolean;
  /** Outcomes no estimate can be given for, by label, when a changed night is outside your experience. */
  unsupported: string[];
  lines: string[];
}

export interface PlanForecastGate {
  passed: boolean;
  /**
   * "passed"; "not_recorded" (the outcome was never recorded); "not_enough_data" (too few
   * recorded days to test a model); "no_skill" (the model did not beat the weekday median of the
   * last four comparable weeks by 10% in mean absolute error over at least eight test weeks).
   */
  reason: "passed" | "not_recorded" | "not_enough_data" | "no_skill";
  /** 1 − model error / baseline error over the test days. */
  skill: number | null;
  /** Mean absolute errors in the outcome's unit. */
  mae: number | null;
  baselineMae: number | null;
  testDays: number;
  testWeeks: number;
  /** How often the backtest's 80% intervals held the outcome. */
  coverage80: number | null;
}

export interface PlanForecastDay {
  /** The wake date. */
  date: IsoDate;
  estimate: number | null;
  /** The 80% interval. */
  low: number | null;
  high: number | null;
  /** The same night in the base plan, when it differs and can be forecast. */
  baseEstimate: number | null;
  /** Why there is no estimate ("outside your experience", "no sleep planned"), or null. */
  withheld: string | null;
}

export interface PlanOutcomeForecast {
  outcome: string;
  label: string;
  unit: CanonicalUnit;
  gate: PlanForecastGate;
  /**
   * Whether planned timing mattered in the past: the model with bedtime, time in bed and
   * workouts was more accurate than the same model without them. Null when the gate failed.
   */
  planSensitive: boolean | null;
  /** The week's seven nights; empty when the gate failed. */
  days: PlanForecastDay[];
  /** What to log, and for how long, to make a forecast possible; null when logging more would not help. */
  whatToLog: string | null;
  text: string;
}

export interface PlanForecast {
  week: IsoWeek;
  snapshot: SnapshotId;
  zone: string;
  model: string;
  baselineModel: string;
  /** The interval level of every forecast: 0.8. */
  level: number;
  outcomes: PlanOutcomeForecast[];
  lines: string[];
}

// ───────────────────────────────────────────────────────────── smallest change (21.5, A60)

/**
 * What a plan should achieve, from the plan as it is.
 * - `sleepOpportunity`: at least `addMin` more weekly sleep opportunity, by moving lights-out
 *   earlier ("earlier", the default), the wake time later ("later"), or lights-out first and then
 *   the wake time ("either"); no night moves more than `maxPerNightMin` (default 90).
 * - `weeklyTotal`: at least `addMin` more of a kind (study, workout, ...) by lengthening its
 *   blocks into open time, or adding a block of it where a day has none; at most `maxPerDayMin` a
 *   day (default 120).
 * - `eveningFree`: at least `addMin` more open evening time (18:00 to 23:00) by moving movable
 *   blocks out of evenings to the same day's open daytime (07:00 to 18:00).
 */
export type PlanGoal =
  | { type: "sleepOpportunity"; addMin: number; direction?: "earlier" | "later" | "either"; maxPerNightMin?: number }
  | { type: "weeklyTotal"; kind: Exclude<BlockKind, "sleep" | "free">; addMin: number; maxPerDayMin?: number }
  | { type: "eveningFree"; addMin: number };

export interface PlanEdit {
  blockId: string;
  /** "moved", "lengthened", "shortened", "added" (a new block, whose id the planner made) or "removed" (only the trade-off frontier removes a block). */
  change: "moved" | "lengthened" | "shortened" | "added" | "removed";
  from: { start: PlanMinute; end: PlanMinute } | null;
  /** Null only for "removed". */
  to: { start: PlanMinute; end: PlanMinute } | null;
  /** Real minutes the block's edges moved (a new or removed block counts its length). */
  movedMin: number;
  text: string;
}

export interface PlanSolution {
  edits: PlanEdit[];
  /** The plan with the edits made. */
  blocks: PlanBlock[];
  /** How much of the goal it achieves, in minutes (at least the goal when feasible). */
  gainMin: number;
  movedMin: number;
  daysChanged: number;
  /** `movedMin` plus `PlanSearch.penaltyPerDayMin` for each day changed: what the search minimises. */
  cost: number;
  text: string;
}

/** How far one night or day could change for the goal, and what stops it going further. */
export interface PlanRoom {
  date: IsoDate;
  /** Usable minutes in 15-minute steps, after the per-night or per-day cap. */
  minutes: number;
  /** What bounds it, in words ("Gym (Wed 18:00) and its 30 min after", "the 90-minute cap"). */
  limit: string;
}

export interface PlanSearch {
  week: IsoWeek;
  zone: string;
  goal: PlanGoal;
  /** "exact": a dynamic programme over nights or days, every tie found. "beam": best found by beam search, with the gap to a lower bound. */
  method: "exact" | "beam";
  feasible: boolean;
  penaltyPerDayMin: number;
  best: PlanSolution | null;
  /** The arithmetic of `best`. */
  arithmetic: PlanArithmetic | null;
  /** Other solutions with exactly the same cost, most evenly spread first (at most 50 listed). */
  ties: PlanSolution[];
  /** How many solutions share the best cost, including `best` (exact search only). */
  tieCount: number;
  /** A cost no solution can beat, and `best.cost` minus it (0 for an exact search). */
  lowerBound: number | null;
  gap: number | null;
  /** Each night's or day's room (sleep and weekly-total goals). */
  room: PlanRoom[];
  lines: string[];
}

// ───────────────────────────────────────────────────────────── trade-off frontier (21.5, A56)

/** A week's four scores, in minutes a week (evening flexibility: open time from 18:00 to 23:00, buffers counted as taken). */
export type PlanMeasures = Record<PriorityKind, number>;

export interface PlanFrontierPoint {
  /** "current" for the plan as it is, else "w1", "w2", … */
  id: string;
  blocks: PlanBlock[];
  edits: PlanEdit[];
  measures: PlanMeasures;
  /** `measures` minus the plan's own, in minutes: positive is more. */
  change: PlanMeasures;
  movedMin: number;
  /** Days whose evening, or the night after it, changed. */
  daysChanged: number;
  /** `movedMin` plus 60 minutes for each day changed: the same cost the smallest-change search uses. */
  cost: number;
  /** Your priorities' weights times each change, in hours; for ordering only, never shown as a number. */
  score: number;
  /** "Sleep opportunity +1 h 30 min, evening time −1 h 30 min; 2 days changed, 1 h 30 min moved." */
  text: string;
}

export interface PlanFrontier {
  week: IsoWeek;
  zone: string;
  /** The priorities used: yours, or all four at weight 1 when none were given. */
  priorities: PlanPriority[];
  /** The plan as it is. */
  measures: PlanMeasures;
  /**
   * Weeks no other week beats on every priority at no more cost, the plan as it is first, then by
   * score. At most 200; `found` says how many there were.
   */
  points: PlanFrontierPoint[];
  found: number;
  /** Up to 8 materially different weeks for the scatter (ids in `points`), the plan as it is first. */
  shown: string[];
  /** False when the search kept a well-spread subset to stay fast; then `points` may miss some weeks. */
  exhaustive: boolean;
  /** How many whole weeks the choices make (each day's options multiplied). */
  combinations: number;
  lines: string[];
}

// ───────────────────────────────────────────────────────────── time-budget substitution (21.3, A55)

export interface PlanSubstitutionOption {
  /** Where the time comes from: planned leisure ("free" blocks), open time between blocks, or that day's night. */
  source: "leisure" | "gap" | "sleep";
  feasible: boolean;
  /** Why not, when it is not. */
  reason: string | null;
  /** The new block, and the plan with it (and the block it took time from, changed). */
  placed: PlanBlock | null;
  blocks: PlanBlock[] | null;
  /** Exact changes, in minutes: leisure = "free" blocks inside the week. */
  freeChangeMin: number | null;
  leisureChangeMin: number | null;
  sleepChangeMin: number | null;
  /** The arithmetic for this choice in exact sentences ("Leisure = 6 h 00 min − 30 min = 5 h 30 min."). */
  lines: string[];
}

export interface PlanSubstitution {
  week: IsoWeek;
  zone: string;
  add: { kind: Exclude<BlockKind, "sleep" | "free">; minutes: number; day: number; label?: string; activity?: string };
  options: PlanSubstitutionOption[];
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
  /** Times this scenario was saved for its week, oldest first: each is a frozen `SavedPlan`. */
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

// ───────────────────────────────────────────────────────────── side by side (A52)

/** One plan to compare: the usual week, a saved scenario or an edit not yet saved. */
export interface PlanCompareInput {
  /** Your words, 1 to 80 characters; shown with `textContent`. */
  title: string;
  blocks: PlanBlock[];
  /** The scenario the blocks came from, when they came from one. */
  scenarioId?: string;
}

/** A pinned block that a plan had somewhere else, or not at all, put back for the comparison. */
export interface PlanPinChange {
  /** The pinned block's id. */
  id: string;
  /** "moved": the same length at another time. "changed": another length or other buffers. "missing": not in the plan. */
  was: "moved" | "changed" | "missing";
  /** The plan's own version of the block, when it had one. */
  from: PlanBlock | null;
  text: string;
}

export interface PlanCompareColumn {
  /** Your words; shown with `textContent`. */
  title: string;
  scenarioId: string | null;
  /** The plan as compared: its own blocks, with every pinned block exactly as `pinned` has it. */
  blocks: PlanBlock[];
  /** Pinned blocks this plan had moved, changed or left out, and that were put back. */
  restored: PlanPinChange[];
  /** The exact arithmetic under the shared rules; every column after the first is measured against the first. */
  arithmetic: PlanArithmetic;
  /** Minutes of each kind minus the first column's (sleep by wake date); null for the first column. */
  totalsChange: Record<BlockKind, number> | null;
  /** This column against the first in plain, exact sentences; empty for the first column. */
  lines: string[];
}

export interface PlanComparison {
  week: IsoWeek;
  zone: string;
  /** The blocks placed identically in every column, in time order. */
  pinned: PlanBlock[];
  /** The rules every column was checked against. */
  constraints: PlanConstraint[];
  columns: PlanCompareColumn[];
  /** One scale for every column's charts: the longest night in bed and the most free time in a day, over all columns. */
  scale: { inBedMaxMin: number; freeMaxMin: number };
  /** Some column has a conflict or breaks a shared rule: the interface shows these before any benefit. */
  blocked: boolean;
  /** Conflicts and put-back blocks first, then which plan has the most sleep opportunity and free time. */
  lines: string[];
}

// ───────────────────────────────────────────────────────────── saved for the week (21.6, A59)

/** The stamps a saved plan was made under. */
export interface PlanVersions {
  /** The snapshot the history and forecast panels read; null before the first import. */
  snapshot: SnapshotId | null;
  /** That snapshot's own stamps (importer, derive); null before the first import. */
  data: VersionStamps | null;
  /** The planner's code: arithmetic, usual week, analogues ("planner-1"). */
  planner: string;
  /** The forecast model ("forecast-1"); `PlanForecast.model` says what it is in words. */
  forecast: string;
}

/**
 * A scenario frozen when you saved it for its week (PLAN.md 21.6): the blocks, the arithmetic,
 * the history and forecast panels exactly as they were shown, and every version stamp. Written
 * once and never changed or recomputed, so plan versus actual compares the week with what you
 * were told at the time, even after new imports and model updates.
 */
export interface SavedPlan {
  /** "saved-" and 12 hex digits. */
  id: string;
  scenarioId: string;
  savedAt: UtcSeconds;
  /** Your words; shown with `textContent`. */
  title: string;
  week: IsoWeek;
  zone: string;
  blocks: PlanBlock[];
  baseBlocks: PlanBlock[];
  constraints: PlanConstraint[];
  priorities: PlanPriority[];
  arithmetic: PlanArithmetic;
  /** Null when there was no import to read, with `withheld` saying so. */
  history: PlanHistory | null;
  forecast: PlanForecast | null;
  withheld: string | null;
  versions: PlanVersions;
}

export interface SavedPlanSummary {
  id: string;
  scenarioId: string;
  title: string;
  week: IsoWeek;
  savedAt: UtcSeconds;
}

/** A night as planned or as recorded: in bed from `bedtime` (minutes from midnight at the start of the evening, 1500 = 1:00 am) to `wake` (minutes from midnight on the wake day). */
export interface PlanNightTiming {
  bedtime: number;
  wake: number;
  /** Real minutes. */
  inBedMin: number;
}

/** A planned workout block or a recorded workout, in plan minutes. */
export interface PlanSessionTiming {
  /** The block's id (planned) or the workout's event id (recorded). */
  id: string;
  /** Your words or the workout's activity; shown with `textContent`. */
  label: string;
  start: PlanMinute;
  end: PlanMinute;
  /** Real minutes. */
  minutes: number;
}

/**
 * A planned workout and the recorded workout paired with it on the same day (closest start
 * first). "as_planned": started within 30 minutes of the plan. "moved": started further away.
 * "skipped": nothing recorded that day to pair it with. "unplanned": recorded, not planned.
 */
export interface PlanWorkoutMatch {
  status: "as_planned" | "moved" | "skipped" | "unplanned";
  planned: PlanSessionTiming | null;
  actual: PlanSessionTiming | null;
  /** Recorded start minus planned start, real minutes (positive = later). */
  startDiffMin: number | null;
  text: string;
}

/** One saved forecast for one day, against what was recorded. */
export interface PlanForecastCheck {
  outcome: string;
  label: string;
  unit: CanonicalUnit;
  /** As saved: never recomputed. */
  estimate: number;
  low: number;
  high: number;
  /** Null when the day is not recorded yet or the outcome was not recorded that day. */
  actual: number | null;
  /** Recorded minus estimate. */
  error: number | null;
  /** Inside the saved 80% interval. */
  inside: boolean | null;
  text: string;
}

/**
 * Sleep-opportunity accounting (A13, NOTES L13): four quantities kept apart, never merged into
 * one. Planned time in bed comes from the plan; recorded time in bed is the main sleep's span;
 * recorded sleep is the device's estimate of time asleep within it; unaccounted is recorded time
 * in bed not recorded as asleep (awake, or a stretch the watch did not score). Minutes; null where
 * there is nothing to count.
 */
export interface PlanSleepAccount {
  plannedInBedMin: number | null;
  recordedInBedMin: number | null;
  /** An estimate from the device, never exact. */
  asleepMin: number | null;
  unaccountedMin: number | null;
}

/** One day's three tracks: what you intended, what was recorded, and how the saved forecast did. */
export interface PlanActualDay {
  date: IsoDate;
  /** "not_yet": after the last full day of the snapshot read. */
  status: "recorded" | "not_yet";
  intended: { night: PlanNightTiming | null; workouts: PlanSessionTiming[] };
  /** Null when not yet recorded. `night` is null when no main sleep ended that day. */
  actual: { night: PlanNightTiming | null; workouts: PlanSessionTiming[] } | null;
  /** Recorded minus planned, real minutes (positive = later or longer); null without both nights. */
  bedtimeDiffMin: number | null;
  wakeDiffMin: number | null;
  inBedDiffMin: number | null;
  /**
   * Lights-out and waking were both within 30 minutes of the plan. The saved forecast assumed the
   * planned night, so its error on other nights is partly the plan not being kept.
   */
  nightAsPlanned: boolean | null;
  /** The night's sleep opportunity, kept apart (A13). Recorded quantities are null on a day not yet recorded. */
  sleep: PlanSleepAccount;
  workouts: PlanWorkoutMatch[];
  /** The forecast-error track: each outcome the saved forecast gave an estimate for that day. */
  forecast: PlanForecastCheck[];
  text: string;
}

/** How one outcome's saved forecasts did over the week. */
export interface PlanOutcomeCheck {
  outcome: string;
  label: string;
  unit: CanonicalUnit;
  /** Days with both a saved estimate and a recorded value. */
  days: number;
  /** Of those, days inside the saved 80% interval. */
  inside: number;
  meanAbsError: number | null;
  /** Mean of recorded minus estimate: positive when outcomes ran above the forecast. */
  bias: number | null;
  /** Of `days`, those whose night was kept to the plan (`PlanActualDay.nightAsPlanned`), and of those, inside the interval. */
  daysAsPlanned: number;
  insideAsPlanned: number;
  text: string;
}

export interface PlanVersusActual {
  saved: string;
  scenarioId: string;
  title: string;
  week: IsoWeek;
  zone: string;
  savedAt: UtcSeconds;
  /** The snapshot the recorded track was read from. */
  snapshot: SnapshotId;
  /** Its last full day in the plan's zone. */
  recordedThrough: IsoDate;
  /** The forecast or planner code changed since the plan was saved; the saved forecast is shown as saved. */
  modelChanged: boolean;
  /** Monday first. */
  days: PlanActualDay[];
  outcomes: PlanOutcomeCheck[];
  /**
   * The week's sleep opportunity over the recorded days (A13): each quantity summed over the
   * nights that have it, with `nights` counting the recorded nights that have all four, and one
   * sentence. Null when no day is recorded yet.
   */
  sleep: (PlanSleepAccount & { nights: number; text: string }) | null;
  lines: string[];
}

// ───────────────────────────────────────────────────────────── calendar input (21.7, X3)

export type CalendarCategory = "class" | "shift" | "exam" | "social" | "appointment" | "other";

/**
 * Sorts events into categories: the first rule whose words start a word of the event's field
 * wins (case and accents ignored); an event no rule matches is "other".
 */
export interface CalendarRule {
  field: "title" | "location" | "calendar";
  /** 1 to 60 characters, your words; shown with `textContent`. */
  contains: string;
  category: CalendarCategory;
}

/** An event as Apple Calendar gives it (read by the platform through `osascript`), or any source with instants. */
export interface CalendarEventInput {
  title: string;
  location?: string;
  calendar?: string;
  start: UtcSeconds;
  end: UtcSeconds;
  allDay?: boolean;
  /** An RRULE value ("FREQ=WEEKLY;BYDAY=MO,WE"); daily and weekly repeats are expanded. */
  recurrence?: string;
  /** Occurrences left out, by their start. */
  excluded?: UtcSeconds[];
}

/** A calendar file's text (read by the page from a file you chose), or events from Apple Calendar. */
export type CalendarSource = { kind: "ics"; text: string; name?: string } | { kind: "events"; events: CalendarEventInput[]; name?: string };

export interface PlanCalendarEvent {
  /** The block made from it; null for an all-day event, which only marks its days. */
  blockId: string | null;
  category: CalendarCategory;
  /** The index of the rule that chose the category, or null when none matched ("other"). */
  rule: number | null;
  start: PlanMinute;
  end: PlanMinute;
  allDay: boolean;
  /** Your calendar's words, only when kept; shown with `textContent`. */
  title: string | null;
  location: string | null;
  text: string;
}

export interface PlanCalendarWeek {
  week: IsoWeek;
  zone: string;
  /** The calendar's own name, or "". Shown with `textContent`. */
  calendar: string;
  /**
   * The week's timed events as blocks (`source: "calendar"`, ids "cal-1", ...): classes and shifts
   * as their own kinds, exams, appointments and other events as commitments; everything locked
   * except social events. Named by category unless titles are kept.
   */
  blocks: PlanBlock[];
  /** Every event in the week, all-day ones included, by start. */
  events: PlanCalendarEvent[];
  /** Days marked by all-day events, with their categories ("exam" marks an exam week). */
  dayCategories: { date: IsoDate; categories: CalendarCategory[] }[];
  /** What was left out or read approximately, by reason (cancelled, marked free, monthly repeats, ...). */
  skipped: { reason: string; count: number }[];
  lines: string[];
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
  /**
   * The history panel (21.4): for each of the week's nights, the closest recorded nights of the
   * last year and what followed them, an analogue-quality score, and whether the night is
   * outside your experience (A53, A58).
   */
  history(q: PlanQuery): Promise<PlanHistory>;
  /**
   * The forecast panel (21.4): for each outcome, a forecast with an 80% interval only when its
   * model passed the gate (19.9); otherwise what to log and for how long. Nights outside your
   * experience get no estimate.
   */
  forecast(q: PlanQuery): Promise<PlanForecast>;
  /**
   * The smallest edit that achieves a goal (21.5, A60): minutes moved plus a penalty for each day
   * changed. Locked blocks and blocks under a "keep" rule never move; no edit makes a conflict
   * or breaks a rule. Sleep and weekly-total goals are solved exactly with every tie; evening
   * goals by beam search with the gap to a lower bound.
   */
  minimumChange(q: { week: IsoWeek; blocks: PlanBlock[]; goal: PlanGoal; constraints?: PlanConstraint[]; zone?: string }): Promise<PlanSearch>;
  /**
   * Where `minutes` of a new activity on plan day `day` (0 = Monday) would come from (A55):
   * planned leisure, open time, or that day's night, each with its exact arithmetic.
   */
  substitute(q: { week: IsoWeek; blocks: PlanBlock[]; add: PlanSubstitution["add"]; constraints?: PlanConstraint[]; zone?: string }): Promise<PlanSubstitution>;
  /**
   * The trade-off frontier (21.5, A56): weeks made by moving lights-out (up to 90 minutes earlier
   * or 60 later), moving evening workouts and study into the same day's daytime, or dropping
   * them, that no other such week beats on every priority at no more cost. Locked and kept blocks
   * never change; no week adds a conflict or breaks a rule. Choosing one opens it as a scenario.
   */
  frontier(q: { week: IsoWeek; blocks: PlanBlock[]; priorities?: PlanPriority[]; constraints?: PlanConstraint[]; zone?: string }): Promise<PlanFrontier>;
  /**
   * Side by side (A52): two or three plans in columns, usually the usual week and up to two
   * alternatives. Every column gets its exact arithmetic under one shared set of rules, the later
   * columns measured against the first, and every pinned block placed exactly as the first plan
   * that has it, so a locked class is identical in all of them. Pinned are the first plan's locked
   * blocks unless `pinned` lists ids, plus every block under a "keep" rule. A plan that had a pinned
   * block elsewhere or not at all says so in `restored`. History and forecast stay per plan: ask
   * `history` and `forecast` with each column's blocks.
   */
  compare(q: { week: IsoWeek; plans: PlanCompareInput[]; constraints?: PlanConstraint[]; pinned?: string[]; zone?: string }): Promise<PlanComparison>;
  /**
   * "Save for next week" (21.6, A59): freezes scenario `id` as it is now, with its arithmetic,
   * the history and forecast panels read from `snapshot` (the one they were shown from; HEAD when
   * left out) and every version stamp. Each call writes a new saved plan; none is ever rewritten.
   */
  saveForWeek(q: { id: string; snapshot?: SnapshotId }): Promise<SavedPlan>;
  /** Saved plans, newest first; only those for `week` or of `scenarioId` when given. Archived scenarios' saved plans stay listed. */
  savedPlans(q?: { week?: IsoWeek; scenarioId?: string }): Promise<SavedPlanSummary[]>;
  /** A saved plan exactly as it was written. */
  savedPlan(id: string): Promise<SavedPlan>;
  /**
   * Plan versus actual (21.6, A59): each day of a saved plan's week as three tracks, what you
   * intended, what `snapshot` (HEAD when left out) recorded, and the saved forecast's error. The
   * saved forecast is never recomputed.
   */
  versusActual(q: { saved: string; snapshot?: SnapshotId }): Promise<PlanVersusActual>;
  /** The rules that sort calendar events into categories: yours, or the defaults until you change them. */
  calendarRules(): Promise<CalendarRule[]>;
  /** Replaces the rules (at most 100); `invalid_query` names the first problem. */
  setCalendarRules(rules: CalendarRule[]): Promise<CalendarRule[]>;
  /**
   * Next week's calendar as blocks (21.7, X3), to start a scenario from (`base: "calendar"`).
   * Titles and locations are dropped unless `keepTitles`. Nothing from the calendar is stored.
   */
  calendarWeek(q: { week: IsoWeek; source: CalendarSource; keepTitles?: boolean; zone?: string }): Promise<PlanCalendarWeek>;
}
