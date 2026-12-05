/**
 * Forecasts that earn their place (PLAN.md 19.9 and F4: A20, A57, A88; NOTES K1 to K4).
 *
 * The next night's sleep onset and time asleep, each shown only while a rolling-origin backtest
 * beats the plan's simple baseline (the weekday median of the last 4 comparable weeks) by at least
 * 10% in mean absolute error. The uncertainty fan reaches 1, 2 and 4 weeks ahead and stops at the
 * first horizon without that skill. Each import records the forecasts it showed, written once, and
 * later imports score them: the calibration report says how often the advertised 80% ranges held,
 * against the baseline's error on the same nights. A model whose weekly gate fails four weeks
 * running is retired, and returns only after four weeks in a row that pass.
 *
 * Values are in the outcome's unit: minutes for time asleep; for onset, wall-clock minutes from
 * the midnight before the evening (so 00:15 is 1455), the day table's convention.
 */
import type { Interval } from "./engine";
import type { CanonicalUnit, IsoDate, MetricId, SnapshotId, UtcSeconds } from "./types";

export type ForecastOutcomeId = "sleep.onset" | "sleep.asleep";

export type ForecastGateReason =
  /** Beat the weekday median by at least 10% over at least 20 held-out days. */
  | "passed"
  /** Did not beat the weekday median by 10%. */
  | "no_skill"
  /** Fewer than 20 held-out days with a forecast and a recorded value. */
  | "too_few_days"
  /** Recorded on fewer than 10 of the last 28 days. */
  | "thin_recent";

export interface ForecastGate {
  passed: boolean;
  reason: ForecastGateReason;
  /** 1 − model error / baseline error, over the held-out days (null with none). */
  skill: number | null;
  /** Mean absolute errors in the outcome's unit. */
  mae: number | null;
  baselineMae: number | null;
  /** Held-out days scored (the last 8 weeks). */
  testDays: number;
  /** Days with a recorded value in the last 28. */
  recentDays: number;
  /** Share of held-out days inside their 80% range. */
  coverage: number | null;
  text: string;
}

/** The next-night gate as it stood at the end of each of the last weeks, oldest first. */
export interface ForecastWeekGate {
  /** The last day the gate read: the snapshot's last day, then 7, 14, ... days before. */
  through: IsoDate;
  passed: boolean;
  skill: number | null;
  testDays: number;
}

export interface ForecastPoint {
  /** The day forecast (for sleep, the wake date of the night). */
  date: IsoDate;
  horizonDays: number;
  /** Null while the forecast is hidden or retired. */
  estimate: number | null;
  low: number | null;
  high: number | null;
  /** The weekday median for that day, always given. */
  baseline: number;
  text: string;
}

export type ForecastStatus = "shown" | "hidden" | "retired";

export interface OutcomeForecast {
  outcome: ForecastOutcomeId;
  label: string;
  unit: CanonicalUnit;
  status: ForecastStatus;
  /** The next-night gate now. */
  gate: ForecastGate;
  /** Up to 16 weekly gates, oldest first; the last is `gate`. */
  history: ForecastWeekGate[];
  /** Set while retired: when it retired and how many more passing weeks bring it back. */
  retired: { since: IsoDate; passesNeeded: number } | null;
  /** The next night, or null when the snapshot has too little data to forecast it. */
  next: ForecastPoint | null;
  text: string;
}

export interface NightForecast {
  snapshot: SnapshotId;
  zone: string;
  /** The last day the forecasts read. */
  through: IsoDate;
  level: 0.8;
  version: string;
  model: string;
  baseline: string;
  outcomes: OutcomeForecast[];
  lines: string[];
}

export interface ForecastFanPoint extends ForecastPoint {
  /** This horizon's own backtest gate. */
  gate: ForecastGate;
}

/** The uncertainty fan (A57): 1 day, 1, 2 and 4 weeks ahead, cut at the first horizon without skill. */
export interface ForecastFan {
  snapshot: SnapshotId;
  outcome: ForecastOutcomeId;
  label: string;
  unit: CanonicalUnit;
  level: 0.8;
  status: ForecastStatus;
  /** Every horizon, with its gate; `estimate` is null past the cut and while hidden or retired. */
  horizons: ForecastFanPoint[];
  /** The furthest horizon (days) drawn, or null when none is. */
  reachDays: number | null;
  text: string;
}

/** What one import forecast, kept as it was (`stores/forecasts/records/`), never rewritten. */
export interface ForecastRecord {
  id: string;
  snapshot: SnapshotId;
  madeAt: UtcSeconds;
  version: string;
  zone: string;
  through: IsoDate;
  points: {
    outcome: ForecastOutcomeId;
    date: IsoDate;
    horizonDays: number;
    /** Whether it was shown (its gate passed and the model was not retired). */
    shown: boolean;
    estimate: number;
    low: number;
    high: number;
    baseline: number;
  }[];
}

export interface ForecastScore {
  /** Points whose day the snapshot has recorded. */
  scored: number;
  inside: number;
  /** inside / scored (null when none). */
  coverage: number | null;
  mae: number | null;
  baselineMae: number | null;
}

/** The calibration report (A88) for one outcome. */
export interface ForecastCalibration {
  outcome: ForecastOutcomeId;
  label: string;
  unit: CanonicalUnit;
  level: 0.8;
  /** Shown forecasts recorded at earlier imports, scored against this snapshot. */
  live: ForecastScore & { recorded: number; byHorizon: ({ horizonDays: number } & ForecastScore)[] };
  /** The next-night backtest's last 8 weeks, for comparison. */
  backtest: ForecastScore;
  text: string;
}

export interface CalibrationReport {
  snapshot: SnapshotId;
  records: number;
  outcomes: ForecastCalibration[];
  lines: string[];
}

// ───────────────────────────────────────────────────────────── trend lines (Body screen, NOTES K5)

/**
 * Trend lines for several measures in one call, each carried on into the coming weeks where it
 * may be (the charts under the Body screen's turnable body). Values are in the measure's
 * canonical unit, as the day table holds them.
 */
export interface TrendsQuery {
  /** Metric or day-table column ids, in the order wanted; at most 40. Each gets one item, in this order. */
  metrics: MetricId[];
  /**
   * The last day of the fitted span. Defaults to the newest complete day (the day before the
   * export's date); a later day is clamped to it. A past day is allowed: the recorded days after
   * it, up to the horizon, come back in each item's `later`, to be drawn as hollow dots.
   */
  to?: IsoDate;
  /** Days fitted, ending at `to`: 28 to 365, 84 by default. Clamped where the data start later. */
  spanDays?: number;
  /** Days to carry the line on past `to`: 0 to 91, 28 by default. An item may carry it less far, never further. */
  horizonDays?: number;
  snapshot?: SnapshotId;
}

export interface TrendPoint {
  date: IsoDate;
  value: number;
}

/** A point of the carried-on line, with the band where 8 single days in 10 would fall. */
export interface TrendBandPoint extends TrendPoint {
  low: number;
  high: number;
}

export interface TrendFit {
  /** The fitted line's value at `from` and at `to`: draw the line between them. */
  start: TrendPoint;
  end: TrendPoint;
  /** Theil–Sen slope a week, with Sen's 95% interval. */
  slopePerWeek: Interval;
  /** True when the Mann–Kendall test gives p < 0.05 on the daily values (allowing for days that run together) and on the weekly medians. */
  clear: boolean;
  /** The daily test's p. */
  p: number;
}

export interface TrendProjection {
  /** The band's share of single days: 0.8. */
  level: number;
  /** How far the line is carried, in days: at most a third of the span and never more than asked. */
  horizonDays: number;
  /**
   * "line": a clear trend carried on along its line (points[0] is fit.end). "level": no clear
   * trend, so the usual value (`baseline`) is carried flat while the band still widens both ways.
   */
  carries: "line" | "level";
  /** Weekly from `to` (the first point is `to` itself), then the last day of the horizon. */
  points: TrendBandPoint[];
  /**
   * The check it passed: the same band drawn without the span's last `horizonDays` held `inside`
   * of the `days` recorded in them. A band that holds fewer than 6 in 10 is not carried on.
   */
  check: { days: number; inside: number; horizonDays: number };
}

export interface MetricTrend {
  metric: MetricId;
  /** The measure's name ("Weight"), or its id when the vault does not have it. */
  label: string;
  unit: CanonicalUnit;
  /** The fitted span, inclusive. */
  from: IsoDate;
  to: IsoDate;
  /** Days in the span with a value, and the days in the span. */
  days: number;
  expectedDays: number;
  /** The daily values used (night columns without the nights recorded too thinly to count). */
  points: TrendPoint[];
  /** Recorded days after `to`, up to the horizon asked for; empty unless `to` is in the past. */
  later: TrendPoint[];
  /** The usual value: the median of `points`, for a faint level line. Null with no points. */
  baseline: number | null;
  fit: TrendFit | null;
  projection: TrendProjection | null;
  /** A plain reason for each part that is null, else null. */
  withheld: { fit: string | null; projection: string | null };
  /**
   * The sentences under the chart: the trend ("Weight fell by about 0.3 kg a week over the 12
   * weeks to 4 Dec."), then what carrying it on gives ("Carried on, that is about 71.0 kg by 1 Jan,
   * with 8 days in 10 between 70.2 kg and 71.8 kg.") or why it is not carried on.
   */
  lines: string[];
  method: string;
}

export interface TrendsAnswer {
  snapshot: SnapshotId;
  zone: string;
  /** The end of the span used, after defaulting and clamping. */
  to: IsoDate;
  level: number;
  version: string;
  items: MetricTrend[];
}

export interface ForecastClient {
  /** The next night's forecasts, each gated by its backtest (A20). */
  next(q?: { snapshot?: SnapshotId }): Promise<NightForecast>;
  /** The uncertainty fan for one outcome (A57). */
  fan(q: { outcome: ForecastOutcomeId; snapshot?: SnapshotId }): Promise<ForecastFan>;
  /** How often recorded forecasts held, scored against a snapshot (A88). */
  calibration(q?: { snapshot?: SnapshotId }): Promise<CalibrationReport>;
  /** Every import's forecast record, newest first. */
  records(): Promise<ForecastRecord[]>;
  /** Trend lines carried on into the coming weeks, for several measures at once (Body screen; NOTES K5). */
  trends(q: TrendsQuery): Promise<TrendsAnswer>;
}
