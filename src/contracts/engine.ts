/**
 * Typed results (and accepted parameters) for every `EngineMethod`.
 *
 * `EngineClient.run<T>(method, params)` is generic; callers that know the method can write
 * `run<EngineResultMap["changepoints"]>("changepoints", { metric: "hr.resting" })` and get a
 * typed `result`. Shapes are plain JSON (no typed arrays), so they can be stored as tool results
 * and quoted by Claude as `[r:…]`. Every interval is a 95% interval unless `level` says otherwise.
 * Sample sizes are distinct days or nights, never raw sample counts (PLAN.md 19).
 */
import type { CanonicalUnit, IsoDate, Maturity } from "./types";

/** An estimate with an interval. */
export interface Interval {
  estimate: number;
  low: number;
  high: number;
  level: number; // 0.95
}

/** Optional analysis window shared by most methods; defaults to the last 180 days of the snapshot. */
export interface WindowParams {
  from?: IsoDate;
  to?: IsoDate;
}

// ───────────────────────────────────────────────────────────── matched days (A41)

export interface MatchedDaysParams extends WindowParams {
  /** "alcohol" (tag the evening before), "short_sleep" (night under the threshold), or a day-table column. */
  exposure?: string;
  /** Day-table column of the outcome, e.g. "hrv.night" or "log.fog". */
  outcome?: string;
  /** Covariates matched on (day-table columns or "weekday"). */
  matchOn?: string[];
}

export interface MatchedDaysResult {
  exposure: string;
  exposureRule: string; // "alcohol tag on the evening before"
  outcome: string;
  unit: CanonicalUnit;
  treatedDays: number;
  controlDays: number;
  pairs: { treated: IsoDate; control: IsoDate; distance: number; outcomeTreated: number; outcomeControl: number }[];
  balance: { covariate: string; treatedMean: number; controlMean: number; smdBefore: number; smdAfter: number }[];
  /** Mean of (treated − control) over pairs, with a bootstrap interval by week blocks. */
  effect: Interval & { unit: CanonicalUnit };
  maturity: Extract<Maturity, "association">;
}

// ───────────────────────────────────────────────────────────── analogues (A53) and look-alikes (A47)

export interface AnaloguesParams extends WindowParams {
  target?: IsoDate; // default: the last complete day
  features?: string[]; // day-table columns
  k?: number;
}

export interface AnaloguesResult {
  target: IsoDate;
  features: string[];
  analogues: { date: IsoDate; distance: number; features: Record<string, number | null>; next: Record<string, number | null> }[];
  /** What followed the analogues, summarised per outcome column (median of the next day). */
  outlook: { column: string; median: number | null; low: number | null; high: number | null }[];
}

export interface LookalikesParams extends WindowParams {
  kind?: "night" | "day" | "workout";
  id?: string; // a date for night/day, a workout id for workouts
  k?: number;
}

export interface LookalikesResult {
  target: { kind: "night" | "day" | "workout"; id: string };
  features: string[];
  matches: { id: string; date: IsoDate; similarity: number; features: Record<string, number | null> }[];
}

// ───────────────────────────────────────────────────────────── lags and associations (A10, A42)

export interface LagScanParams extends WindowParams {
  x?: string; // driver column, default "sleep.asleep"
  y?: string; // outcome column, default "log.fog"
  maxLag?: number; // days, default 7
}

export interface LagScanResult {
  x: string;
  y: string;
  /**
   * rho is Spearman's correlation of x on day d with y on day d + lag; q is Benjamini–Hochberg.
   * nEff is the number of independent pairs the p-value and the interval allow for, after
   * day-to-day autocorrelation; low and high are a 95% interval for rho.
   */
  lags: { lag: number; rho: number; p: number; q: number; n: number; nEff: number; low: number; high: number }[];
  best: { lag: number; rho: number; q: number } | null;
  maturity: Extract<Maturity, "association">;
}

export interface WithinBetweenParams extends WindowParams {
  x?: string;
  y?: string;
}

export interface WithinBetweenResult {
  x: string;
  y: string;
  /** Slope of y on x using deviations from each week's own mean. */
  within: Interval;
  /** Slope of the weekly means of y on the weekly means of x. */
  between: Interval;
  days: number;
  weeks: number;
  maturity: Extract<Maturity, "association">;
}

export interface ResponseCurveParams extends WindowParams {
  x?: string;
  y?: string;
  bins?: number;
  /** Constrain the smooth curve to rise or to fall (default "none"). */
  monotone?: "up" | "down" | "none";
}

export interface ResponseCurveResult {
  x: string;
  y: string;
  /** Equal-count bands of the driver: each band's median driver value and mean outcome, with a 95% interval for the mean. */
  points: { x: number; y: number; low: number; high: number; n: number }[];
  shape: "monotone_up" | "monotone_down" | "threshold" | "u_shaped" | "flat";
  maturity: Extract<Maturity, "association">;
  /**
   * The smooth curve (local linear regression), only from the lowest to the highest driver value
   * observed, with a prediction band for a single day at `level`. Empty with fewer than 20 days.
   */
  curve: { x: number; y: number; low: number; high: number }[];
  /** The observed driver range: the curve stops at both ends. */
  range: { min: number; max: number };
  /** Where the observations are, for a density rug: each driver value (to 0.1) and its number of days. */
  rug: { x: number; n: number }[];
  /** The prediction band's level (0.8). */
  level: number;
  /** Whether the curve was constrained to rise or fall. */
  monotone: "up" | "down" | "none";
}

// ───────────────────────────────────────────────────────────── change (A43, A32, A45)

export interface ChangepointsParams extends WindowParams {
  metric?: string; // day-table column, default "hr.resting"
  maxChanges?: number;
}

export interface ChangepointsResult {
  metric: string;
  unit: CanonicalUnit;
  /** The detector in plain words, e.g. "Bayesian change points on standardised daily values". */
  method: string;
  /** Each change: its most likely first day, the probability that a change starts near it, and a 95% interval for that first day. */
  changepoints: { date: IsoDate; probability: number; before: number; after: number; delta: number; interval: { from: IsoDate; to: IsoDate; level: number } }[];
  segments: { from: IsoDate; to: IsoDate; median: number; days: number }[];
}

export interface DecomposeChangeParams {
  metric?: string; // default "sleep.asleep"
  /** Two windows to compare; default: the last complete week against the 28 days before it. */
  before?: { from: IsoDate; to: IsoDate };
  after?: { from: IsoDate; to: IsoDate };
}

export interface DecomposeChangeResult {
  metric: string;
  unit: CanonicalUnit;
  before: { from: IsoDate; to: IsoDate; value: number; days: number };
  after: { from: IsoDate; to: IsoDate; value: number; days: number };
  total: number;
  /** Contributions sum to `total` minus `residual`. */
  parts: { factor: string; label: string; contribution: number; share: number }[];
  residual: number;
  maturity: Extract<Maturity, "exact_arithmetic" | "calculated">;
}

// ───────────────────────────────────────────────────────────── scrutiny (A48, A49, A50)

export interface RobustnessParams extends WindowParams {
  claim?: "short_sleep_fog" | "alcohol_hrv";
}

export interface RobustnessResult {
  claim: string;
  specifications: { choices: Record<string, string>; estimate: number; low: number; high: number; agrees: boolean; n: number }[];
  agreeShare: number; // 0..1
  verdict: "robust" | "fragile" | "reversed";
}

export interface CounterexamplesParams extends WindowParams {
  claim?: "short_sleep_fog" | "alcohol_hrv";
  k?: number;
}

export interface CounterexamplesResult {
  claim: string;
  examples: { date: IsoDate; coverage: number; values: Record<string, number | null>; why: string }[];
  /** How many qualifying days went the other way, out of all qualifying days. */
  against: number;
  of: number;
  /**
   * Leave-one-week-out check: the week (its Monday) whose removal moves the claim's difference
   * most, the difference with and without it, and `driven` when leaving it out flips the sign or
   * more than halves the difference. Null with fewer than 3 weeks.
   */
  influence: { week: IsoDate; estimateAll: number; estimateWithout: number; driven: boolean } | null;
}

// ───────────────────────────────────────────────────────────── search and cohorts (A9, A94)

export interface PatternSearchParams extends WindowParams {
  metric?: string; // day-table column, default "sleep.onset"
  /** The query window whose shape is searched for; default: the last complete week. */
  query?: { from: IsoDate; to: IsoDate };
  k?: number;
}

export interface PatternSearchResult {
  metric: string;
  query: { from: IsoDate; to: IsoDate; values: (number | null)[] };
  matches: { from: IsoDate; to: IsoDate; distance: number; values: (number | null)[] }[];
}

export interface CohortFilter {
  column: string;
  op: "<" | "<=" | ">" | ">=" | "==" | "!=" | "present" | "missing";
  value?: number;
}

export interface CohortCountParams extends WindowParams {
  where?: CohortFilter[];
  weekdays?: number[]; // Monday = 0
}

export interface CohortCountResult {
  where: CohortFilter[];
  days: number;
  ofDays: number;
  dates: IsoDate[];
  byWeekday: number[]; // Monday = 0 … Sunday = 6
}

/** A condition of the overlap diagram: days whose filters all pass, judged `lag` days before the day (0 to 7; default 0). */
export interface OverlapSet {
  /** Default: the filters in words, e.g. "Time asleep under 6 h". */
  label?: string;
  where: CohortFilter[];
  lag?: number;
}

export interface OverlapParams extends WindowParams {
  /** 1 to 6 day conditions. Default: a short night, a workout and alcohol the evening before, those the data has. */
  sets?: OverlapSet[];
  /** A day-table column summarised on each intersection's days. Default "log.fog" when logged; null for none. */
  outcome?: string | null;
  weekdays?: number[]; // Monday = 0
}

/**
 * The overlap diagram (A95, UpSet-style). Every day of the window whose conditions can all be
 * judged lands in exactly one intersection: the exact combination of conditions it met (members),
 * or none of them. A day with a condition that cannot be judged (a value it needs is missing)
 * goes to `undetermined`, so the intersections and `undetermined` together hold every day once.
 * A condition's own `days` are the days it met, as `cohort_count` counts them.
 */
export interface OverlapResult {
  sets: { label: string; where: CohortFilter[]; lag: number; days: number; dates: IsoDate[] }[];
  outcome: string | null;
  unit: CanonicalUnit;
  /** Days in the window (on the chosen weekdays): the intersections' days and `undetermined.days` add up to it. */
  ofDays: number;
  /** Non-empty intersections, largest first. `members` index `sets`; [] is "None of these". */
  intersections: {
    members: number[];
    label: string;
    days: number;
    dates: IsoDate[];
    /** The outcome on those days: its mean with a 95% interval (null under 5 days or 3 weeks), and its median. Null without an outcome. */
    outcome: { days: number; mean: number; median: number; interval: { low: number; high: number; level: number } | null } | null;
    /** Under 5 days with an outcome (or under 5 days without one): too few to read much into. */
    thin: boolean;
  }[];
  undetermined: { days: number; dates: IsoDate[] };
}

// ───────────────────────────────────────────────────────────── interactions (A46)

export interface SubgroupsParams extends WindowParams {
  /** As matched_days: "alcohol", "short_sleep", or a day-table column (a log tag: logged or not; a measure: above its median). Default "alcohol". */
  exposure?: string;
  /** Default: "log.fog" for short_sleep, else "hrv.night". */
  outcome?: string;
  /**
   * How to split the days, one split or several: "weekday" (weekday or weekend, by the outcome's
   * date: for a night, the morning it ends), or a day-table column read on the exposure's day (a
   * log tag: logged or not; a measure: above `cut`, or above its median). Default: weekday and
   * workouts, those the data has.
   */
  by?: string | string[];
  /** The cut for a single measure split; default its median. */
  cut?: number;
}

/** One subgroup: the outcome on exposed and unexposed days within it. */
export interface SubgroupGroup {
  label: string; // "Weekdays", "Days with workouts"
  exposedDays: number;
  unexposedDays: number;
  /** Distinct Monday-to-Sunday weeks with a day in the subgroup. */
  weeks: number;
  exposedMean: number | null;
  unexposedMean: number | null;
  /** Exposed mean minus unexposed mean, with a 95% interval, p and Benjamini–Hochberg q across every subgroup in the result. Null under 2 days on either side or 3 weeks. */
  effect: (Interval & { p: number; q: number }) | null;
  /** Fewer than 5 exposed or 5 unexposed days, or fewer than 3 weeks on either side: the estimate is shown but is not reliable. */
  thin: boolean;
}

export interface SubgroupSplit {
  by: string;
  /** The split in words, with the day it is judged on. */
  rule: string;
  /** The cut of a measure split; null for weekday and log-tag splits. */
  cut: number | null;
  /** Exactly two: the first is the reference. */
  groups: SubgroupGroup[];
  /**
   * The interaction: the second group's effect minus the first's, with a 95% interval, p and
   * Benjamini–Hochberg q across the splits tested; `detected` when q < 0.05. Null when either
   * group is thin (see `note`).
   */
  interaction: (Interval & { p: number; q: number; detected: boolean }) | null;
  /** Detected among several splits tried: exploratory until later weeks repeat it (PLAN.md 19.8). */
  exploratory: boolean;
  /** Why a group is thin or the interaction was not tested, in a sentence; null when there is nothing to add. */
  note: string | null;
}

/**
 * The interaction explorer (A46): the difference in the outcome after the exposure, overall and
 * within subgroups of days, each subgroup with its counts and interval, and an explicit
 * interaction per split. Intervals resample whole weeks.
 */
export interface SubgroupsResult {
  exposure: string;
  exposureRule: string;
  outcome: string;
  unit: CanonicalUnit;
  /** Exposed mean minus unexposed mean over every qualifying day, ignoring the splits. */
  overall: Interval & { p: number; exposedDays: number; unexposedDays: number; weeks: number };
  splits: SubgroupSplit[];
  /** Splits whose interaction was tested: the family the q-values correct for. */
  tested: number;
  maturity: Extract<Maturity, "association">;
}

// ───────────────────────────────────────────────────────────── competing explanations (A78)

export interface CompetingExplanationsParams {
  metric?: string; // default "hr.resting"
  /** The change to explain; default: the last complete week against the 28 days before it (as decompose_change). */
  before?: { from: IsoDate; to: IsoDate };
  after?: { from: IsoDate; to: IsoDate };
  /** Candidate drivers: "alcohol", "short_sleep", or day-table columns (a log tag is an exposure; any other column a measure). Default: alcohol, short nights, workouts and steps, those the data has. */
  candidates?: string[];
  /** Where each driver's effect is estimated; default from the earlier of `before.from` and 180 days before `after.to`, to `after.to`. */
  from?: IsoDate;
  to?: IsoDate;
}

/** One candidate explanation of the change. */
export interface CompetingExplanation {
  /** Stable within the result: "driver:<candidate>". */
  id: string;
  /** The candidate as given. */
  driver: string;
  /** A short name: "Alcohol the evening before", "Steps". */
  label: string;
  /** What counts, in words: "an alcohol tag on the evening before". */
  rule: string;
  /** "exposure": a day has it or not, and the share of such days changed; "measure": a number per day, and its average changed. */
  kind: "exposure" | "measure";
  /** Share of days exposed (0 to 1) or the measure's average, in each window, on the days the change is measured on. */
  before: number;
  after: number;
  change: number;
  /** Reference days the effect rests on, and how many of them were exposed (null for a measure). */
  days: number;
  exposedDays: number | null;
  /**
   * The metric on an exposed day against other days of the same week (for a measure: per unit),
   * holding the other candidates and weekday or weekend fixed, in the metric's unit.
   */
  effect: Interval;
  /** effect × change: how much of the change this candidate accounts for, in the metric's unit; p and Benjamini–Hochberg q across the candidates. */
  contribution: Interval & { p: number; q: number };
  /** contribution ÷ total (0 when the total is 0). */
  share: number;
  /** "accounts": a clear part in the direction of the change; "offsets": a clear part against it; "unclear": the interval includes no part. */
  role: "accounts" | "offsets" | "unclear";
  /** The same exposure from matched days (each exposed day against similar unexposed days, matched_days) and the contribution it implies; null for a measure or with no pairs. */
  matched: { effect: Interval; contribution: Interval; pairs: number; exposedDays: number } | null;
  /** This explanation in one plain sentence. */
  summary: string;
}

/**
 * Competing explanations of a change (A78), side by side. `total` (after − before, on the days
 * every kept candidate could be judged) is split exactly into each candidate's contribution, the
 * part from a changed share of weekend days (`weekdayMix`) and what the candidates leave
 * (`unexplained`). `decomposition` is decompose_change on the same windows (all days with the
 * metric): where in the week the change happened, which is bookkeeping, not a cause.
 */
export interface CompetingExplanationsResult {
  metric: string;
  label: string;
  unit: CanonicalUnit;
  before: { from: IsoDate; to: IsoDate; value: number; days: number };
  after: { from: IsoDate; to: IsoDate; value: number; days: number };
  total: number;
  /** Where the effects were estimated: days with the metric and every kept candidate, and their weeks. */
  reference: { from: IsoDate; to: IsoDate; days: number; weeks: number };
  /** Largest contribution first. */
  explanations: CompetingExplanation[];
  weekdayMix: Interval;
  unexplained: Interval;
  decomposition: { total: number; parts: { id: string; factor: string; label: string; contribution: number; share: number }[]; residual: number; maturity: Extract<Maturity, "exact_arithmetic" | "calculated"> } | null;
  /** Candidates left out, and why ("known on only 40 of 180 days"). */
  skipped: { driver: string; why: string }[];
  maturity: Extract<Maturity, "association">;
}

// ───────────────────────────────────────────────────────────── forecasts and normals (A20, A57, A85, 19.2)

export interface BacktestParams extends WindowParams {
  target?: string; // default "sleep.onset"
  horizonDays?: number;
  folds?: number;
}

export interface BacktestResult {
  target: string;
  unit: CanonicalUnit;
  model: string;
  baselineModel: string;
  horizonDays: number;
  folds: number;
  mae: number;
  baselineMae: number;
  skill: number; // 1 − mae / baselineMae
  coverage80: number; // share of actuals inside the 80% band
  points: { date: IsoDate; predicted: number; low: number; high: number; actual: number | null }[];
  maturity: Extract<Maturity, "forecast">;
}

export interface BaselineParams {
  metric?: string; // default "hr.resting"
  to?: IsoDate; // last day of the window, default: the last complete day
  days?: 28 | 60 | 90;
}

export interface BaselineResult {
  metric: string;
  unit: CanonicalUnit;
  window: { from: IsoDate; to: IsoDate };
  days: number; // distinct days with a value
  median: number;
  spread: number; // 1.4826 × MAD
  low: number; // median − spread
  high: number; // median + spread
  threshold: number; // meaningful-change threshold in the metric's unit
  rule: string;
}

export interface TrendParams extends WindowParams {
  metric?: string; // default "weight"
}

export interface TrendResult {
  metric: string;
  unit: CanonicalUnit;
  from: IsoDate;
  to: IsoDate;
  days: number;
  /** Theil–Sen slope per week with a rank-based interval. */
  slopePerWeek: Interval;
  mannKendall: { tau: number; p: number };
  method: string;
}

// ───────────────────────────────────────────────────────────── relationship map (A10, A49)

export interface RelationshipMapParams extends WindowParams {
  /** The selected metric (a day-table column), default "sleep.deep". */
  metric?: string;
  /** Variables to compare it with; default: the main daily measures and every log column, leaving out the metric's own group. */
  variables?: string[];
  /** Lags in days, 0 to 14 (default 7); each variable is compared at every lag in both orders. */
  maxLag?: number;
}

/** The matched days behind an edge: days high in the earlier variable against matched days low in it. */
export interface RelationshipMatched {
  /** In words, e.g. "time in daylight in its top third (61 min or more)". */
  exposure: string;
  /** In words, e.g. "its bottom third (35 min or less)". */
  comparison: string;
  exposedDays: number;
  comparisonDays: number;
  /** Exposed days that found at least one match. */
  matchedDays: number;
  /** Each pair by its later day (y's row); x values are from `lag` days before each. */
  pairs: { treated: IsoDate; control: IsoDate; distance: number; xTreated: number; xControl: number; yTreated: number; yControl: number }[];
  /** Mean of (treated − control) of the later variable, with a week-block bootstrap interval. */
  difference: Interval & { unit: CanonicalUnit };
  /** Pairs that went the other way, out of all pairs. */
  against: number;
  of: number;
  /** The interval excludes zero in the direction of the correlation, with enough matched days. */
  supports: boolean;
  /** The pair that went furthest the other way. */
  counterexample: { treated: IsoDate; control: IsoDate; yTreated: number; yControl: number; why: string } | null;
  /** Leave-one-week-out check on the difference; null with fewer than 3 weeks. */
  influence: { week: IsoDate; estimateAll: number; estimateWithout: number; driven: boolean } | null;
}

export interface RelationshipEdge {
  /** Stable key, "<x>><y>@<lag>". */
  key: string;
  /** The other variable (x or y). */
  variable: string;
  /** x on day d goes with y on day d + lag (a night's row is the morning it ends). */
  x: string;
  y: string;
  lag: number;
  /** Weekday-adjusted Spearman correlation with a 95% interval, its p-value and its Benjamini–Hochberg q within the map. */
  rho: number;
  low: number;
  high: number;
  p: number;
  q: number;
  n: number;
  nEff: number;
  matched: RelationshipMatched;
  /** Exploratory until it reproduces on weeks it was not found on; then replicated. */
  status: "exploratory" | "replicated";
  /** The data it was first found on (the end of that calendar week). */
  found: { from: IsoDate; to: IsoDate; weeks: number };
  /** The look at the later weeks that promoted it, or else the latest; null before the first look. */
  holdout: { from: IsoDate; to: IsoDate; weeks: number; days: number; rho: number; pOneSided: number; level: number; look: number } | null;
  /** The promotion gate's sentence. */
  promotion: string;
  /** One plain paragraph for the edge, never worded as a cause. */
  words: string;
}

export interface RelationshipMapResult {
  metric: string;
  unit: CanonicalUnit;
  window: { from: IsoDate; to: IsoDate };
  maxLag: number;
  /** The Benjamini–Hochberg family: every comparison of this map. */
  family: string;
  /** Comparisons made (the family's size). */
  tests: number;
  fdr: number;
  /** Every variable compared, with its strongest comparison and whether it has an edge. */
  nodes: { variable: string; label: string; group: string; days: number; strongest: { x: string; y: string; lag: number; rho: number; q: number } | null; edge: "none" | "exploratory" | "replicated" }[];
  skipped: { variable: string; reason: string }[];
  /** Associations that clear the false-discovery threshold and have matched-day support, replicated first. */
  edges: RelationshipEdge[];
  /** Associations that cleared the threshold but lacked matched-day support (not drawn). */
  unsupported: { key: string; x: string; y: string; lag: number; rho: number; q: number; difference: (Interval & { unit: CanonicalUnit }) | null; reason: string }[];
  replication: { fdr: number; level: number; minHoldoutWeeks: number; rule: string };
  maturity: Extract<Maturity, "association">;
}

// ───────────────────────────────────────────────────────────── days compared, and does X go with Y (A74, A10, A41, A50, A49)

/** A column as a result names it. */
export interface ColumnRef {
  column: string;
  label: string;
  unit: CanonicalUnit;
}

/** A set of days. All of `where` hold, on one of `weekdays` (Monday = 0), inside `range`. */
export interface DayGroup {
  /** "Late gym days", "Other days", "Since 1 Sep". At most 80 characters. */
  label: string;
  where: CohortFilter[];
  weekdays?: number[];
  range?: { from: IsoDate; to: IsoDate };
  /** Only for the second group: every day of the window that is not in the first group (and passes this group's own rules). */
  otherwise?: boolean;
}

export interface DayMeasure {
  column: string;
  /**
   * Read this many days after each day of a group, 0 to 7: 0 the same day, 1 the next. A night's
   * row is the morning it ends, so the night after a day is 1, and "next morning" reads a nightly
   * measure at 1.
   */
  offset: number;
  /** How a group's days are summed up: their mean (default), their median, or the share of them above `cut`. */
  stat: "mean" | "median" | "share_above";
  /** For "share_above", in the column's unit. */
  cut?: number;
}

export interface CompareDaysParams extends WindowParams {
  measure: DayMeasure;
  /** One or two groups (a third is refused). */
  groups: DayGroup[];
  /** Match each day of the first group with similar days of the second (A41). Default false. */
  matched?: boolean;
}

export interface CompareDaysGroup {
  label: string;
  /** Days of the group whose measure was recorded, and days of the group without it (left out). */
  days: number;
  missing: number;
  weeks: number;
  /** Each day of the group with its measure: the group's day, the day the measure was read, the value. For the dots. */
  points: { date: IsoDate; read: IsoDate; value: number }[];
  /** The group's mean, median or share (0 to 1), with a 95% interval resampling whole weeks; null under 3 days, or a bare estimate (low = high = estimate) under 3 weeks. */
  value: Interval | null;
  /** Under 5 days or under 3 weeks: shown, but not much to go on. */
  thin: boolean;
}

/** The measure on one or two sets of days (A74's workbench, run by the engine method `compare_days`). */
export interface CompareDaysResult {
  measure: ColumnRef & { offset: number; stat: DayMeasure["stat"]; cut: number | null };
  groups: CompareDaysGroup[];
  /** The first group's value minus the second's, with a 95% interval and p resampling whole weeks; null with one group or a thin one. */
  difference: (Interval & { p: number }) | null;
  /** With `matched`: every pair and the days that found no match (A41). `x` is 1 on the first group's days and 0 on the second's. */
  matched: MatchedDetail | null;
  maturity: Extract<Maturity, "exact_arithmetic" | "association">;
}

export interface RelateParams extends WindowParams {
  /** The two columns. The order does not matter: both orders are tested at every lag. */
  x: string;
  y: string;
  /** Lags tried, 0 to 14 days; default 7. */
  maxLag?: number;
  /** The comparison to open: `x` on a day with `y` this many days later. Default: the strongest that clears the false-discovery check, else the strongest. */
  focus?: { x: string; y: string; lag: number };
}

/** One comparison: `x` on day d with `y` on day d + lag. */
export interface RelateComparison {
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
export interface PromotionState {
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
export interface MatchedDetail extends RelationshipMatched {
  /** Exposed days that found no close enough match, each with why ("no comparison day on a Tuesday within the window"). */
  unmatched: { date: IsoDate; reason: string }[];
  /** How the matched days compare on what was matched on, before and after matching. */
  balance: MatchedDaysResult["balance"];
  /** Pairs that went the other way, the best-recorded first (coverage 0 to 1 is the lower of the two days'), at most 10. */
  opposite: { treated: IsoDate; control: IsoDate; yTreated: number; yControl: number; coverage: number; why: string }[];
}

/** Does X go with Y (A10, A41, A50, A49 in one result; the engine method `relate`). */
export interface RelateResult {
  x: ColumnRef;
  y: ColumnRef;
  window: { from: IsoDate; to: IsoDate };
  maxLag: number;
  /** "goes_with": a supported association in the same direction; "goes_against": in opposite directions; "no_clear_link": nothing clears the check with matched-day support. */
  verdict: "goes_with" | "goes_against" | "no_clear_link";
  /** Every comparison made, by lag, both orders: the lag chart. */
  comparisons: RelateComparison[];
  /** Comparisons that clear the false-discovery check and have matched-day support, as the relationship map draws them. */
  edges: RelationshipEdge[];
  /** The comparison opened below, and why it was chosen. */
  focus: { x: string; y: string; lag: number; why: string };
  /** The focus comparison's days, for the scatter: `x` on `date`, `y` on the day `lag` days later. Exactly the days its rho rests on. */
  points: { date: IsoDate; x: number; y: number }[];
  /** The focus comparison's matched days; null when the earlier column does not vary enough to split. */
  matched: MatchedDetail | null;
  promotion: PromotionState;
  maturity: Extract<Maturity, "association">;
}

// ───────────────────────────────────────────────────────────── the map

export interface EngineResultMap {
  matched_days: MatchedDaysResult;
  analogues: AnaloguesResult;
  lag_scan: LagScanResult;
  changepoints: ChangepointsResult;
  decompose_change: DecomposeChangeResult;
  within_between: WithinBetweenResult;
  robustness: RobustnessResult;
  counterexamples: CounterexamplesResult;
  response_curve: ResponseCurveResult;
  pattern_search: PatternSearchResult;
  cohort_count: CohortCountResult;
  backtest: BacktestResult;
  baseline: BaselineResult;
  trend: TrendResult;
  lookalikes: LookalikesResult;
  relationship_map: RelationshipMapResult;
  subgroups: SubgroupsResult;
  overlap: OverlapResult;
  competing_explanations: CompetingExplanationsResult;
  compare_days: CompareDaysResult;
  relate: RelateResult;
}

export interface EngineParamsMap {
  matched_days: MatchedDaysParams;
  analogues: AnaloguesParams;
  lag_scan: LagScanParams;
  changepoints: ChangepointsParams;
  decompose_change: DecomposeChangeParams;
  within_between: WithinBetweenParams;
  robustness: RobustnessParams;
  counterexamples: CounterexamplesParams;
  response_curve: ResponseCurveParams;
  pattern_search: PatternSearchParams;
  cohort_count: CohortCountParams;
  backtest: BacktestParams;
  baseline: BaselineParams;
  trend: TrendParams;
  lookalikes: LookalikesParams;
  relationship_map: RelationshipMapParams;
  subgroups: SubgroupsParams;
  overlap: OverlapParams;
  competing_explanations: CompetingExplanationsParams;
  compare_days: CompareDaysParams;
  relate: RelateParams;
}

