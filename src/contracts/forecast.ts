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
import type { CanonicalUnit, IsoDate, SnapshotId, UtcSeconds } from "./types";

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

export interface ForecastClient {
  /** The next night's forecasts, each gated by its backtest (A20). */
  next(q?: { snapshot?: SnapshotId }): Promise<NightForecast>;
  /** The uncertainty fan for one outcome (A57). */
  fan(q: { outcome: ForecastOutcomeId; snapshot?: SnapshotId }): Promise<ForecastFan>;
  /** How often recorded forecasts held, scored against a snapshot (A88). */
  calibration(q?: { snapshot?: SnapshotId }): Promise<CalibrationReport>;
  /** Every import's forecast record, newest first. */
  records(): Promise<ForecastRecord[]>;
}
