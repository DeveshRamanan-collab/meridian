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

// ───────────────────────────────────────────────────────────── routines and chapters (A44, A75, M10)

/**
 * A day type the person named, rejected or merged before (kept by `core.archetypes`), matched
 * to this run's types by its typical day: `profile` holds the feature values it had then.
 * Types whose keys are linked through `mergeWith` are reported as one.
 */
export interface KnownArchetype {
  key: string;
  profile: Record<string, number | null>;
  mergeWith?: string;
}

export interface ArchetypesParams extends WindowParams {
  /** Day features to cluster on: day-table columns, "bedtime", "workout.start", "workout.end". */
  features?: string[];
  /** A fixed number of types (2 to 8); by default the number with the best average silhouette. */
  k?: number;
  /** The day whose placement `why` explains; default the last day in the window that was placed. */
  day?: IsoDate;
  known?: KnownArchetype[];
}

export interface ArchetypeFeatureInfo {
  id: string;
  label: string;
  unit: CanonicalUnit;
  /** level: an amount; clock: a time of day; event_clock: the time of something only some days have (a workout). */
  kind: "level" | "clock" | "event_clock";
}

export interface ArchetypeType {
  /** 1, 2, …: largest type first. */
  type: number;
  /** Keys of the remembered types it matched (several when they were merged); empty for a new type. */
  known: string[];
  /** The most central day of the type. */
  medoid: IsoDate;
  days: number;
  share: number; // of the days placed
  /** Default words for the type from its defining features, e.g. "Later bedtime and later wake time". */
  label: string;
  /** The type's typical day: each feature's median and quartiles over its days, and the share of its days that have it. */
  profile: { feature: string; median: number | null; low: number | null; high: number | null; present: number }[];
  /**
   * Features that set the type apart from your other days, strongest first: Cliff's delta (the
   * chance a day of this type is higher minus the chance it is lower; 0.33 is a medium, 0.47 a
   * large difference). Only those of at least 0.33 in size are listed.
   */
  defining: { feature: string; median: number; othersMedian: number; delta: number; direction: "higher" | "lower"; words: string }[];
  /** Days of the type by weekday, Monday first. */
  weekdays: number[];
  /** Mean silhouette width of its days, from −1 to 1. */
  silhouette: number;
  /** Mean Jaccard similarity with the best-matching type when whole weeks are resampled (Hennig 2007): 0.75 or more is stable, under 0.6 unstable. */
  stability: number;
}

export interface ArchetypesResult {
  window: { from: IsoDate; to: IsoDate };
  features: ArchetypeFeatureInfo[];
  /** Days placed in a type; days with fewer than half the features recorded are left out. */
  placed: number;
  left: number;
  k: number;
  /** Average silhouette width of the chosen split (0 when there is none). */
  silhouette: number;
  /** clear: 0.5 or more; weak: 0.25 to 0.5; none: under 0.25, or no split with every type large enough. */
  structure: "clear" | "weak" | "none";
  /** Each number of types tried, with its average silhouette and whether every type had enough days. */
  candidates: { k: number; silhouette: number; eligible: boolean }[];
  /** Smallest number of days a type needs. */
  minDays: number;
  types: ArchetypeType[];
  /** Every placed day: its type, its distance to that type's nearest central day, and its silhouette width. */
  assignments: { date: IsoDate; type: number; distance: number; silhouette: number }[];
  /** Why one day was placed where it was. */
  why: {
    date: IsoDate;
    type: number;
    distance: number;
    /** The next closest type and the distance to it. */
    next: number | null;
    nextDistance: number | null;
    silhouette: number;
    features: { feature: string; value: number | null; typeMedian: number | null; nextMedian: number | null; closer: "type" | "next" | "same" | null }[];
    words: string;
  } | null;
  /** Remembered keys that matched no type in this window. */
  unmatched: string[];
}

export interface UnusualDayParams {
  /** The day to explain; default the last complete day. */
  date?: IsoDate;
  /** Features to rank: day-table columns, "bedtime", "workout.start", "workout.end"; default a broad set and every log column. */
  features?: string[];
  /** Similar days come from this many weeks either side (default 13, from 4 to 52). */
  weeks?: number;
}

export interface UnusualDayFeature {
  feature: string;
  label: string;
  unit: CanonicalUnit;
  value: number;
  /** weekday: the same weekday; kind: every weekday, or every weekend day, used when the same weekday has fewer than 12 values. */
  compared: "weekday" | "kind";
  /** Similar days with a value (for a workout time: similar days with activity recorded). */
  n: number;
  /** Median and quartiles of the similar days' values. */
  typical: number;
  low: number;
  high: number;
  /** Share of similar days below the value, ties counted half. */
  percentile: number;
  direction: "higher" | "lower";
  /** Similar days at least as far out in that direction, and their share: the base rate. */
  count: number;
  share: number;
  /** (count + 1) / (n + 1): how often a usual day would be this far out. */
  tail: number;
  /** tail of 0.1 or less, with at least 12 similar days. */
  unusual: boolean;
  words: string;
}

export interface UnusualDayResult {
  date: IsoDate;
  weekday: string;
  /** The span similar days come from. */
  reference: { from: IsoDate; to: IsoDate; weeks: number };
  /** Rarest first. */
  features: UnusualDayFeature[];
  /** Features marked unusual, and how many a usual day would show by chance. */
  unusual: number;
  expected: number;
}

/** A chapter start the person named, moved or rejected before (kept by `core.chapters`). */
export interface KnownChapter {
  key: string;
  /** The proposed start it was first attached to; it matches a new proposal near it. */
  anchor: IsoDate;
  /** The start the person set, when they moved it. */
  start?: IsoDate;
  rejected?: boolean;
  /** Named or moved: the chapter stays even when no change is proposed near it any more. */
  kept?: boolean;
}

export interface ChaptersParams extends WindowParams {
  /** Day-table columns to look for lasting changes in; default the key metrics present. */
  metrics?: string[];
  known?: KnownChapter[];
}

export interface ChapterChange {
  metric: string;
  /** Medians of the chapter before and this one, and the difference with a 95% interval from resampling whole weeks (null with too few days). */
  before: number;
  after: number;
  delta: number;
  low: number | null;
  high: number | null;
  /** At least the metric's meaningful-change threshold, with an interval that excludes no change. */
  meaningful: boolean;
}

export interface Chapter {
  /** c1, c2, … in time order. */
  chapter: string;
  /** The remembered key it matched, or null. */
  known: string | null;
  from: IsoDate;
  to: IsoDate;
  days: number;
  /** How the chapter's start was set; null for the first chapter, which starts with the window. */
  start: {
    source: "proposed" | "edited" | "yours";
    /** The detector's date for the start, when one is proposed near it. */
    proposed: IsoDate | null;
    /** 95% credible interval for the start of the change that sets it. */
    interval: { from: IsoDate; to: IsoDate; level: number } | null;
    probability: number | null;
    /** Metrics whose lasting change starts it. */
    metrics: string[];
  } | null;
  /** Default words from its meaningful changes, e.g. "Higher resting heart rate and less time asleep". */
  label: string;
  levels: { metric: string; median: number | null; days: number }[];
  /** Against the chapter before; empty for the first chapter. Meaningful changes first. */
  changes: ChapterChange[];
}

export interface ChaptersResult {
  window: { from: IsoDate; to: IsoDate };
  metrics: { id: string; label: string; unit: CanonicalUnit; days: number; threshold: number }[];
  chapters: Chapter[];
  /** Proposed starts the person rejected, matched again in this window. */
  rejected: { key: string; date: IsoDate; interval: { from: IsoDate; to: IsoDate; level: number }; metrics: string[] }[];
  /** Remembered keys that matched nothing in this window. */
  unmatched: string[];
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
  archetypes: ArchetypesResult;
  unusual_day: UnusualDayResult;
  chapters: ChaptersResult;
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
  archetypes: ArchetypesParams;
  unusual_day: UnusualDayParams;
  chapters: ChaptersParams;
}

