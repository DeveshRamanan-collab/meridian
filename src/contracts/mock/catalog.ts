/**
 * What the simulated person's data contains: four sources, the metric registry and the
 * day-table columns. Labels are invented ("Alex’s Apple Watch"); nothing here comes from a
 * real export.
 */
import { hashString32 } from "../../util/hash";
import type { CanonicalUnit, DayColumnInfo, Maturity, MetricFamily, MetricKind, SourceInfo } from "../types";

// ───────────────────────────────────────────────────────────── sources

/** Source indices used inside the mock (bit i of a bout mask means source i was recording). */
export const WATCH = 0;
export const PHONE = 1;
export const SCALE = 2;
export const BOTTLE = 3;

export interface SourceDef {
  idx: number;
  id: string;
  label: string;
  category: SourceInfo["category"];
  name: string;
  device?: string;
}

/** `src:` plus eight hex digits of the source name, exactly as the real core makes them (src/derive/sources.ts). */
export function sourceIdFor(name: string): string {
  return `src:${(hashString32(name, 0x5eed) >>> 0).toString(16).padStart(8, "0")}`;
}

/** Labels follow the real core: "Apple Watch" and "iPhone" for the devices; apps keep their name. */
export const SOURCES: SourceDef[] = [
  { idx: WATCH, id: sourceIdFor("Alex’s Apple Watch"), label: "Apple Watch", category: "watch", name: "Alex’s Apple Watch", device: "Watch" },
  { idx: PHONE, id: sourceIdFor("Alex’s iPhone"), label: "iPhone", category: "phone", name: "Alex’s iPhone", device: "iPhone" },
  { idx: SCALE, id: sourceIdFor("Scale app"), label: "Scale app", category: "scale", name: "Scale app" },
  { idx: BOTTLE, id: sourceIdFor("Bottle app"), label: "Bottle app", category: "app", name: "Bottle app" },
];

export const SOURCE_BY_ID = new Map(SOURCES.map((s) => [s.id, s]));

// ───────────────────────────────────────────────────────────── metrics

/**
 * How a metric's bins are filled and what its coverage means.
 *  - agg "sum": cumulative and interval types; a record's value is split across the bins it
 *    spans in proportion to the overlap (records are minute-aligned, so this is the "even
 *    split across one-minute bins" of PLAN.md 16.7).
 *  - agg "mean": discrete samples; the day value is sum / count.
 *  - cov: what the coverage fraction measures. "watch" = the watch was worn, "move" = the
 *    watch was worn or the phone was carried, "phone" = the phone was carried, "event" = 1 when
 *    the bin holds a record, "sleep" = share of the time in bed with watch sleep data.
 *  - night: day and week bins follow the sleep date rule (one value per night), not the clock.
 */
export interface MetricDef {
  id: string;
  label: string;
  family: MetricFamily;
  kind: MetricKind;
  unit: CanonicalUnit;
  displayUnits: string[];
  maturity: Maturity;
  appleTypes: string[];
  /** sum: split over bins by overlap; mean: day value is the mean; count: each record counts 1 at its start. */
  agg: "sum" | "mean" | "count";
  cov: "watch" | "move" | "phone" | "event" | "sleep";
  sources: number[];
  night?: boolean;
  /** Where the values come from when they are not raw records. */
  derivedFrom?: "sessions" | "logs";
  accuracyNote?: string;
}

const Q = "HKQuantityTypeIdentifier";
const C = "HKCategoryTypeIdentifier";
const ALL_STEPS = [60, 300, 3600, 86400, 604800];
const COARSE = [300, 3600, 86400, 604800];

export const METRICS: MetricDef[] = [
  // activity
  { id: "steps", label: "Steps", family: "activity", kind: "cumulative", unit: "count", displayUnits: ["steps"], maturity: "recorded_event", appleTypes: [`${Q}StepCount`], agg: "sum", cov: "move", sources: [WATCH, PHONE] },
  { id: "distance", label: "Walking and running distance", family: "activity", kind: "cumulative", unit: "m", displayUnits: ["km", "mi"], maturity: "device_estimate", appleTypes: [`${Q}DistanceWalkingRunning`], agg: "sum", cov: "move", sources: [WATCH, PHONE] },
  { id: "flights", label: "Flights climbed", family: "activity", kind: "cumulative", unit: "count", displayUnits: ["flights"], maturity: "device_estimate", appleTypes: [`${Q}FlightsClimbed`], agg: "sum", cov: "phone", sources: [PHONE] },
  { id: "energy.active", label: "Active energy", family: "activity", kind: "cumulative", unit: "kcal", displayUnits: ["kcal", "kJ"], maturity: "device_estimate", appleTypes: [`${Q}ActiveEnergyBurned`], agg: "sum", cov: "watch", sources: [WATCH] },
  { id: "energy.basal", label: "Resting energy", family: "activity", kind: "cumulative", unit: "kcal", displayUnits: ["kcal", "kJ"], maturity: "device_estimate", appleTypes: [`${Q}BasalEnergyBurned`], agg: "sum", cov: "watch", sources: [WATCH] },
  { id: "exercise.min", label: "Exercise minutes", family: "activity", kind: "cumulative", unit: "min", displayUnits: ["min"], maturity: "device_estimate", appleTypes: [`${Q}AppleExerciseTime`], agg: "sum", cov: "watch", sources: [WATCH] },
  { id: "stand.min", label: "Stand minutes", family: "activity", kind: "cumulative", unit: "min", displayUnits: ["min"], maturity: "device_estimate", appleTypes: [`${Q}AppleStandTime`], agg: "sum", cov: "watch", sources: [WATCH] },
  { id: "stand.hours", label: "Stand hours", family: "activity", kind: "category", unit: "count", displayUnits: ["h"], maturity: "device_estimate", appleTypes: [`${C}AppleStandHour`], agg: "count", cov: "event", sources: [WATCH] },
  // heart
  { id: "hr", label: "Heart rate", family: "heart", kind: "discrete", unit: "count/min", displayUnits: ["bpm"], maturity: "recorded_event", appleTypes: [`${Q}HeartRate`], agg: "mean", cov: "watch", sources: [WATCH] },
  { id: "hr.resting", label: "Resting heart rate", family: "heart", kind: "discrete", unit: "count/min", displayUnits: ["bpm"], maturity: "device_estimate", appleTypes: [`${Q}RestingHeartRate`], agg: "mean", cov: "event", sources: [WATCH] },
  { id: "hr.walking", label: "Walking heart rate", family: "heart", kind: "discrete", unit: "count/min", displayUnits: ["bpm"], maturity: "device_estimate", appleTypes: [`${Q}WalkingHeartRateAverage`], agg: "mean", cov: "event", sources: [WATCH] },
  { id: "hrv.sdnn", label: "Heart rate variability (SDNN)", family: "heart", kind: "discrete", unit: "ms", displayUnits: ["ms"], maturity: "device_estimate", appleTypes: [`${Q}HeartRateVariabilitySDNN`], agg: "mean", cov: "event", sources: [WATCH], accuracyNote: "Apple Watch samples SDNN a few times a day, mostly overnight; single readings are noisy." },
  { id: "vo2max", label: "Cardio fitness (VO2 max)", family: "heart", kind: "discrete", unit: "mL/(kg·min)", displayUnits: ["mL/kg/min"], maturity: "device_estimate", appleTypes: [`${Q}VO2Max`], agg: "mean", cov: "event", sources: [WATCH], accuracyNote: "Estimated from outdoor walks and runs; expect ±3 mL/(kg·min)." },
  // breathing
  { id: "resp", label: "Respiratory rate", family: "breathing", kind: "discrete", unit: "count/min", displayUnits: ["breaths/min"], maturity: "device_estimate", appleTypes: [`${Q}RespiratoryRate`], agg: "mean", cov: "watch", sources: [WATCH] },
  { id: "spo2", label: "Blood oxygen", family: "breathing", kind: "discrete", unit: "%", displayUnits: ["%"], maturity: "device_estimate", appleTypes: [`${Q}OxygenSaturation`], agg: "mean", cov: "watch", sources: [WATCH], accuracyNote: "Background readings, mostly during sleep. Not a medical device." },
  // body
  { id: "weight", label: "Weight", family: "body", kind: "discrete", unit: "kg", displayUnits: ["kg", "lb"], maturity: "recorded_event", appleTypes: [`${Q}BodyMass`], agg: "mean", cov: "event", sources: [SCALE] },
  { id: "bodyfat", label: "Body fat", family: "body", kind: "discrete", unit: "%", displayUnits: ["%"], maturity: "device_estimate", appleTypes: [`${Q}BodyFatPercentage`], agg: "mean", cov: "event", sources: [SCALE], accuracyNote: "Bioimpedance estimate; varies with hydration." },
  { id: "temp.wrist", label: "Sleeping wrist temperature", family: "breathing", kind: "discrete", unit: "degC", displayUnits: ["°C", "°F"], maturity: "device_estimate", appleTypes: [`${Q}AppleSleepingWristTemperature`], agg: "mean", cov: "event", sources: [WATCH], accuracyNote: "The watch's reading of the skin at the wrist during sleep, not body temperature." },
  // mobility
  { id: "walk.speed", label: "Walking speed", family: "mobility", kind: "discrete", unit: "m/s", displayUnits: ["km/h", "mph"], maturity: "device_estimate", appleTypes: [`${Q}WalkingSpeed`], agg: "mean", cov: "event", sources: [PHONE] },
  { id: "walk.step_length", label: "Walking step length", family: "mobility", kind: "discrete", unit: "m", displayUnits: ["cm", "in"], maturity: "device_estimate", appleTypes: [`${Q}WalkingStepLength`], agg: "mean", cov: "event", sources: [PHONE] },
  // environment
  { id: "daylight.min", label: "Time in daylight", family: "environment", kind: "cumulative", unit: "min", displayUnits: ["min"], maturity: "device_estimate", appleTypes: [`${Q}TimeInDaylight`], agg: "sum", cov: "watch", sources: [WATCH] },
  { id: "audio.env", label: "Environmental sound level", family: "environment", kind: "discrete", unit: "dBASPL", displayUnits: ["dB"], maturity: "device_estimate", appleTypes: [`${Q}EnvironmentalAudioExposure`], agg: "mean", cov: "watch", sources: [WATCH] },
  // nutrition
  { id: "water", label: "Water", family: "nutrition", kind: "cumulative", unit: "mL", displayUnits: ["mL", "fl oz"], maturity: "recorded_event", appleTypes: [`${Q}DietaryWater`], agg: "sum", cov: "event", sources: [BOTTLE] },
  // mind
  { id: "mindful.min", label: "Mindful minutes", family: "mind", kind: "interval", unit: "min", displayUnits: ["min"], maturity: "recorded_event", appleTypes: [`${C}MindfulSession`], agg: "sum", cov: "event", sources: [WATCH] },
  // sleep. "sleep" is the Apple type itself (a count of intervals at their start, like the real core);
  // the stage metrics below are the mock's extension for charts. Day and week bins of the stage
  // metrics are per night under the sleep date rule.
  { id: "sleep", label: "Sleep", family: "sleep", kind: "interval", unit: "min", displayUnits: ["h"], maturity: "device_estimate", appleTypes: [`${C}SleepAnalysis`], agg: "count", cov: "event", sources: [PHONE, WATCH] },
  { id: "sleep.inbed", label: "Time in bed", family: "sleep", kind: "interval", unit: "min", displayUnits: ["h min"], maturity: "device_estimate", appleTypes: [`${C}SleepAnalysis`], agg: "sum", cov: "sleep", sources: [PHONE, WATCH], night: true },
  { id: "sleep.asleep", label: "Time asleep", family: "sleep", kind: "interval", unit: "min", displayUnits: ["h min"], maturity: "device_estimate", appleTypes: [`${C}SleepAnalysis`], agg: "sum", cov: "sleep", sources: [WATCH], night: true },
  { id: "sleep.core", label: "Core sleep", family: "sleep", kind: "interval", unit: "min", displayUnits: ["h min"], maturity: "device_estimate", appleTypes: [`${C}SleepAnalysis`], agg: "sum", cov: "sleep", sources: [WATCH], night: true },
  { id: "sleep.deep", label: "Deep sleep", family: "sleep", kind: "interval", unit: "min", displayUnits: ["h min"], maturity: "device_estimate", appleTypes: [`${C}SleepAnalysis`], agg: "sum", cov: "sleep", sources: [WATCH], night: true, accuracyNote: "Sleep stages are watch estimates." },
  { id: "sleep.rem", label: "REM sleep", family: "sleep", kind: "interval", unit: "min", displayUnits: ["h min"], maturity: "device_estimate", appleTypes: [`${C}SleepAnalysis`], agg: "sum", cov: "sleep", sources: [WATCH], night: true, accuracyNote: "Sleep stages are watch estimates." },
  { id: "sleep.awake", label: "Awake in bed", family: "sleep", kind: "interval", unit: "min", displayUnits: ["h min"], maturity: "device_estimate", appleTypes: [`${C}SleepAnalysis`], agg: "sum", cov: "sleep", sources: [WATCH], night: true },
  { id: "sleep.onset", label: "Sleep onset", family: "sleep", kind: "derived", unit: "clock", displayUnits: ["clock"], maturity: "device_estimate", appleTypes: [`${C}SleepAnalysis`], agg: "mean", cov: "sleep", sources: [WATCH], night: true, derivedFrom: "sessions" },
  { id: "sleep.wake", label: "Wake time", family: "sleep", kind: "derived", unit: "clock", displayUnits: ["clock"], maturity: "device_estimate", appleTypes: [`${C}SleepAnalysis`], agg: "mean", cov: "sleep", sources: [WATCH], night: true, derivedFrom: "sessions" },
  { id: "sleep.efficiency", label: "Sleep efficiency", family: "sleep", kind: "derived", unit: "none", displayUnits: ["%"], maturity: "calculated", appleTypes: [`${C}SleepAnalysis`], agg: "mean", cov: "sleep", sources: [WATCH], night: true, derivedFrom: "sessions" },
  // logs (your own entries, not Apple's)
  { id: "log.fog", label: "Afternoon fog (0–10)", family: "logs", kind: "discrete", unit: "score", displayUnits: ["/10"], maturity: "recorded_event", appleTypes: [], agg: "mean", cov: "event", sources: [], derivedFrom: "logs" },
  { id: "log.energy", label: "Energy (0–10)", family: "logs", kind: "discrete", unit: "score", displayUnits: ["/10"], maturity: "recorded_event", appleTypes: [], agg: "mean", cov: "event", sources: [], derivedFrom: "logs" },
  { id: "log.mood", label: "Mood (0–10)", family: "logs", kind: "discrete", unit: "score", displayUnits: ["/10"], maturity: "recorded_event", appleTypes: [], agg: "mean", cov: "event", sources: [], derivedFrom: "logs" },
  { id: "log.caffeine", label: "Caffeine (cups)", family: "logs", kind: "cumulative", unit: "count", displayUnits: ["cups"], maturity: "recorded_event", appleTypes: [], agg: "sum", cov: "event", sources: [], derivedFrom: "logs" },
  { id: "log.alcohol", label: "Alcohol (drinks)", family: "logs", kind: "cumulative", unit: "count", displayUnits: ["drinks"], maturity: "recorded_event", appleTypes: [], agg: "sum", cov: "event", sources: [], derivedFrom: "logs" },
];

export const METRIC_BY_ID = new Map(METRICS.map((m) => [m.id, m]));

/** Metrics backed by raw records (everything except session-derived and log metrics). */
export const RAW_METRICS = METRICS.filter((m) => !m.derivedFrom).map((m) => m.id);

export function resolutionsOf(m: MetricDef): number[] {
  return m.kind === "cumulative" || m.kind === "interval" ? ALL_STEPS.slice() : COARSE.slice();
}

/** Stage metric for each sleep stage (the in-bed interval feeds sleep.inbed). */
export const STAGE_METRIC: Record<string, string> = {
  in_bed: "sleep.inbed",
  core: "sleep.core",
  deep: "sleep.deep",
  rem: "sleep.rem",
  awake: "sleep.awake",
  asleep: "sleep.asleep",
};

// ───────────────────────────────────────────────────────────── day table columns

export interface ColumnDef extends DayColumnInfo {
  /** Raw metric whose records back the column (for receipts and source counts). */
  metric?: string;
  how: "series" | "session" | "night" | "logs" | "workouts" | "coverage" | "mix";
  /** For "series" columns of another metric: which day statistic. */
  stat?: "min" | "max";
}

function fromMetric(m: MetricDef): ColumnDef {
  return {
    id: m.id,
    label: m.label,
    unit: m.unit,
    family: m.family,
    maturity: m.maturity,
    metric: m.derivedFrom ? (m.derivedFrom === "sessions" ? "sleep" : undefined) : m.id,
    how: m.derivedFrom === "logs" ? "logs" : m.night ? "session" : "series",
  };
}

const S = (id: string, label: string, unit: DayColumnInfo["unit"], maturity: DayColumnInfo["maturity"] = "device_estimate"): ColumnDef => ({ id, label, unit, family: "sleep", maturity, metric: "sleep", how: "session" });

/**
 * Day-table columns, with the real core's ids, units and labels (src/derive/days.ts): every
 * metric except "sleep" itself (its sessions are the sleep.* columns), plus the columns below.
 * The log.* columns are the mock's own (the person's ratings and tags).
 */
export const COLUMNS: ColumnDef[] = [
  ...METRICS.filter((m) => m.id !== "sleep").map(fromMetric),
  { id: "hr.min", label: "Lowest heart rate", unit: "count/min", family: "heart", maturity: "recorded_event", metric: "hr", how: "series", stat: "min" },
  { id: "hr.max", label: "Highest heart rate", unit: "count/min", family: "heart", maturity: "recorded_event", metric: "hr", how: "series", stat: "max" },
  { id: "mix.watch_steps", label: "Share of steps from a watch", unit: "none", family: "activity", maturity: "calculated", metric: "steps", how: "mix" },
  { id: "steps.nonworkout", label: "Steps outside workouts", unit: "count", family: "activity", maturity: "recorded_event", metric: "steps", how: "mix" },
  S("sleep.midpoint", "Sleep midpoint", "clock", "calculated"),
  S("sleep.waso", "Awake after sleep onset", "min", "calculated"),
  S("sleep.awakenings", "Awakenings", "count", "calculated"),
  S("sleep.naps", "Naps", "count"),
  S("sleep.nap_min", "Nap sleep", "min"),
  { id: "hr.sleep", label: "Heart rate during sleep", unit: "count/min", family: "heart", maturity: "recorded_event", metric: "hr", how: "night" },
  { id: "hrv.night", label: "Overnight HRV (median)", unit: "ms", family: "heart", maturity: "device_estimate", metric: "hrv.sdnn", how: "night" },
  { id: "hrv.night_count", label: "Overnight HRV readings", unit: "count", family: "heart", maturity: "recorded_event", metric: "hrv.sdnn", how: "night" },
  { id: "resp.night", label: "Overnight respiratory rate", unit: "count/min", family: "breathing", maturity: "device_estimate", metric: "resp", how: "night" },
  { id: "spo2.night", label: "Overnight blood oxygen", unit: "%", family: "breathing", maturity: "device_estimate", metric: "spo2", how: "night" },
  { id: "workout.count", label: "Workouts", unit: "count", family: "workouts", maturity: "recorded_event", how: "workouts" },
  { id: "workout.min", label: "Workout minutes", unit: "min", family: "workouts", maturity: "recorded_event", how: "workouts" },
  { id: "workout.kcal", label: "Workout active energy", unit: "kcal", family: "workouts", maturity: "device_estimate", how: "workouts" },
  { id: "workout.strength.min", label: "Strength workout minutes", unit: "min", family: "workouts", maturity: "recorded_event", how: "workouts" },
  { id: "workout.cardio.min", label: "Cardio workout minutes", unit: "min", family: "workouts", maturity: "recorded_event", how: "workouts" },
  { id: "workout.end", label: "Last workout ended", unit: "clock", family: "workouts", maturity: "recorded_event", how: "workouts" },
  { id: "workout.strength.end", label: "Last strength workout ended", unit: "clock", family: "workouts", maturity: "recorded_event", how: "workouts" },
  { id: "cov.heart", label: "Heart-rate coverage (share of the day the watch was worn)", unit: "none", family: "heart", maturity: "calculated", metric: "hr", how: "coverage" },
  { id: "cov.activity", label: "Activity coverage (watch worn or phone carried)", unit: "none", family: "activity", maturity: "calculated", metric: "steps", how: "coverage" },
  { id: "cov.sleep", label: "Sleep recorded (share of the time in bed with watch data)", unit: "none", family: "sleep", maturity: "calculated", metric: "sleep", how: "coverage" },
];

export const COLUMN_BY_ID = new Map(COLUMNS.map((c) => [c.id, c]));

/** Version stamps carried by everything the mock derives. */
export const VERSIONS = { importer: "mock-1.0.0", derive: "mock-1.0.0" } as const;
