/**
 * The Experiments screen's rules, kept apart from the screen so they can be tested without a
 * page (PLAN.md 10.6 and 22): the designer's steps and what the person has filled in, how a
 * problem the core reports finds its step, the words for a trial's status, a day and a verdict,
 * how numbers from the core are written, and the geometry of the screen's drawings (which week a
 * day sits in, where a value falls on an axis).
 *
 * Nothing here works out a statistic. Every difference, interval, width, share and count comes
 * from `core.experiments`; this file only writes them down and places them. The question, the
 * two conditions, when the outcome is measured and a stop reason are the person's own words, so
 * everything returned from here is plain text for a text node.
 */
import type { CanonicalUnit, DayColumnInfo, IsoDate, MetricFamily } from "@/contracts";
import type {
  Adherence,
  AdherenceSummary,
  Assignment,
  AuditCheck,
  ConditionKey,
  Experiment,
  ExperimentId,
  ExperimentStatus,
  ExperimentSummary,
  PrecisionPreview,
  ProtocolCheck,
  ProtocolInput,
  Readout,
  ReadoutEstimate,
  Replication,
  SchedulePreview,
  Verdict,
} from "@/contracts/experiments";
import { BREATHS_UNIT, formatBreaths, formatDay, formatDuration, formatNumber, formatPercent, formatValue, isBreathingRate, unitLabel } from "@/ui/format";
import { civilFromDays, isoDate, localDayOf, parseIsoDate, weekdayOf } from "@/util/tz";
import { SCALES } from "../log/log-rules";

const MINUS = "−";
const NDASH = "–";

// ───────────────────────────────────────────────────────────── limits (the core's, restated for the form's fields)

export const QUESTION_MAX = 200;
export const CONDITION_MAX = 80;
export const MEASURED_AT_MAX = 40;
export const REASON_MAX = 200;
export const MIN_DAYS = 14;
export const MAX_DAYS = 84;
export const MAX_EXPLORATORY = 5;
export const CARRYOVER_CHOICES = [0, 1, 2] as const;

/** How long the designer waits after the last keystroke before it asks the core to check the protocol. */
export const CHECK_DELAY_MS = 350;

// ───────────────────────────────────────────────────────────── days

/** Today's date in a zone. */
export function todayOf(now: number, zone: string): IsoDate {
  return isoDate(localDayOf(zone, now));
}

export function addDays(date: IsoDate, days: number): IsoDate {
  return isoDate(parseIsoDate(date) + days);
}

/** Whole days from one date to another: 0 for the same day, negative when `to` is earlier. */
export function daysBetween(from: IsoDate, to: IsoDate): number {
  return parseIsoDate(to) - parseIsoDate(from);
}

/** A date as the form's date field holds it, or null when the text is not a date. */
export function readDate(text: string): IsoDate | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const n = parseIsoDate(text);
  return Number.isFinite(n) && isoDate(n) === text ? text : null;
}

/** "6 weeks", "4 weeks and 2 days", "17 days". */
export function lengthWords(days: number): string {
  const weeks = Math.floor(days / 7);
  const rest = days % 7;
  const w = `${weeks} ${weeks === 1 ? "week" : "weeks"}`;
  const d = `${rest} ${rest === 1 ? "day" : "days"}`;
  if (days < 14 || weeks === 0) return `${days} ${days === 1 ? "day" : "days"}`;
  return rest === 0 ? w : `${w} and ${d}`;
}

/** "Mon 30 Nov – Sun 10 Jan", with the year on the end when the two years differ. */
export function spanWords(start: IsoDate, end: IsoDate): string {
  const years = start.slice(0, 4) !== end.slice(0, 4);
  return `${formatDay(start, { year: years })} ${NDASH} ${formatDay(end, { year: years })}`;
}

// ───────────────────────────────────────────────────────────── the designer's steps

export type StepId = "question" | "conditions" | "outcome" | "difference" | "precision" | "schedule" | "lock";

export interface StepInfo {
  id: StepId;
  /** The short name on the list of steps. */
  label: string;
  /** The question the step asks, as its heading. */
  title: string;
  /** One or two sentences under the heading. */
  hint: string;
}

export const STEPS: StepInfo[] = [
  { id: "question", label: "Question", title: "What do you want to find out?", hint: "One question about a routine you can change from day to day, in your own words." },
  { id: "conditions", label: "Conditions", title: "Which two routines will you compare?", hint: "A is the change you want to try. B is what you compare it with, usually what you do now. Each day of the trial gets one of them." },
  { id: "outcome", label: "Outcome", title: "What will show whether it worked?", hint: "Choose one measure before you start. The verdict rests on this one alone." },
  { id: "difference", label: "Difference", title: "What is the smallest difference that would matter to you?", hint: "Chosen now, before the first day, so the result cannot move the goalposts. The verdict is read against this number." },
  { id: "precision", label: "Precision", title: "How long does the trial need to be?", hint: "Meridian simulated trials of a few lengths from your own past values, to show how sharp each would be." },
  { id: "schedule", label: "Schedule", title: "When does it run, and on which days?", hint: "The days are given to A and B at random, in a way that keeps the two sides balanced." },
  { id: "lock", label: "Lock", title: "Lock the plan and start", hint: "Locking writes the plan down so it cannot be changed after you have seen results." },
];

export function stepIndex(id: StepId): number {
  return STEPS.findIndex((s) => s.id === id);
}

export function stepAt(index: number): StepId {
  return STEPS[Math.min(STEPS.length - 1, Math.max(0, index))]!.id;
}

/** What the person is filling in. Text is as typed; nothing is judged here, the core does that. */
export interface Draft {
  question: string;
  /** The change being tried, and what it is compared with. */
  a: string;
  b: string;
  /** The outcome's column, or empty when none is chosen. */
  column: string;
  measuredAt: string;
  better: "higher" | "lower" | null;
  /** The difference that matters, as typed. */
  difference: string;
  exploratory: string[];
  start: IsoDate;
  days: number;
  blocking: "weekday" | "none";
  carryoverDays: number;
  /** The seed of the schedule on screen; null until the core has drawn one. */
  seed: string | null;
}

/** An empty plan: four weeks from tomorrow, each weekday balanced, one day left out after a switch. */
export function emptyDraft(today: IsoDate): Draft {
  return { question: "", a: "", b: "", column: "", measuredAt: "", better: null, difference: "", exploratory: [], start: addDays(today, 1), days: 28, blocking: "weekday", carryoverDays: 1, seed: null };
}

/** A number as typed, with a comma or a point as the decimal mark; NaN when it is not a number. */
export function readAmount(text: string): number {
  const t = text.trim().replace(",", ".");
  if (!t || !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) return NaN;
  return Number(t);
}

/**
 * The draft as the core is asked about it. Nothing is repaired on the way: an empty field goes
 * as it is, so the core's own sentence says what is missing.
 */
export function protocolOf(d: Draft): ProtocolInput {
  const measuredAt = d.measuredAt.trim();
  return {
    question: d.question,
    conditions: [d.a, d.b],
    outcome: measuredAt ? { column: d.column, measuredAt } : { column: d.column },
    better: d.better as ProtocolInput["better"],
    meaningfulDifference: readAmount(d.difference),
    design: { start: d.start, days: d.days, blocking: d.blocking, carryoverDays: d.carryoverDays },
    ...(d.exploratory.length ? { exploratory: [...d.exploratory] } : {}),
    ...(d.seed ? { seed: d.seed } : {}),
  };
}

/** A finished or stopped trial's plan as a new draft, for running it again: new dates and a new draw. */
export function draftFromExperiment(e: Pick<Experiment, "protocol">, today: IsoDate): Draft {
  const p = e.protocol;
  return {
    question: p.question,
    a: p.conditions[0],
    b: p.conditions[1],
    column: p.outcome.column,
    measuredAt: p.outcome.measuredAt ?? "",
    better: p.better,
    difference: String(p.meaningfulDifference),
    exploratory: [...p.exploratory],
    start: addDays(today, 1),
    days: p.design.days,
    blocking: p.design.blocking,
    carryoverDays: p.design.carryoverDays,
    seed: null,
  };
}

/** One value for everything the core's check depends on, to tell whether an answer still belongs to the draft on screen. */
export function draftKey(d: Draft): string {
  return JSON.stringify(protocolOf(d));
}

/** The same without the seed: what the precision preview depends on. */
export function precisionKey(d: Draft): string {
  return JSON.stringify(protocolOf({ ...d, seed: null }));
}

/**
 * Which step a problem belongs to, from the core's own sentence. A sentence this does not know
 * belongs to no step: it is still shown, on the last step, exactly as the core wrote it.
 */
export function problemStep(sentence: string): StepId | null {
  if (/^The question\b/.test(sentence)) return "question";
  if (/\bconditions\b/.test(sentence)) return "conditions";
  if (/difference that matters/.test(sentence)) return "difference";
  if (/first day|is not a date|A trial runs|Blocking must|Carryover days|A seed is|design is missing/.test(sentence)) return "schedule";
  if (/is not a measure or rating|primary outcome|outcome is measured|higher or lower is better|exploratory/i.test(sentence)) return "outcome";
  return null;
}

/** The core's problems that belong to one step. The last step gets every problem, so nothing is ever left unsaid. */
export function stepProblems(check: ProtocolCheck | null, step: StepId): string[] {
  if (!check) return [];
  if (step === "lock") return check.problems;
  return check.problems.filter((p) => problemStep(p) === step);
}

/** The refusal applies to the question and the conditions, and stops the plan at the last step too. */
export function stepRefusal(check: ProtocolCheck | null, step: StepId): string | null {
  if (!check?.refused) return null;
  return step === "question" || step === "conditions" || step === "lock" ? check.refused : null;
}

/** Whether a step has what it needs for "Continue" to be worth pressing. The core still has the last word. */
export function stepFilled(d: Draft, step: StepId): boolean {
  switch (step) {
    case "question":
      return d.question.trim().length > 0;
    case "conditions":
      return d.a.trim().length > 0 && d.b.trim().length > 0;
    case "outcome":
      return d.column.length > 0 && d.better !== null;
    case "difference":
      return d.difference.trim().length > 0;
    case "precision":
    case "schedule":
    case "lock":
      return true;
  }
}

/** What stands between a step and the next one: the refusal, the step's problems, or nothing. */
export function stepBlockers(check: ProtocolCheck | null, step: StepId): string[] {
  const refusal = stepRefusal(check, step);
  return [...(refusal ? [refusal] : []), ...stepProblems(check, step)];
}

/** The outcome's unit, once the core has recognised its column. */
export function outcomeUnit(check: ProtocolCheck | null): CanonicalUnit | null {
  return check?.outcome?.unit ?? null;
}

/** The person's answer to a step in a few words, for the list of steps. Empty when there is none yet. */
export function stepSummary(d: Draft, step: StepId, outcome: { label: string; unit: WrittenUnit } | null): string {
  switch (step) {
    case "question":
      return d.question.trim();
    case "conditions":
      return d.a.trim() && d.b.trim() ? `${d.a.trim()} / ${d.b.trim()}` : d.a.trim() || d.b.trim();
    case "outcome": {
      if (!d.column) return "";
      const name = outcome?.label ?? d.column;
      return d.better ? `${name}, ${betterWords(d.better, outcome?.unit).toLowerCase()}` : name;
    }
    case "difference": {
      const v = readAmount(d.difference);
      return Number.isFinite(v) && outcome ? amountText(v, outcome.unit) : d.difference.trim();
    }
    case "precision":
      return "";
    case "schedule":
      return `${lengthWords(d.days)} from ${formatDay(d.start)}`;
    case "lock":
      return "";
  }
}

// ───────────────────────────────────────────────────────────── outcomes to choose from

/**
 * An outcome's unit as it is written. A breathing rate is kept as a count a minute, the unit a heart rate has, and it is not
 * "bpm": it is written "breaths/min", as the Timeline and Evidence write it and as the core's own sentences say it.
 */
export type WrittenUnit = CanonicalUnit | typeof BREATHS_UNIT;

/** The unit an outcome is written in, from its column's unit and family. */
export function writtenUnit(unit: CanonicalUnit, family: MetricFamily | undefined): WrittenUnit {
  return isBreathingRate(unit, family) ? BREATHS_UNIT : unit;
}

/** The unit a value is kept in: a breathing rate is a count a minute. */
function kept(unit: WrittenUnit): CanonicalUnit {
  return unit === BREATHS_UNIT ? "count/min" : unit;
}

/** What the day table says of a column, as far as writing its values goes. */
type ColumnUnits = Map<string, { unit: CanonicalUnit; family?: MetricFamily }>;

export interface OutcomeChoice {
  column: string;
  label: string;
  unit: WrittenUnit;
}

export interface OutcomeGroup {
  id: string;
  label: string;
  choices: OutcomeChoice[];
}

const FAMILY_LABEL: Record<MetricFamily, string> = {
  sleep: "Sleep",
  heart: "Heart",
  activity: "Activity",
  workouts: "Workouts",
  breathing: "Breathing",
  body: "Body",
  mobility: "Mobility",
  mind: "Mind",
  environment: "Environment",
  nutrition: "Nutrition",
  reproductive: "Cycle",
  logs: "Things you log",
  other: "Other",
};

const FAMILY_ORDER: MetricFamily[] = ["sleep", "heart", "activity", "workouts", "breathing", "body", "mobility", "mind", "environment", "nutrition", "reproductive", "logs", "other"];

/** A rating's column: the engine's daily column for a log key. */
export function ratingColumn(key: string): string {
  return `log.${key}`;
}

export function isRatingColumn(column: string): boolean {
  return column.startsWith("log.") && SCALES.some((s) => ratingColumn(s.key) === column);
}

/**
 * Everything that can be an outcome: the nine ratings of the Log first (a rating that has never
 * been logged can still be chosen, it will be logged during the trial), then the vault's daily
 * measures by family. Columns that say how well a day was recorded are not outcomes.
 */
export function outcomeGroups(columns: DayColumnInfo[]): OutcomeGroup[] {
  const known = new Map(columns.map((c) => [c.id, c]));
  const ratings: OutcomeChoice[] = SCALES.map((s) => {
    const col = known.get(ratingColumn(s.key));
    return { column: ratingColumn(s.key), label: col?.label ?? `${s.label} (0${NDASH}10)`, unit: col?.unit ?? "score" };
  });
  const taken = new Set(ratings.map((r) => r.column));
  const groups: OutcomeGroup[] = [{ id: "ratings", label: "Ratings you give", choices: ratings }];
  for (const family of FAMILY_ORDER) {
    const choices = columns.filter((c) => c.family === family && !taken.has(c.id) && !c.id.startsWith("cov.") && !c.id.startsWith("mix.")).map((c) => ({ column: c.id, label: c.label, unit: writtenUnit(c.unit, c.family) }));
    if (choices.length) groups.push({ id: family, label: FAMILY_LABEL[family], choices });
  }
  return groups;
}

/** The groups narrowed to the choices whose name holds every word typed. */
export function filterOutcomes(groups: OutcomeGroup[], query: string): OutcomeGroup[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return groups;
  return groups.map((g) => ({ ...g, choices: g.choices.filter((c) => words.every((w) => `${c.label} ${g.label}`.toLowerCase().includes(w))) })).filter((g) => g.choices.length);
}

export function findOutcome(groups: OutcomeGroup[], column: string): OutcomeChoice | null {
  for (const g of groups) for (const c of g.choices) if (c.column === column) return c;
  return null;
}

/** A column's unit for an exploratory outcome, whose row in the readout does not carry one. */
export function unitOfColumn(column: string, columns: ColumnUnits): WrittenUnit {
  const known = columns.get(column);
  return known ? writtenUnit(known.unit, known.family) : column.startsWith("log.") ? "score" : "none";
}

/**
 * The outcome as the designer names it: the core's name for the column once it has checked the plan, and the list's own
 * until then. Either way the unit is the one the column is written in.
 */
export function namedOutcome(checked: { label: string; unit: CanonicalUnit } | null | undefined, column: string, groups: OutcomeGroup[], columns: ColumnUnits): { label: string; unit: WrittenUnit } | null {
  if (checked && column) return { label: checked.label, unit: writtenUnit(checked.unit, columns.get(column)?.family) };
  return findOutcome(groups, column);
}

/** The unit a readout's outcome is written in. The readout carries the column and its kept unit; the day table says the family. */
export function readoutUnit(r: { outcome: { column: string; unit: CanonicalUnit } }, columns: ColumnUnits): WrittenUnit {
  return writtenUnit(r.outcome.unit, columns.get(r.outcome.column)?.family);
}

// ───────────────────────────────────────────────────────────── writing the core's numbers

function decimals(a: number, unit: WrittenUnit): number {
  // A breathing rate keeps its decimal, as everywhere else it is written.
  if (unit === BREATHS_UNIT) return 1;
  switch (unit) {
    case "score":
      return Number.isInteger(a) ? 0 : 1;
    case "kg":
    case "%":
      return 1;
    case "degC":
    case "none":
      return 2;
    case "count":
    case "kcal":
    case "m":
      return a >= 100 || Number.isInteger(a) ? 0 : 1;
    default:
      return a < 10 && !Number.isInteger(a) ? 1 : 0;
  }
}

/** The word after a difference in a unit, for the form's field: "points", "minutes", "beats a minute". */
export function unitWords(unit: WrittenUnit): string {
  switch (unit) {
    case BREATHS_UNIT:
      return "breaths a minute";
    case "score":
      return "points on the 0 to 10 scale";
    case "min":
    case "clock":
      return "minutes";
    case "count/min":
      return "beats a minute";
    default:
      return unitLabel(unit);
  }
}

/** A size rounded the way it will be written, so a value a hair from zero is written as zero and carries no sign. */
function rounded(a: number, unit: WrittenUnit): number {
  if (unit === "min" || unit === "clock") return Math.round(a);
  return Number(a.toFixed(decimals(a, unit)));
}

/** A size without a sign, in the outcome's unit: "1 point", "30 min", "2.5 bpm". */
export function amountText(v: number, unit: WrittenUnit): string {
  if (!Number.isFinite(v)) return "not bounded";
  const a = rounded(Math.abs(v), unit);
  if (unit === BREATHS_UNIT) return formatBreaths(a);
  if (unit === "min" || unit === "clock") return formatDuration(a);
  const n = formatNumber(a, decimals(a, unit));
  if (unit === "score") return `${n} ${n === "1" ? "point" : "points"}`;
  if (unit === "count" || unit === "none") return n;
  return formatValue(a, unit, { digits: decimals(a, unit) });
}

/** How many decimals a difference in a unit is written with. Scores keep one, as the core's own sentences do. */
function differenceDecimals(a: number, unit: WrittenUnit): number {
  return unit === "score" || kept(unit) === "count/min" ? 1 : decimals(a, unit);
}

/** A number with its sign and no unit; a value that rounds to zero carries no sign. */
function signedNumber(v: number, digits: number): string {
  const a = Number(Math.abs(v).toFixed(digits));
  return `${a === 0 ? "" : v < 0 ? MINUS : "+"}${formatNumber(a, digits)}`;
}

/** What follows the number of a difference: " points", " bpm", or nothing for a plain count. */
function unitTail(unit: WrittenUnit): string {
  if (unit === "score") return " points";
  if (unit === BREATHS_UNIT) return `\u00a0${BREATHS_UNIT}`;
  const label = unitLabel(unit);
  return label === "%" ? "%" : label ? `\u00a0${label}` : "";
}

/** Units whose values are written as something other than a number and a suffix: a duration, or metres that turn into kilometres. */
const worded = (unit: WrittenUnit): boolean => unit === "min" || unit === "clock" || unit === "s" || unit === "m";

/**
 * A difference with its sign: "+1.8 points", "−12 min". An end that is not finite reads "not
 * bounded", never as a number: the trial has not ruled out any difference on that side.
 */
export function differenceText(v: number, unit: WrittenUnit): string {
  if (Number.isNaN(v)) return "not available";
  if (!Number.isFinite(v)) return "not bounded";
  const a = Math.abs(v);
  if (worded(unit)) return rounded(a, unit) === 0 ? amountText(0, unit) : `${v < 0 ? MINUS : "+"}${amountText(v, unit)}`;
  const digits = differenceDecimals(a, unit);
  if (Number(a.toFixed(digits)) === 0) return amountText(0, unit);
  return `${signedNumber(v, digits)}${unitTail(unit)}`;
}

/** An interval in words: "−2.6 to −0.9 points", both ends with the same decimals, or which side is not bounded. */
export function intervalText(low: number, high: number, unit: WrittenUnit): string {
  if (Number.isNaN(low) || Number.isNaN(high)) return "not available";
  const lo = Number.isFinite(low);
  const hi = Number.isFinite(high);
  if (!lo && !hi) return "not bounded in either direction";
  if (!lo) return `not bounded below, up to ${differenceText(high, unit)}`;
  if (!hi) return `from ${differenceText(low, unit)}, not bounded above`;
  if (worded(unit)) return `${differenceText(low, unit)} to ${differenceText(high, unit)}`;
  const digits = Math.max(differenceDecimals(Math.abs(low), unit), differenceDecimals(Math.abs(high), unit));
  return `${signedNumber(low, digits)} to ${signedNumber(high, digits)}${unitTail(unit)}`;
}

/** Whether an interval has a side the trial has not bounded. */
export function isOpen(e: Pick<ReadoutEstimate, "low" | "high">): boolean {
  return !Number.isFinite(e.low) || !Number.isFinite(e.high);
}

/** A day's value as it was recorded: "6", "7 h 12 min", "54 bpm". */
export function valueText(v: number | null, unit: WrittenUnit): string {
  if (v === null || !Number.isFinite(v)) return "No value";
  if (unit === BREATHS_UNIT) return formatBreaths(v);
  if (unit === "score" || unit === "none" || unit === "count") return formatNumber(v, decimals(Math.abs(v), unit));
  return formatValue(v, unit);
}

/** A share from the core as a whole percentage: 0.1875 is "19%". */
export function shareText(share: number): string {
  return formatPercent(share, 0);
}

// ───────────────────────────────────────────────────────────── conditions

export const CONDITION_LETTER: Record<ConditionKey, string> = { a: "A", b: "B" };

export function conditionLabel(labels: [string, string], c: ConditionKey): string {
  return labels[c === "a" ? 0 : 1];
}

/** "A · 10-minute walk after lunch": the letter always goes with the words, so colour is never the only sign. */
export function conditionWords(labels: [string, string], c: ConditionKey): string {
  return `${CONDITION_LETTER[c]} · ${conditionLabel(labels, c)}`;
}

// ───────────────────────────────────────────────────────────── the calendar of days

export interface CalendarDay {
  date: IsoDate;
  /** Its place in the trial, from 0. */
  index: number;
  /** The day of the month, and the month's short name on the first day shown of each month. */
  dayOfMonth: number;
  month: string | null;
  condition: ConditionKey;
  /** False on a carryover day: it follows a switch and is left out of the main comparison. */
  analysed: boolean;
  adherence: Adherence | null;
  today: boolean;
  /** The day has started (today or earlier), so it can be marked. */
  started: boolean;
}

export interface CalendarWeek {
  /** Monday first; null where the trial has no day. */
  days: (CalendarDay | null)[];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const WEEKDAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
export const WEEKDAY_LONG = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

/** The trial's days laid out in weeks, Monday first. `today` is null when no day should be marked as today. */
export function calendarWeeks(assignments: (Assignment & { adherence?: Adherence | null })[], today: IsoDate | null): CalendarWeek[] {
  const weeks: CalendarWeek[] = [];
  const todayN = today ? parseIsoDate(today) : NaN;
  let lastMonth = -1;
  assignments.forEach((a, index) => {
    const n = parseIsoDate(a.date);
    const wd = weekdayOf(n);
    if (!weeks.length || wd === 0) weeks.push({ days: [null, null, null, null, null, null, null] });
    const c = civilFromDays(n);
    const month = c.month !== lastMonth ? MONTHS[c.month - 1]! : null;
    lastMonth = c.month;
    weeks[weeks.length - 1]!.days[wd] = { date: a.date, index, dayOfMonth: c.day, month, condition: a.condition, analysed: a.analysed, adherence: a.adherence ?? null, today: n === todayN, started: Number.isFinite(todayN) && n <= todayN };
  });
  return weeks;
}

/** A day in words, for its button's name and its tooltip: "Tue 1 Dec, A · Walk, left out after a switch, marked done". */
export function dayWords(d: CalendarDay, labels: [string, string], opts: { marks?: boolean } = {}): string {
  const parts = [formatDay(d.date), conditionWords(labels, d.condition)];
  if (!d.analysed) parts.push("left out of the comparison because it follows a switch");
  if (opts.marks) {
    if (d.adherence === "done") parts.push("marked done");
    else if (d.adherence === "not_done") parts.push("marked not done");
    else if (d.started && !d.today) parts.push("not marked");
  }
  if (d.today) parts.push("today");
  return parts.join(", ");
}

/** "3 A, 3 B" under a weekday of the schedule: how many days each side got on that weekday. */
export function balanceWords(row: { weekday: number; a: number; b: number }): string {
  return `${WEEKDAY_LONG[row.weekday]}: ${row.a} with A, ${row.b} with B`;
}

/** One sentence on the days that count, from the schedule's own totals. */
export function analysedWords(s: Pick<SchedulePreview, "assignments" | "analysed">, carryoverDays: number): string {
  const total = s.assignments.length;
  const counted = `${s.analysed.a} ${s.analysed.a === 1 ? "day" : "days"} with A and ${s.analysed.b} with B`;
  if (carryoverDays === 0) return `Every day counts in the comparison: ${counted}.`;
  const left = carryoverDays === 1 ? "A day that follows a switch is left out." : `The ${carryoverDays} days that follow a switch are left out.`;
  return `Counted in the comparison: ${counted}, of ${total} days in all. ${left}`;
}

// ───────────────────────────────────────────────────────────── a trial's status

export const STATUS_ORDER: ExperimentStatus[] = ["running", "scheduled", "finished", "stopped"];

const STATUS_WORDS: Record<ExperimentStatus, { label: string; group: string }> = {
  running: { label: "Running", group: "Running now" },
  scheduled: { label: "Not started", group: "Not started yet" },
  finished: { label: "Finished", group: "Finished" },
  stopped: { label: "Stopped", group: "Stopped early" },
};

export function statusLabel(s: ExperimentStatus): string {
  return STATUS_WORDS[s].label;
}

export interface TrialGroup {
  status: ExperimentStatus;
  label: string;
  trials: ExperimentSummary[];
}

/** The list grouped by status, running first; a status with no trials has no group. */
export function groupTrials(list: ExperimentSummary[]): TrialGroup[] {
  return STATUS_ORDER.map((status) => ({ status, label: STATUS_WORDS[status].group, trials: list.filter((t) => t.status === status) })).filter((g) => g.trials.length);
}

/** Where a trial stands, in a few words: "Day 12 of 42", "Starts Tue 1 Dec", "Ended Sun 10 Jan". */
/** Where a trial is, in a few words. `stoppedOn` is the day it was stopped, when that is known (a summary does not carry it). */
export function progressWords(t: Pick<ExperimentSummary, "status" | "start" | "end">, today: IsoDate, stoppedOn?: IsoDate | null): string {
  const length = daysBetween(t.start, t.end) + 1;
  switch (t.status) {
    case "running":
      return `Day ${Math.min(length, Math.max(1, daysBetween(t.start, today) + 1))} of ${length}`;
    case "scheduled": {
      const wait = daysBetween(today, t.start);
      return wait === 1 ? "Starts tomorrow" : `Starts ${formatDay(t.start)}`;
    }
    case "finished":
      return `Ended ${formatDay(t.end)}`;
    case "stopped":
      return stoppedOn ? `Stopped ${formatDay(stoppedOn)}` : "Stopped early";
  }
}

/** The dates a trial runs over. A stopped trial did not reach its last day, so its dates read as the plan they were. */
export function plannedWords(t: Pick<ExperimentSummary, "status" | "start" | "end">): string {
  const span = spanWords(t.start, t.end);
  return t.status === "stopped" ? `Planned for ${span}` : span;
}

/** The summary of a trial as the list shows it, from the full trial. */
export function summaryOf(e: Experiment): ExperimentSummary {
  return { id: e.id, question: e.protocol.question, status: e.status, start: e.protocol.design.start, end: addDays(e.protocol.design.start, e.protocol.design.days - 1) };
}

/** The design in one line: "6 weeks from Mon 30 Nov, each weekday balanced, 1 day left out after a switch". */
export function designWords(design: ProtocolInput["design"]): string {
  const carry = design.carryoverDays === 0 ? "no days left out after a switch" : `${design.carryoverDays} ${design.carryoverDays === 1 ? "day" : "days"} left out after a switch`;
  return `${lengthWords(design.days)} from ${formatDay(design.start, { year: true })}, ${design.blocking === "weekday" ? "each weekday balanced" : "the whole trial balanced"}, ${carry}`;
}

/** "Higher is better" or "Lower is better"; for a time of day, "Later" or "Earlier". */
export function betterWords(better: "higher" | "lower", unit?: WrittenUnit | null): string {
  if (unit === "clock") return better === "higher" ? "Later is better" : "Earlier is better";
  return better === "higher" ? "Higher is better" : "Lower is better";
}

/** The two answers to "which way is better", in the outcome's own terms. */
export function betterChoices(unit?: WrittenUnit | null): { value: "higher" | "lower"; label: string }[] {
  return [
    { value: "higher", label: betterWords("higher", unit) },
    { value: "lower", label: betterWords("lower", unit) },
  ];
}

// ───────────────────────────────────────────────────────────── adherence

export interface AdherenceRow {
  condition: ConditionKey;
  label: string;
  assigned: number;
  done: number;
  notDone: number;
  unknown: number;
  outcomeMissing: number;
}

/** The core's adherence counts, one row per condition, A first. */
export function adherenceRows(s: AdherenceSummary, labels: [string, string]): AdherenceRow[] {
  return (["a", "b"] as const).map((c) => ({ condition: c, label: conditionLabel(labels, c), ...s.perCondition[c] }));
}

/** Whether any day has passed, so the counts say something. */
export function adherenceStarted(s: AdherenceSummary): boolean {
  return s.perCondition.a.assigned + s.perCondition.b.assigned > 0;
}

export function markWords(adherence: Adherence): string {
  return adherence === "done" ? "Done" : "Not done";
}

/** What is announced after a day is marked: "Marked done: Tue 1 Dec, A · Walk after lunch." */
export function markedLine(date: IsoDate, adherence: Adherence, labels: [string, string], condition: ConditionKey): string {
  return `Marked ${adherence === "done" ? "done" : "not done"}: ${formatDay(date)}, ${conditionWords(labels, condition)}.`;
}

// ───────────────────────────────────────────────────────────── the audit check

export interface AuditWords {
  intact: boolean;
  title: string;
  line: string;
}

export function auditWords(a: AuditCheck): AuditWords {
  return { intact: a.intact, title: a.intact ? "The record holds" : "The record was changed", line: a.line };
}

/** The first twelve characters of the plan's fingerprint, enough to compare by eye. */
export function shortHash(hash: string): string {
  return hash.slice(0, 12);
}

// ───────────────────────────────────────────────────────────── locking

/** What can no longer change once the plan is locked, in plain sentences. */
export const LOCKED_AFTER: string[] = [
  "The question and the two routines.",
  "The outcome, which way is better, and the smallest difference that matters.",
  "The first day, the length, and which day gets A or B.",
  "How many days after a switch are left out.",
];

/** What stays open after locking. */
export const OPEN_AFTER: string[] = [
  "Marking each day done or not done. A later mark replaces an earlier one, and both are kept.",
  "Stopping the trial at any time. Stopping is written into the record, never hidden.",
  "Looking at the readout while the trial runs. It is marked interim until the last day.",
];

export interface SummaryRow {
  label: string;
  value: string;
  /** The value is the person's own words. */
  own?: boolean;
}

/** The plan as it will be locked, row by row. */
export function lockSummary(d: Draft, outcome: { label: string; unit: WrittenUnit } | null): SummaryRow[] {
  const diff = readAmount(d.difference);
  const rows: SummaryRow[] = [
    { label: "Question", value: d.question.trim(), own: true },
    { label: "A, the change", value: d.a.trim(), own: true },
    { label: "B, the comparison", value: d.b.trim(), own: true },
    { label: "Outcome", value: [outcome?.label ?? d.column, d.better ? betterWords(d.better, outcome?.unit).toLowerCase() : ""].filter(Boolean).join(", ") },
  ];
  if (d.measuredAt.trim()) rows.push({ label: "Measured", value: d.measuredAt.trim(), own: true });
  rows.push({ label: "Smallest difference that matters", value: Number.isFinite(diff) && outcome ? amountText(diff, outcome.unit) : d.difference.trim() });
  rows.push({ label: "Runs", value: `${spanWords(d.start, addDays(d.start, d.days - 1))}, ${lengthWords(d.days)}` });
  rows.push({ label: "Days are balanced", value: d.blocking === "weekday" ? "Within each weekday" : "Across the whole trial" });
  rows.push({ label: "Left out after a switch", value: d.carryoverDays === 0 ? "No days" : `${d.carryoverDays} ${d.carryoverDays === 1 ? "day" : "days"}` });
  return rows;
}

// ───────────────────────────────────────────────────────────── the precision preview

export interface PrecisionRow {
  days: number;
  label: string;
  /** The core's median interval width, written in the outcome's unit. */
  width: string;
  /** The core's share of simulated trials that could tell the difference, as a percentage. */
  detect: string;
  /** The width worked out on paper, the core's own check. */
  onPaper: string;
  /** This is the length the plan has now. */
  chosen: boolean;
  /** The core gave no bounded width for this length: the bar runs off both sides. */
  open: boolean;
  /** Where the bar starts and ends on the picture, as fractions of its width, centred on no difference. */
  from: number;
  to: number;
}

export interface PrecisionPicture {
  rows: PrecisionRow[];
  /** The band of differences smaller than the one that matters, as fractions of the picture's width. */
  bandFrom: number;
  bandTo: number;
  /** The difference that matters, written once for the band's label. */
  matters: string;
}

/**
 * The preview as a picture: one bar per length, as wide as the core's median interval, centred on
 * "no difference", against a band that is the difference that matters to either side. Only
 * placement is worked out here; each width is the core's.
 */
export function precisionPicture(p: PrecisionPreview, meaningful: number, unit: WrittenUnit, chosenDays: number): PrecisionPicture | null {
  if (!p.lengths.length || !(meaningful > 0)) return null;
  const widest = Math.max(2 * meaningful, ...p.lengths.map((l) => (Number.isFinite(l.medianWidth) ? l.medianWidth : 0)));
  const span = widest * 1.12;
  const at = (v: number) => 0.5 + v / span;
  return {
    rows: p.lengths.map((l) => ({
      days: l.days,
      label: lengthWords(l.days),
      width: amountText(l.medianWidth, unit),
      detect: shareText(l.detect),
      onPaper: amountText(l.analyticWidth, unit),
      chosen: l.days === chosenDays,
      open: !Number.isFinite(l.medianWidth),
      from: Number.isFinite(l.medianWidth) ? at(-l.medianWidth / 2) : 0,
      to: Number.isFinite(l.medianWidth) ? at(l.medianWidth / 2) : 1,
    })),
    bandFrom: at(-meaningful),
    bandTo: at(meaningful),
    matters: amountText(meaningful, unit),
  };
}

/** What the preview was fitted on, in one sentence, from the core's own counts. */
export function fitWords(p: PrecisionPreview, outcomeLabel: string): string | null {
  if (!p.fit) return null;
  return `Worked out from ${p.fit.days} recorded ${p.fit.days === 1 ? "day" : "days"} of ${outcomeLabel.toLowerCase()} in the last 180, with ${shareText(p.fit.missingShare)} of days missing.`;
}

// ───────────────────────────────────────────────────────────── the readout

export interface VerdictWords {
  /** The verdict's name: one of the four. */
  name: string;
  /** The same said plainly, as the readout's headline. */
  headline: string;
  /** The mark that goes with it, so it never rests on colour. */
  glyph: "better" | "worse" | "same" | "unclear";
}

const VERDICT_NAME: Record<Verdict, string> = { better: "Better", worse: "Worse", no_meaningful_difference: "No meaningful difference", inconclusive: "Inconclusive" };

export function verdictName(v: Verdict): string {
  return VERDICT_NAME[v];
}

/** The verdict as a headline. While days remain it is a reading so far, and says so. */
export function verdictWords(v: Verdict, labels: [string, string], interim: boolean): VerdictWords {
  const a = labels[0];
  switch (v) {
    case "better":
      return { name: VERDICT_NAME[v], headline: interim ? `So far, “${a}” looks better.` : `“${a}” was better.`, glyph: "better" };
    case "worse":
      return { name: VERDICT_NAME[v], headline: interim ? `So far, “${a}” looks worse.` : `“${a}” was worse.`, glyph: "worse" };
    case "no_meaningful_difference":
      return { name: VERDICT_NAME[v], headline: interim ? "So far, no difference that matters." : "No difference that matters.", glyph: "same" };
    case "inconclusive":
      return { name: VERDICT_NAME[v], headline: interim ? "It is too early to tell." : "This trial could not tell.", glyph: "unclear" };
  }
}

/** Which way a verdict leans on the axis: the side of "better" is the positive side when higher is better. */
export function betterSide(better: "higher" | "lower"): 1 | -1 {
  return better === "higher" ? 1 : -1;
}

export interface Axis {
  min: number;
  max: number;
  ticks: number[];
}

/** A round step for about `count` ticks across a span: 1, 2 or 5 times a power of ten. */
function roundStep(span: number, count: number): number {
  const raw = span / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(raw));
  const lead = raw / power;
  return (lead <= 1 ? 1 : lead <= 2 ? 2 : lead <= 5 ? 5 : 10) * power;
}

/**
 * An axis that holds every finite value given, with a little room at both ends and ticks on round
 * numbers. Values that are not finite are left out: an interval end that is not bounded runs off
 * the edge of the axis instead of setting it.
 */
export function axisFor(values: number[], opts: { ticks?: number; pad?: number } = {}): Axis {
  const finite = values.filter((v) => Number.isFinite(v));
  let lo = finite.length ? Math.min(...finite) : -1;
  let hi = finite.length ? Math.max(...finite) : 1;
  if (hi - lo < 1e-9) {
    lo -= 1;
    hi += 1;
  }
  const pad = (hi - lo) * (opts.pad ?? 0.1);
  const min = lo - pad;
  const max = hi + pad;
  const step = roundStep(max - min, opts.ticks ?? 6);
  const ticks: number[] = [];
  for (let t = Math.ceil(min / step) * step; t <= max + step * 1e-9; t += step) ticks.push(Math.abs(t) < step * 1e-9 ? 0 : Number(t.toPrecision(12)));
  return { min, max, ticks };
}

/** Where a value sits on an axis, from 0 at its left end to 1 at its right; a value that is not bounded sits at the edge. */
export function place(v: number, axis: Axis): number {
  if (v === Infinity) return 1;
  if (v === -Infinity) return 0;
  return Math.min(1, Math.max(0, (v - axis.min) / (axis.max - axis.min)));
}

/** A tick's label: a signed number in the outcome's unit, short enough to sit under the axis. */
export function tickText(v: number, unit: WrittenUnit, signed = true): string {
  const a = Math.abs(v);
  if (a === 0) return "0";
  const sign = v < 0 ? MINUS : signed && v > 0 ? "+" : "";
  if (unit === "min" || unit === "clock") return `${sign}${a >= 60 ? formatDuration(a, { short: true }) : `${formatNumber(a, Number.isInteger(a) ? 0 : 1)}m`}`;
  const tenths = Math.abs(a * 10 - Math.round(a * 10)) < 1e-9;
  return `${sign}${formatNumber(a, Number.isInteger(a) ? 0 : tenths ? 1 : 2)}`;
}

export interface IntervalMark {
  /** The estimate, and the two ends of its interval, as fractions of the axis. */
  at: number;
  from: number;
  to: number;
  /** An end the trial has not bounded: the bar runs off that edge. */
  openLow: boolean;
  openHigh: boolean;
}

export function intervalMark(e: Pick<ReadoutEstimate, "difference" | "low" | "high">, axis: Axis): IntervalMark {
  return { at: place(e.difference, axis), from: place(e.low, axis), to: place(e.high, axis), openLow: !Number.isFinite(e.low), openHigh: !Number.isFinite(e.high) };
}

/** The axis the readout's estimates share: the difference, every bounded interval end, the two thresholds and zero. */
export function readoutAxis(r: Pick<Readout, "primary" | "carryover" | "meaningfulDifference">): Axis {
  const values = [0, r.meaningfulDifference, -r.meaningfulDifference, r.primary.difference, r.primary.low, r.primary.high];
  for (const c of r.carryover) if (c.estimate) values.push(c.estimate.difference, c.estimate.low, c.estimate.high);
  if (Number.isFinite(r.primary.bootstrap.low) && Number.isFinite(r.primary.bootstrap.high)) values.push(r.primary.bootstrap.low, r.primary.bootstrap.high);
  return axisFor(values, { ticks: 7, pad: 0.12 });
}

export interface ZoneBand {
  from: number;
  to: number;
  kind: "better" | "worse" | "small";
  label: string;
}

/** The three stretches of the axis the locked thresholds make: better beyond one, worse beyond the other, too small to matter between. */
export function zoneBands(axis: Axis, meaningful: number, better: "higher" | "lower"): ZoneBand[] {
  const lo = place(-meaningful, axis);
  const hi = place(meaningful, axis);
  const up = better === "higher";
  return [
    { from: 0, to: lo, kind: up ? "worse" : "better", label: up ? "Worse" : "Better" },
    { from: lo, to: hi, kind: "small", label: "Too small to matter" },
    { from: hi, to: 1, kind: up ? "better" : "worse", label: up ? "Better" : "Worse" },
  ];
}

export interface EstimateWords {
  difference: string;
  interval: string;
  /** "21 with A, 20 with B". */
  days: string;
  /** "6 weeks with both". */
  blocks: string;
}

export function estimateWords(e: ReadoutEstimate, unit: WrittenUnit): EstimateWords {
  return {
    difference: differenceText(e.difference, unit),
    interval: intervalText(e.low, e.high, unit),
    days: `${e.n.a} with A, ${e.n.b} with B`,
    blocks: `${e.blocks} ${e.blocks === 1 ? "week" : "weeks"}`,
  };
}

/** The check interval from resampling whole weeks, or why there is none. */
export function bootstrapWords(e: ReadoutEstimate, unit: WrittenUnit): string {
  if (Number.isNaN(e.bootstrap.low) || Number.isNaN(e.bootstrap.high)) return "Not available with fewer than 2 weeks.";
  return intervalText(e.bootstrap.low, e.bootstrap.high, unit);
}

export interface CarryoverRow {
  days: number;
  label: string;
  /** This is the rule that was locked, so the verdict rests on this row. */
  locked: boolean;
  estimate: ReadoutEstimate | null;
  difference: string;
  interval: string;
  counted: string;
}

/** The same estimate with 0, 1 and 2 days left out after each switch. */
export function carryoverRows(r: Pick<Readout, "carryover" | "outcome">, lockedDays: number, unit: WrittenUnit = r.outcome.unit): CarryoverRow[] {
  return r.carryover.map((c) => ({
    days: c.days,
    label: c.days === 0 ? "No days left out" : `${c.days} ${c.days === 1 ? "day" : "days"} left out`,
    locked: c.days === lockedDays,
    estimate: c.estimate,
    difference: c.estimate ? differenceText(c.estimate.difference, unit) : "Too few days",
    interval: c.estimate ? intervalText(c.estimate.low, c.estimate.high, unit) : "",
    counted: c.estimate ? `${c.estimate.n.a} with A, ${c.estimate.n.b} with B` : "",
  }));
}

export type DotKind = "counted" | "left_out" | "missing" | "to_come";

export interface Dot {
  date: IsoDate;
  index: number;
  condition: ConditionKey;
  kind: DotKind;
  /** The condition was marked not done on the day. */
  notDone: boolean;
  /** Across the plot, 0 to 1, by the day's place in the trial. */
  x: number;
  /** Up the plot, 0 at the bottom of the value axis to 1 at its top; null for a day with no value. */
  y: number | null;
  /** The day in words, for its tooltip and the table. */
  words: string;
  value: string;
}

/** The value axis of the observation plot: 0 to 10 for a rating, round numbers around the values otherwise. */
export function valueAxis(observations: Readout["observations"], unit: WrittenUnit): Axis {
  if (unit === "score") return { min: 0, max: 10, ticks: [0, 2, 4, 6, 8, 10] };
  return axisFor(
    observations.map((o) => o.value ?? NaN),
    { ticks: 5, pad: 0.08 },
  );
}

/**
 * Every day of the trial as a mark: counted, left out after a switch, with no value, or still to
 * come. A day with no value keeps its place, so what is missing can be seen.
 */
export function observationDots(r: Pick<Readout, "observations" | "outcome">, labels: [string, string], axis: Axis, today: IsoDate, unit: WrittenUnit = r.outcome.unit): Dot[] {
  const n = r.observations.length;
  return r.observations.map((o, index) => {
    // Today is still open: a value may yet be recorded, so it is not a missing one.
    const open = o.date >= today;
    const kind: DotKind = o.value === null ? (open ? "to_come" : "missing") : o.analysed ? "counted" : "left_out";
    const value = valueText(o.value, unit);
    const state = kind === "counted" ? "counted" : kind === "left_out" ? "left out after a switch" : kind === "missing" ? "no value recorded" : o.date === today ? "today, no value yet" : "still to come";
    const words = [formatDay(o.date), conditionWords(labels, o.condition), o.value === null ? null : value, state, o.adherence === "not_done" ? "marked not done" : null].filter(Boolean).join(", ");
    return { date: o.date, index, condition: o.condition, kind, notDone: o.adherence === "not_done", x: n > 1 ? index / (n - 1) : 0.5, y: o.value === null ? null : place(o.value, axis), words, value };
  });
}

/** The observations as rows of text, for "View as table". */
export function observationTable(dots: Dot[], labels: [string, string], outcomeLabel: string): { columns: { label: string }[]; rows: string[][]; spans: never[] } {
  const state: Record<DotKind, string> = { counted: "Counted", left_out: "Left out after a switch", missing: "No value recorded", to_come: "Still to come" };
  return {
    columns: [{ label: "Day" }, { label: "Routine" }, { label: outcomeLabel }, { label: "In the comparison" }, { label: "Marked" }],
    rows: dots.map((d) => [formatDay(d.date), conditionWords(labels, d.condition), d.kind === "missing" || d.kind === "to_come" ? "No value" : d.value, state[d.kind], d.notDone ? "Not done" : ""]),
    spans: [],
  };
}

export interface ExploratoryRow {
  column: string;
  label: string;
  unit: WrittenUnit;
  estimate: ReadoutEstimate | null;
  difference: string;
  interval: string;
  axis: Axis | null;
}

/** Exploratory outcomes, each on its own axis and in its own unit; none has a verdict. */
export function exploratoryRows(r: Pick<Readout, "exploratory">, columns: ColumnUnits): ExploratoryRow[] {
  return r.exploratory.map((x) => {
    const unit = unitOfColumn(x.column, columns);
    const e = x.estimate;
    return {
      column: x.column,
      label: x.label,
      unit,
      estimate: e,
      difference: e ? differenceText(e.difference, unit) : "Too few days",
      interval: e ? intervalText(e.low, e.high, unit) : "",
      axis: e ? axisFor([0, e.difference, e.low, e.high], { ticks: 5, pad: 0.15 }) : null,
    };
  });
}

// ───────────────────────────────────────────────────────────── replication

/** Finished trials that share their outcome, oldest first within each group; only groups of two or more. */
export function repeatGroups(trials: Pick<Experiment, "id" | "status" | "protocol">[]): { column: string; ids: ExperimentId[] }[] {
  const by = new Map<string, Pick<Experiment, "id" | "status" | "protocol">[]>();
  for (const t of trials) {
    if (t.status !== "finished") continue;
    const list = by.get(t.protocol.outcome.column);
    if (list) list.push(t);
    else by.set(t.protocol.outcome.column, [t]);
  }
  return [...by.entries()]
    .filter(([, list]) => list.length >= 2)
    .map(([column, list]) => ({ column, ids: list.sort((x, y) => (x.protocol.design.start < y.protocol.design.start ? -1 : x.protocol.design.start > y.protocol.design.start ? 1 : x.id < y.id ? -1 : 1)).map((t) => t.id) }));
}

/** The other finished trials with the same outcome as this one, oldest first. */
export function repeatsOf(id: ExperimentId, trials: Pick<Experiment, "id" | "status" | "protocol">[]): ExperimentId[] {
  const group = repeatGroups(trials).find((g) => g.ids.includes(id));
  return group ? group.ids : [];
}

export interface ReplicationRow {
  /** "Original", "Repeat", "Repeat 2", or "Combined". */
  role: string;
  /** The trial's first day in words; empty for the combined row. */
  when: string;
  id: ExperimentId | null;
  estimate: { difference: number; low: number; high: number };
  difference: string;
  interval: string;
  /** How heavy the row's mark is drawn, from 0 to 1: the core's weight against the heaviest. Drawing only. */
  heft: number;
  combined: boolean;
}

/** The original (the earliest start), each repeat in date order, and the combined estimate last. */
export function replicationRows(rep: Replication, unit: WrittenUnit): ReplicationRow[] {
  const trials = [...rep.trials].sort((x, y) => (x.start < y.start ? -1 : x.start > y.start ? 1 : 0));
  const heaviest = Math.max(0, ...trials.map((t) => (Number.isFinite(t.weight) ? t.weight : 0)));
  const rows: ReplicationRow[] = trials.map((t, i) => ({
    role: i === 0 ? "Original" : trials.length === 2 ? "Repeat" : `Repeat ${i}`,
    when: `From ${formatDay(t.start, { year: true })}`,
    id: t.id,
    estimate: { difference: t.difference, low: t.low, high: t.high },
    difference: differenceText(t.difference, unit),
    interval: intervalText(t.low, t.high, unit),
    heft: heaviest > 0 && Number.isFinite(t.weight) ? t.weight / heaviest : 0,
    combined: false,
  }));
  rows.push({
    role: "Combined",
    when: `${trials.length} trials together`,
    id: null,
    estimate: rep.combined,
    difference: differenceText(rep.combined.difference, unit),
    interval: intervalText(rep.combined.low, rep.combined.high, unit),
    heft: 1,
    combined: true,
  });
  return rows;
}

export function replicationAxis(rep: Replication, meaningful: number | null): Axis {
  const values = [0, rep.combined.difference, rep.combined.low, rep.combined.high];
  for (const t of rep.trials) values.push(t.difference, t.low, t.high);
  if (meaningful !== null) values.push(meaningful, -meaningful);
  return axisFor(values, { ticks: 7, pad: 0.12 });
}

/**
 * The threshold the trials share, when every one locked the same difference and the same
 * direction; null when they differ, and then no threshold is drawn.
 */
export function sharedThreshold(readouts: Pick<Readout, "meaningfulDifference" | "better">[]): { meaningful: number; better: "higher" | "lower" } | null {
  const first = readouts[0];
  if (!first) return null;
  return readouts.every((r) => r.meaningfulDifference === first.meaningfulDifference && r.better === first.better) ? { meaningful: first.meaningfulDifference, better: first.better } : null;
}

// ───────────────────────────────────────────────────────────── where the screen is

export type ExView = { kind: "home" } | { kind: "design" } | { kind: "trial"; id: ExperimentId } | { kind: "readout"; id: ExperimentId } | { kind: "repeats"; ids: ExperimentId[] };

const ID = /^exp-[0-9a-f]{12}$/;

/** The part of the address after "#experiments": "", "/new", "/exp-…", "/exp-…/readout", "/repeats/exp-…+exp-…". */
export function viewFromHash(hash: string): ExView | null {
  const parts = hash.replace(/^#/, "").split("?")[0]!.split("/");
  if (parts[0] !== "experiments") return null;
  const [, first, second] = parts;
  if (!first) return { kind: "home" };
  if (first === "new") return { kind: "design" };
  if (first === "repeats") {
    const ids = (second ?? "").split("+").filter((id) => ID.test(id));
    return ids.length >= 2 ? { kind: "repeats", ids } : { kind: "home" };
  }
  if (ID.test(first)) return second === "readout" ? { kind: "readout", id: first } : { kind: "trial", id: first };
  return { kind: "home" };
}

export function hashOfView(v: ExView): string {
  switch (v.kind) {
    case "home":
      return "#experiments";
    case "design":
      return "#experiments/new";
    case "trial":
      return `#experiments/${v.id}`;
    case "readout":
      return `#experiments/${v.id}/readout`;
    case "repeats":
      return `#experiments/repeats/${v.ids.join("+")}`;
  }
}

// ───────────────────────────────────────────────────────────── plain words for the terms of the trade

/** Short explanations for tooltips. Each says the idea first and names the term last, if at all. */
export const GLOSS = {
  interval:
    "The range of differences this trial cannot rule out. It is found by re-drawing the schedule at random many times and keeping every difference that would still fit your results (a randomisation interval).",
  bootstrap: "A second way to get the range, as a check: whole weeks are drawn again at random. With few weeks it is rough.",
  blocks: "Weeks that had counted days of both routines. Days in one week resemble each other, so weeks, not days, are the separate pieces of evidence.",
  carryover: "Yesterday's routine can spill into today. Days right after a switch can be left out so they do not blur the comparison.",
  blocking: "Each weekday gets A and B equally often, so a weekday that is always busy cannot favour one side.",
  seed: "The starting number of the random draw. The same seed always gives the same schedule, so the draw can be checked later.",
  exploratory: "Other measures you asked to watch. They are shown for interest only and never get a verdict, because the trial was not planned around them.",
  fingerprint: "A fingerprint of the locked plan (its SHA-256 hash). If anything in the plan changed, the fingerprint would no longer match.",
  detect: "Of the simulated trials in which the difference really was as large as the one that matters, the share whose result could tell it apart from no difference.",
  onPaper: "The same width worked out with a formula for days that do not depend on each other, as a check on the simulation.",
  interim: "The trial still has days to go. The reading can change, and looking early does not change the plan.",
  matters: "The smallest difference that matters, chosen and locked before the first day.",
} as const;

/** Questions to start from when the vault has no trial yet. Routines only. */
export const EXAMPLE_QUESTIONS: string[] = ["Does a 10-minute walk after lunch clear my afternoon fog?", "Do I fall asleep sooner with no screens after 10 pm?", "Does a workout before breakfast change my resting heart rate?"];
