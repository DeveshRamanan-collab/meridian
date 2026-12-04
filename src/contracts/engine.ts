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

// ───────────────────────────────────────────────────────────── recording (A86, A70, X12)

export interface RecordingBiasParams extends WindowParams {
  /** The rating or measure whose recording is checked, e.g. "log.fog" (default), "log.mood" or "weight". */
  column?: string;
  /**
   * Day-table columns describing each day's context. Default: time asleep, bedtime, steps,
   * resting heart rate, overnight HRV and exercise minutes, where recorded; weekend or weekday is
   * always added. Columns recorded on fewer than half the eligible days are left out.
   */
  context?: string[];
}

/**
 * A86 (PLAN.md 19.15): whether a rating (or a measure) was recorded mostly on certain kinds of
 * day. The days from the first recorded value in the window to its end are eligible; the value
 * is predicted from the day's context on the recorded days and imputed on the others, so the
 * recorded days' average can be set against an estimate for all eligible days. Only what the
 * context shows can be seen: a rating chosen for reasons no measure reflects cannot.
 */
export interface RecordingBiasResult {
  column: string;
  unit: CanonicalUnit;
  /** Which way is worse for the column ("higher" for fog, "lower" for mood); null when neither is (weight). */
  worse: "higher" | "lower" | null;
  /** The eligible days: from the first recorded value in the window to the window's end. */
  window: { from: IsoDate; to: IsoDate };
  eligibleDays: number;
  /** Eligible days with too little context (under half the context columns) are left out of the comparison. */
  thinDays: number;
  /** Compared days with a value, and without. */
  recordedDays: number;
  unrecordedDays: number;
  /** recordedDays / (recordedDays + unrecordedDays). */
  coverage: number;
  /**
   * Each context column used: its mean on recorded and on unrecorded days, their standardised
   * difference, and its exact share of `shift` (the parts add up to the shift).
   */
  context: { column: string; recorded: number | null; unrecorded: number | null; smd: number; contribution: number }[];
  /** Mean of the recorded values. */
  recordedMean: number;
  /** The estimated mean over all compared days: recorded values, plus values predicted from context on the other days. */
  allDaysMean: number;
  /** recordedMean − allDaysMean, with a 95% week-block bootstrap interval (the model refitted in each replicate). */
  shift: Interval;
  /**
   * A fifth of the recorded values' spread: a shift smaller than this is treated as too small to
   * matter. With the interval inside ±negligible the days recorded look like the others; with no
   * verdict and the interval reaching past it, the check cannot yet tell.
   */
  negligible: number;
  /**
   * The compared days in three equal bands by the value their context predicts (lowest first),
   * with the share of each band that was recorded: equal shares mean recording did not follow
   * the kind of day.
   */
  bands: { low: number; high: number; days: number; recorded: number; rate: number }[];
  /** "mostly_bad_days" when the interval for the shift lies on the worse side of zero and the shift is at least a fifth of the recorded values' spread. */
  verdict: "mostly_bad_days" | "mostly_good_days" | "mostly_high_days" | "mostly_low_days" | "no_clear_bias";
  flagged: boolean;
  maturity: Extract<Maturity, "association">;
}

export interface ValueOfInformationParams extends WindowParams {
  /** The outcome in question: a rating or measure; default "log.fog". */
  outcome?: string;
  /**
   * What might explain it, compared as exposed against other days with matched_days's rules:
   * "short_sleep" (default), "alcohol", a tag, or a day-table column (above its median). "none"
   * asks about the outcome's own trend over the coming days instead (X12).
   */
  driver?: string;
  /** The coming days each plan is projected over; default 28, 7 to 84. */
  horizonDays?: number;
  /** The smallest difference that would matter, in the outcome's unit; default its meaningful-change floor. */
  meaningful?: number;
}

export type VoiPlanId = "as_now" | "days_1" | "days_2" | "days_3" | "days_4" | "days_5" | "days_6" | "days_7" | "record_driver";

export interface VoiPlan {
  id: VoiPlanId;
  /** The extra input in plain words, e.g. "Rate afternoon fog at 3 pm every day, on ordinary days as well as difficult ones". */
  label: string;
  /** The days of the week a fixed plan records on (0 Monday … 6 Sunday); empty for "as_now" and "record_driver". */
  weekdays: number[];
  /** Expected entries a week. */
  entriesPerWeek: number;
  /** Expected share of the coming days with a usable value (recorded, and the driver known). */
  coverage: number;
  /** Median 95% half-width of the question's estimate after `horizonDays`, in the outcome's unit; null when it could not be estimated. */
  halfWidth: number | null;
  /** Share of simulated futures whose half-width reaches `target` by `horizonDays`. */
  chance: number;
  /** Days (whole weeks, up to 84) until the median half-width reaches `target`; null when not within 84 days, and always for a trend. */
  daysToAnswer: number | null;
  /** True for plans whose days are fixed in advance, so ordinary days are recorded as well as difficult ones. */
  removesBias: boolean;
  /** X12: what this plan's last weekly entry adds over the plan with one entry fewer (coverage up, half-width down); null for the first and for "as_now". */
  marginal: { coverage: number; halfWidth: number | null } | null;
}

/**
 * A70 and X12 (PLAN.md 22.6): which extra input would most narrow the uncertainty of an open
 * question, with its expected effect on precision. Each plan's future is simulated from your own
 * past weeks (which days had the exposure, and when you recorded), and the 95% half-width of the
 * question's estimate is worked out exactly for each simulated future under an AR(1) model of
 * the outcome's day-to-day noise.
 */
export interface ValueOfInformationResult {
  outcome: string;
  unit: CanonicalUnit;
  driver: string;
  /** How the driver splits the days ("a night under 6 h asleep (well-recorded nights only)"), or "none". */
  driverRule: string;
  /** "difference": exposed days minus other days. "trend": the outcome's change across the coming `horizonDays`. */
  estimand: "difference" | "trend";
  /** The question in plain words. */
  question: string;
  meaningful: number;
  /** The half-width that answers the question: half the meaningful difference, so the interval is no wider than the difference that matters. */
  target: number;
  horizonDays: number;
  /** What the records say now: the estimate and its 95% interval (difference: the window; trend: its last `horizonDays`), null when there are too few values. */
  now: { estimate: number; low: number; high: number; halfWidth: number; n: number; answered: boolean } | null;
  /** Share of eligible days with the outcome recorded, overall and (difference) on exposed and other days. */
  recording: { overall: number; exposed: number | null; other: number | null };
  /** The outcome's day-to-day noise: its spread around the group means (or the level) and its lag-1 autocorrelation. */
  noise: { sd: number; phi: number };
  /** The recording-bias check on the outcome (A86), when it could run. */
  recordingBias: { verdict: RecordingBiasResult["verdict"]; shift: number; low: number; high: number } | null;
  plans: VoiPlan[];
  /** The plan recommended: the smallest input that answers the question by `horizonDays`; null when nothing more is needed. */
  best: VoiPlanId | null;
  /** For Week's "measure next" (Briefing.measureNext): the question, the smallest input and why. */
  measureNext: { question: string; smallestInput: string; why: string };
  /** Plain sentences: the question now, any recording bias, the recommendation and what each extra entry adds. */
  lines: string[];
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
  recording_bias: RecordingBiasResult;
  value_of_information: ValueOfInformationResult;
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
  recording_bias: RecordingBiasParams;
  value_of_information: ValueOfInformationParams;
}

