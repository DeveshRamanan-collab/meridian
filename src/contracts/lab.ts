/**
 * Lab: the pattern tools (PLAN.md 10.7, 12.7, 17.6, 19 and 24.10; F2 and F5: A74, A10, A41, A50,
 * A42, A46, A48, A49, A9, A47, A94, A95, A78). PROPOSED CONTRACT: types only, for the interface
 * thread to read before the core builds it (NOTES LC1 to LC3).
 *
 * One client, `core.lab`, with one way to run anything: `run({ query })`. A query is a Meridian
 * query (MQ, PLAN.md 17.6): a tagged, versioned JSON object naming a tool and its parameters. Every
 * screen of Lab, a Canvas card, a saved question and a bookmark store the same object, so each
 * can be run again on any snapshot and gives the same answer on the same snapshot. Saved questions
 * and bookmarks take it as one more definition kind, `{ kind: "mq"; version: 1; query }`
 * (`QueryDefinition` in ./insights).
 *
 * The question workbench (A74) is the way in from plain English: `parse` turns a question into a
 * query and its terms (what each phrase was taken to mean, editable), `describe` says any query in
 * English and in a readable pseudo-SQL ("show the query"), and `amend` changes one term and
 * describes the result. Nothing runs until `run` is called, so the definitions are always shown
 * first.
 *
 * Every answer has the same frame (`LabAnswerBase`): the snapshot and window it read, its
 * coverage (days used of days in the window, and in how many weeks), the receipts of the engine
 * results behind it, a plain reason when there is no answer (`withheld`), and its sentences in
 * `lines`, on the 12-hour clock the screens use. Sample sizes are distinct days or nights, never
 * raw samples. Every interval is 95% unless it says otherwise, and resamples whole weeks.
 * Associations are worded as associations, never as causes.
 *
 * The real core runs the engine on the snapshot's day frame (the day table, your log's columns
 * and the workout columns). The demo core runs the same code on the demo vault, so what a screen
 * shows in the demo is what the engine computes.
 *
 * Column names are day-table columns (`core.query.days`; `vocabulary` lists the ones Lab can
 * use). A night's row is the night that ended that morning. A clock column is in minutes after
 * midnight, or for bedtimes after midnight, minutes from the midnight before the evening (00:15 is
 * 1455), the day table's convention: use `amend` with `text` ("8 pm") rather than converting on
 * screen. Text that came from you (a question, labels you type) is untrusted: show it with
 * `textContent`.
 */
import type {
  CohortFilter,
  CompetingExplanationsParams,
  CompetingExplanationsResult,
  Interval,
  LagScanResult,
  MatchedDaysResult,
  OverlapParams,
  OverlapResult,
  RelationshipEdge,
  RelationshipMatched,
  SubgroupsParams,
  SubgroupsResult,
} from "./engine";
import type { MetricTrend } from "./forecast";
import type { CanonicalUnit, IsoDate, Maturity, MetricFamily, ReceiptId, SnapshotId } from "./types";

// ───────────────────────────────────────────────────────────── the query (MQ)

/** The Lab tools, in the order the screens are built. */
export type LabTool =
  | "workbench"
  | "relate"
  | "lag"
  | "subgroups"
  | "robustness"
  | "patterns"
  | "lookalikes"
  | "cohort"
  | "overlap"
  | "explanations";

/** Days to read: both ends included. Most tools default to the 180 days to the last complete day. */
export interface LabWindow {
  from: IsoDate;
  to: IsoDate;
}

/** Each tool's parameters. Every parameter left out takes its default, and the answer's `query` has the defaults filled in. */
export interface LabParamsMap {
  workbench: WorkbenchQuery;
  relate: RelateParams;
  lag: LagParams;
  subgroups: SubgroupsParams;
  robustness: LabRobustnessParams;
  patterns: PatternParams;
  lookalikes: LookalikeParams;
  cohort: CohortParams;
  overlap: OverlapParams;
  explanations: CompetingExplanationsParams;
}

/**
 * A Meridian query: one tool and its parameters, versioned. Read-only by construction: no query
 * writes anything. At most 20,000 characters written as JSON. Every query the core returns has its
 * keys in a fixed (sorted) order, and `LabAnswerBase.key` is that query written as JSON, so it can
 * be a cache key.
 */
export type MeridianQuery<T extends LabTool = LabTool> = { [K in T]: { version: 1; tool: K; params: LabParamsMap[K] } }[T];

// ───────────────────────────────────────────────────────────── terms and descriptions (A74)

/** One term of a query and what it was taken to mean: the editable definitions shown before anything runs. */
export interface LabTerm {
  /** The words from the question ("late", "gym days", "next morning"), or the term's own name when the query did not come from a question. Untrusted text. */
  phrase: string;
  /** What it stands for, in words: "a strength workout that ended after 7:00 pm". */
  meaning: string;
  /**
   * Where it sits in the query, as a JSON pointer into `params` ("/groups/0/where/1/value"), so an
   * edit lands in the right place through `amend`.
   */
  path: string;
  /** The value there now, as you would type it ("7:00 pm", "6 h", "65 kg"); null when it is not a single value (a whole rule or a column). */
  text: string | null;
  /**
   * Which field edits it: a time of day, a duration, a plain number, a date, a column (pick from
   * `vocabulary`), weekdays, or one of `alternatives`. `unit` is the unit typed values are read in
   * ("kg", "min", "count/min"), null for a clock, a date, a column, weekdays or a choice.
   */
  input: "clock" | "duration" | "number" | "date" | "column" | "weekdays" | "choice";
  unit: CanonicalUnit | null;
  /** The question did not say, so Meridian chose; shown as a guess with `alternatives`. */
  guessed: boolean;
  /** Other readings, each with the value to put at `path` (pass it to `amend` as `value`). */
  alternatives: { meaning: string; value: unknown }[];
}

/** A query said two ways: what "show the query" displays (A74, A100). */
export interface QueryDescription {
  /** The query in plain English, one or two sentences. */
  english: string;
  /**
   * A readable pseudo-SQL over the day table, for example
   * `SELECT mean(hrv.night) FROM days WHERE date BETWEEN '2026-06-08' AND '2026-12-04' AND …`.
   * It is a description, not something that runs.
   */
  pseudo: string;
  terms: LabTerm[];
}

/** What a question was understood as (A74; PLAN.md 24.10's offline grammar). */
export interface WorkbenchParse {
  /** The question as typed, at most 300 characters. Untrusted text. */
  text: string;
  /** The query it was understood as; null when nothing in it could be tied to something Meridian records. */
  query: MeridianQuery | null;
  description: QueryDescription | null;
  /** Words that were not understood and were left out of the query. Untrusted text. */
  ignored: string[];
  /** Why there is no query, or what was assumed, in plain sentences. */
  lines: string[];
  /** Other readings worth offering ("Deep sleep instead of time asleep"), each a complete query. At most 3. */
  alternatives: { label: string; query: MeridianQuery }[];
  /** "grammar" today; a phrasing the grammar cannot read may later go to Claude, which must return a valid query that is shown before it runs (PLAN.md 24.2). */
  via: "grammar";
  /** The grammar's version: the same text parsed by the same version gives the same query. */
  grammar: string;
}

// ───────────────────────────────────────────────────────────── what Lab can read

export interface LabColumn {
  id: string;
  label: string;
  unit: CanonicalUnit;
  family: MetricFamily;
  /** "night": its row is the night that ended that morning; "day": the day itself. */
  timing: "night" | "day";
  /** Days with a value in the snapshot, and the first and last of them; 0 and null when none. */
  days: number;
  first: IsoDate | null;
  last: IsoDate | null;
  /** "tag": something you log on a day (0 or more), compared as logged or not; "rating": a score you give; "measure": anything else. */
  kind: "tag" | "rating" | "measure";
  /** The words the grammar reads as this column ("resting heart rate", "resting pulse", "rhr"). */
  words: string[];
}

/** A named set of days the grammar knows ("gym days", "weekends", "short nights", "late"), with the rule it stands for. */
export interface LabPhrase {
  words: string[];
  meaning: string;
  where: CohortFilter[];
  weekdays?: number[];
}

export interface LabVocabulary {
  snapshot: SnapshotId;
  /** Columns with at least one value, by family, then label. */
  columns: LabColumn[];
  phrases: LabPhrase[];
}

// ───────────────────────────────────────────────────────────── the frame of every answer

/** How much of the window an answer rests on. */
export interface LabCoverage {
  /** Days in the window. */
  ofDays: number;
  /** Distinct days (or nights) the answer rests on. */
  days: number;
  /** Distinct Monday-to-Sunday weeks with at least one of those days. */
  weeks: number;
  /** days ÷ ofDays, 0 to 1. */
  share: number;
}

export interface LabAnswerBase<T extends LabTool> {
  tool: T;
  snapshot: SnapshotId;
  /** The display zone the days were read in. */
  zone: string;
  /** The last complete day of the snapshot (the day before its export). */
  through: IsoDate;
  window: LabWindow;
  coverage: LabCoverage;
  /** Null when there is an answer. Otherwise why there is none, in one plain sentence ("Only 4 late gym days have a recorded night after them; a comparison needs at least 5, in 3 different weeks."), and `result` is null. */
  withheld: string | null;
  /** The answer in plain sentences, first the finding, then what limits it. */
  lines: string[];
  /** The engine results behind it, citable as [r:…], for the evidence drawer. */
  receipts: ReceiptId[];
  /** The query that gives exactly this answer, with every default filled in and its keys sorted: pin it to Canvas, save it as a question, bookmark it. */
  query: MeridianQuery<T>;
  /** `query` written as JSON: equal keys are equal queries, so it serves as a cache key (with the snapshot). */
  key: string;
  description: QueryDescription;
  maturity: Maturity;
  /** Version stamp of the tool and the engine methods it ran. */
  version: string;
}

export interface LabResultMap {
  workbench: WorkbenchResult;
  relate: RelateResult;
  lag: LagResult;
  subgroups: SubgroupsResult;
  robustness: LabRobustnessResult;
  patterns: PatternResult;
  lookalikes: LookalikeResult;
  cohort: CohortResult;
  overlap: OverlapResult;
  explanations: CompetingExplanationsResult;
}

/** One tool's answer: the frame, and its result (null when withheld). */
export type LabAnswer<T extends LabTool = LabTool> = { [K in T]: LabAnswerBase<K> & { result: LabResultMap[K] | null } }[T];

/** A column as an answer names it. */
export interface LabColumnRef {
  column: string;
  label: string;
  unit: CanonicalUnit;
}

// ───────────────────────────────────────────────────────────── workbench (A74)

/** A set of days. All of `where` hold, on one of `weekdays` (Monday = 0), inside `range`. */
export interface WorkbenchGroup {
  /** "Late gym days", "Other days", "Since 1 Sep". At most 80 characters. */
  label: string;
  where: CohortFilter[];
  weekdays?: number[];
  range?: LabWindow;
  /** Only for the second group: every day of the window that is not in the first group (and passes this group's own rules). */
  otherwise?: boolean;
}

/**
 * A question about days: how a measure looks on some days, on two sets of days side by side, or
 * over time. "sleep on gym days versus other days", "average HRV on Mondays", "how did my resting
 * heart rate change since September", "late gym days vs next morning".
 */
export interface WorkbenchQuery {
  /** "summary": one group; "compare": the first group against the second; "trend": the measure over the window, groups shaded. */
  shape: "summary" | "compare" | "trend";
  measure: {
    column: string;
    /**
     * Read this many days after each day of a group, 0 to 7: 0 the same day, 1 the next. A night's
     * row is the morning it ends, so the night after a day is 1, and "next morning" reads a
     * nightly measure at 1.
     */
    offset: number;
    /** How a group's days are summed up: their mean (default), their median, or the share of them above `cut`. */
    stat: "mean" | "median" | "share_above";
    /** For "share_above", in the column's unit. */
    cut?: number;
  };
  /** One group for a summary, two to compare; a trend takes none, one or two. */
  groups: WorkbenchGroup[];
  window: LabWindow;
  /** Compare each day of the first group with similar days of the second (matched days, A41) rather than with all of them. Default false. */
  matched?: boolean;
}

export interface WorkbenchGroupResult {
  label: string;
  /** Days of the group whose measure was recorded, and days of the group without it (left out). */
  days: number;
  missing: number;
  weeks: number;
  /** Each day of the group with its measure: the group's day, the day the measure was read, the value. For the dots. */
  points: { date: IsoDate; read: IsoDate; value: number }[];
  /** The group's mean, median or share, with a 95% interval; null under 3 days. */
  value: Interval | null;
  /** Under 5 days or under 3 weeks: shown, but not much to go on. */
  thin: boolean;
}

export interface WorkbenchResult {
  shape: WorkbenchQuery["shape"];
  measure: LabColumnRef & { offset: number; stat: WorkbenchQuery["measure"]["stat"] };
  groups: WorkbenchGroupResult[];
  /** The first group's value minus the second's, with a 95% interval and p; null with one group or a thin one. */
  difference: (Interval & { p: number }) | null;
  /** With `matched`: every pair and the days that found no match (A41). */
  matched: LabMatched | null;
  /** With shape "trend": the measure, its trend line and how it carries on, as `forecasts.trends` draws them on the Body screen. */
  trend: MetricTrend | null;
}

// ───────────────────────────────────────────────────────────── does X go with Y (A10, A41, A50, A49)

export interface RelateParams {
  /** The two columns. The order does not matter: both orders are tested at every lag. */
  x: string;
  y: string;
  from?: IsoDate;
  to?: IsoDate;
  /** Lags tried, 0 to 14 days; default 7. */
  maxLag?: number;
  /** The comparison to open: `x` on a day with `y` this many days later. Default: the strongest that clears the false-discovery check, else 0. */
  focus?: { x: string; y: string; lag: number };
}

/** One comparison: `x` on day d with `y` on day d + lag. */
export interface LabComparison {
  x: string;
  y: string;
  lag: number;
  /** Weekday-adjusted Spearman correlation with a 95% interval, its p and its Benjamini–Hochberg q across every comparison of this answer. */
  rho: number;
  low: number;
  high: number;
  p: number;
  q: number;
  n: number;
  /** Independent pairs after day-to-day autocorrelation. */
  nEff: number;
}

/** Where a finding stands on the false-discovery check and on weeks it was not found on (A49; PLAN.md 19.8). */
export interface LabPromotion {
  /** "none": it did not clear the check; "exploratory": it did, on the weeks it was found on; "replicated": complete weeks after those repeat it. */
  status: "none" | "exploratory" | "replicated";
  /** The weeks it was first found on; null when it never cleared the check. */
  found: { from: IsoDate; to: IsoDate; weeks: number } | null;
  /** The latest look at the weeks after it was found; null before the first. */
  holdout: RelationshipEdge["holdout"];
  /** The comparisons the check corrected for, and the false-discovery rate. */
  family: { name: string; tests: number; fdr: number };
  /** The gate's sentence. */
  words: string;
}

/**
 * The matched days behind a comparison (A41) and the days that went the other way (A50): days high
 * in the earlier column against matched days low in it, every pair listed.
 */
export interface LabMatched extends RelationshipMatched {
  /** Exposed days that found no close enough match, each with why ("no other weekday within 3 weeks had a similar night before"). */
  unmatched: { date: IsoDate; reason: string }[];
  /** How the matched days compare on what was matched on, before and after matching. */
  balance: MatchedDaysResult["balance"];
  /** Pairs that went the other way, the best-recorded first (coverage 0 to 1 is the lower of the two days'), at most 10. */
  opposite: { treated: IsoDate; control: IsoDate; yTreated: number; yControl: number; coverage: number; why: string }[];
}

export interface RelateResult {
  x: LabColumnRef;
  y: LabColumnRef;
  /** "goes_with": a clear association in the same direction; "goes_against": in opposite directions; "no_clear_link": nothing clears the check. */
  verdict: "goes_with" | "goes_against" | "no_clear_link";
  /** Every comparison made, by lag, both orders: the lag chart. */
  comparisons: LabComparison[];
  /** Comparisons that clear the false-discovery check and have matched-day support: the relationship map's edges between these two. */
  edges: RelationshipEdge[];
  /** The comparison opened below, and why it was chosen. */
  focus: { x: string; y: string; lag: number; why: string };
  /** The focus comparison's days, for the scatter: `x` on `date`, `y` on the day `lag` days later. Exactly the days its rho rests on. */
  points: { date: IsoDate; x: number; y: number }[];
  /** The focus comparison's matched days; null when too few days are high or low in the earlier column. */
  matched: LabMatched | null;
  promotion: LabPromotion;
}

// ───────────────────────────────────────────────────────────── lag (A42)

export interface LagParams {
  x: string;
  y: string;
  /** 0 to 14 days; default 7. Lags are whole days: hour lags need intraday data and are not offered yet. */
  maxLag?: number;
  from?: IsoDate;
  to?: IsoDate;
}

export interface LagResult extends LagScanResult {
  x: string;
  y: string;
  xRef: LabColumnRef;
  yRef: LabColumnRef;
  /** Lags tried: each q allows for all of them, so a peak among many lags is not over-read. */
  tried: number;
}

// ───────────────────────────────────────────────────────────── robustness (A48, A49)

export interface LabRobustnessParams {
  /** As in matched days: "alcohol", "short_sleep", or a column (a tag: logged or not; a measure: above its median). */
  exposure: string;
  outcome: string;
  from?: IsoDate;
  to?: IsoDate;
}

export interface LabRobustnessResult {
  /** The claim tested, in words ("short nights go with more afternoon fog"), and its direction (+1 higher after the exposure, −1 lower), from the main specification. */
  claim: string;
  direction: 1 | -1;
  exposure: LabColumnRef & { rule: string };
  outcome: LabColumnRef;
  /**
   * Every reasonable specification (window, how the exposure is defined, which nights count,
   * outliers, how days are compared), sorted by estimate for the specification curve. `agrees`
   * when its interval excludes 0 in the claim's direction.
   */
  specifications: { choices: Record<string, string>; estimate: number; low: number; high: number; agrees: boolean; n: number; main: boolean }[];
  agreeShare: number;
  verdict: "robust" | "fragile" | "reversed";
  /** Each single choice that, changed on its own from the main specification, loses or reverses the claim, in words. */
  flips: { choice: string; value: string; words: string }[];
  promotion: LabPromotion;
}

// ───────────────────────────────────────────────────────────── pattern search (A9)

export interface PatternParams {
  /** The column searched, default "sleep.onset". */
  metric: string;
  /**
   * A sketched shape: the stroke's points across the chart, x and y from 0 to 1 (y up), in
   * drawing order. The core smooths it and reads it as one value per day over `days` (3 to 61).
   * One of `sketch` or `query`.
   */
  sketch?: { points: { x: number; y: number }[]; days: number };
  /** A stretch of your own data to search for; default the last complete week. */
  query?: LabWindow;
  /** How far a match may stretch or shift against the shape, in days (0 to 7); default about a day per week of shape. */
  tolerance?: number;
  /** Matches returned, 1 to 20; default 5. */
  k?: number;
  /** Where to search; default the 365 days to the last complete day. */
  from?: IsoDate;
  to?: IsoDate;
}

export interface PatternMatch {
  from: IsoDate;
  to: IsoDate;
  /** Distance after time warping, in standardised units (0 is the same shape). */
  distance: number;
  /** 0 to 1, 1 the same shape. */
  similarity: number;
  values: (number | null)[];
  /** Days with a value, out of the shape's length (at least 0.7). */
  coverage: number;
  /** How it differs from the shape, in words ("rose within a day of the shape, fell two days later"). */
  explanation: string;
}

export interface PatternResult {
  metric: LabColumnRef;
  /** The shape searched for, one value per day: a sketch in the column's typical range (draw it dashed), or the stretch's own values. */
  shape: { values: (number | null)[]; sketched: boolean; from: IsoDate | null; to: IsoDate | null };
  tolerance: number;
  /** The column over the whole search window, one value per day (null where missing), so the matches can be marked on one strip. */
  series: { from: IsoDate; to: IsoDate; values: (number | null)[] };
  /** Stretches compared. */
  searched: number;
  /** Best first; matches never overlap each other or the query stretch. The budget is 300 ms from the sketch to the matches. */
  matches: PatternMatch[];
}

// ───────────────────────────────────────────────────────────── look-alike days (A47)

export interface LookalikeParams {
  /** What to find look-alikes of; default the last complete day. */
  kind?: "day" | "night" | "workout";
  /** A date for a day or a night, a workout's id for a workout. */
  id?: string;
  /** Matches returned, 1 to 20; default 5. */
  k?: number;
  from?: IsoDate;
  to?: IsoDate;
}

export interface LookalikeResult {
  target: { kind: "day" | "night" | "workout"; id: string; date: IsoDate; label: string; values: Record<string, number | null> };
  /** The features compared, in the order shown. */
  features: LabColumnRef[];
  /** Closest first. Each difference is the match's value minus the target's, largest (in spreads) first. */
  matches: {
    id: string;
    date: IsoDate;
    label: string;
    similarity: number;
    values: Record<string, number | null>;
    differences: { column: string; difference: number; words: string }[];
  }[];
}

// ───────────────────────────────────────────────────────────── cohort builder (A94)

export interface CohortParams {
  /** The filters, applied in this order. A day without a value fails a rule (except `missing`), as `cohort_count` reads it. At most 12. */
  steps: CohortFilter[];
  /** Only these weekdays (Monday = 0). */
  weekdays?: number[];
  from?: IsoDate;
  to?: IsoDate;
}

export interface CohortStep {
  /** Null for the first step: every day of the window (on the chosen weekdays). */
  filter: CohortFilter | null;
  /** The rule in words: "Time asleep under 6 h". */
  label: string;
  /** Days left after this step. Equal to `cohort_count` with the filters up to here, and to a direct SQL count. */
  days: number;
  /** Days this step removed, and of those, how many had no value for its column. */
  dropped: number;
  droppedUnknown: number;
  droppedDates: IsoDate[];
}

export interface CohortResult {
  steps: CohortStep[];
  /** The days that pass every step. */
  dates: IsoDate[];
  /** Survivors by weekday, Monday = 0. */
  byWeekday: number[];
}

// ───────────────────────────────────────────────────────────── the client

export interface LabClient {
  /** The columns and phrases Lab understands on this snapshot (default HEAD): for pickers and the workbench's suggestions. */
  vocabulary(q?: { snapshot?: SnapshotId }): Promise<LabVocabulary>;
  /** Reads a question in plain English, at most 300 characters. Runs nothing. */
  parse(q: { text: string; snapshot?: SnapshotId }): Promise<WorkbenchParse>;
  /** Says any query in English and pseudo-SQL, with its terms. `invalid_query` names what is wrong with it. */
  describe(q: { query: MeridianQuery; snapshot?: SnapshotId }): Promise<QueryDescription>;
  /**
   * Changes one term: puts `value` at `path` (a term's path, or any JSON pointer into `params`),
   * or reads `text` as you would type it in that place's unit ("8 pm", "6 h 30", "65 kg").
   * Returns the checked query and its description. Runs nothing. Text it cannot read, or a value
   * out of range, is refused with `invalid_query` and a plain sentence to show under the field
   * ("Type a time of day, such as 8 pm.").
   */
  amend(q: { query: MeridianQuery; path: string; value?: unknown; text?: string; snapshot?: SnapshotId }): Promise<{ query: MeridianQuery; description: QueryDescription }>;
  /**
   * Runs a query on a snapshot (default HEAD; an older one for the time machine and pinned Canvas
   * cards). The same query on the same snapshot gives the same answer. `invalid_query` for a bad
   * query; too little data is not an error but a `withheld` answer.
   *
   * Time on a year of days (365) in the core's worker, as targets: `cohort` and `overlap` about
   * 100 ms, so they can re-run on every edit; `workbench`, `lag`, `lookalikes` and `patterns` under
   * 300 ms; `subgroups` and `explanations` under 1 s; `relate` and `robustness` can pass 1 s (they
   * re-run their tests on earlier weeks or under many specifications), so show a waiting state for
   * those two.
   */
  run<T extends LabTool>(q: { query: MeridianQuery<T>; snapshot?: SnapshotId }): Promise<LabAnswer<T>>;
}
