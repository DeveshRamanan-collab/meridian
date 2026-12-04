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
}

