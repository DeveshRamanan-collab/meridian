/**
 * The metric catalogue: which Apple types become which Meridian metrics, in which canonical
 * unit, and how each is resolved across sources and reduced to a day (PLAN.md 16.7, 17.3, 17.4).
 *
 * Cumulative metrics (steps, distance, energy, flights, exercise and stand minutes, daylight)
 * are split over one-minute bins and resolved by source priority per bin. Discrete metrics keep
 * every sample and drop a sample only when a higher-priority source has one within 5 seconds.
 * Category types (sleep, stand hours, heart notifications, mindful sessions) are handled by
 * their own builders and appear here so the registry knows their names.
 *
 * An Apple type that is not listed still becomes a metric: discrete, in the unit it was written
 * in, with an id of `apple.<TypeName>` and a label from its name, so nothing in an export is
 * invisible (B1).
 */

import type { CanonicalUnit, Maturity, MetricFamily, MetricId, MetricKind } from "../contracts/types";
import { typeLabel } from "../store/words";

/** How a discrete metric's samples become one value per day in the day table. */
export type DailyReduce = "mean" | "median" | "last" | "min" | "max" | "sum";

/**
 * Which local day a sample belongs to: the day of its midpoint (the default; a day-long summary
 * from 00:00 to 23:59 lands on its own day even when it was written in another zone), or the
 * day of its end (overnight values such as wrist temperature belong to the wake date, like sleep).
 */
export type DayAnchor = "mid" | "end";

export interface MetricDef {
  id: MetricId;
  label: string;
  family: MetricFamily;
  kind: MetricKind;
  unit: CanonicalUnit;
  displayUnits: string[];
  maturity: Maturity;
  appleTypes: string[];
  daily: DailyReduce;
  anchor: DayAnchor;
  accuracyNote?: string;
  /** Which direction counts as better than your normal; absent when the catalogue makes no judgement. */
  better?: "higher" | "lower";
}

const Q = "HKQuantityTypeIdentifier";
const C = "HKCategoryTypeIdentifier";

type Row = [
  id: string,
  label: string,
  family: MetricFamily,
  kind: MetricKind,
  unit: CanonicalUnit,
  display: string[],
  maturity: Maturity,
  apple: string,
  daily: DailyReduce,
  anchor?: DayAnchor,
  note?: string,
];

const ENERGY_NOTE = "Energy is the device's estimate and can be off by a wide margin.";
const TEMP_NOTE = "The watch's reading of the skin at the wrist during sleep, not body temperature.";

const ROWS: Row[] = [
  // Activity: cumulative, resolved per minute.
  ["steps", "Steps", "activity", "cumulative", "count", ["steps"], "recorded_event", Q + "StepCount", "sum"],
  ["distance", "Walking and running distance", "activity", "cumulative", "m", ["km", "mi"], "device_estimate", Q + "DistanceWalkingRunning", "sum"],
  ["distance.cycling", "Cycling distance", "activity", "cumulative", "m", ["km", "mi"], "device_estimate", Q + "DistanceCycling", "sum"],
  ["distance.swimming", "Swimming distance", "activity", "cumulative", "m", ["m", "yd"], "device_estimate", Q + "DistanceSwimming", "sum"],
  ["swim.strokes", "Swimming strokes", "activity", "cumulative", "count", ["strokes"], "device_estimate", Q + "SwimmingStrokeCount", "sum"],
  ["flights", "Flights climbed", "activity", "cumulative", "count", ["flights"], "device_estimate", Q + "FlightsClimbed", "sum"],
  ["energy.active", "Active energy", "activity", "cumulative", "kcal", ["kcal", "kJ"], "device_estimate", Q + "ActiveEnergyBurned", "sum", "mid", ENERGY_NOTE],
  ["energy.basal", "Resting energy", "activity", "cumulative", "kcal", ["kcal", "kJ"], "device_estimate", Q + "BasalEnergyBurned", "sum", "mid", ENERGY_NOTE],
  ["exercise.min", "Exercise minutes", "activity", "cumulative", "min", ["min"], "device_estimate", Q + "AppleExerciseTime", "sum"],
  ["stand.min", "Stand minutes", "activity", "cumulative", "min", ["min"], "device_estimate", Q + "AppleStandTime", "sum"],
  ["move.min", "Move minutes", "activity", "cumulative", "min", ["min"], "device_estimate", Q + "AppleMoveTime", "sum"],
  ["daylight.min", "Time in daylight", "environment", "cumulative", "min", ["min"], "device_estimate", Q + "TimeInDaylight", "sum"],
  ["water", "Water", "nutrition", "cumulative", "mL", ["mL", "fl oz"], "recorded_event", Q + "DietaryWater", "sum"],
  ["caffeine", "Caffeine", "nutrition", "cumulative", "mg", ["mg"], "recorded_event", Q + "DietaryCaffeine", "sum"],
  ["energy.dietary", "Dietary energy", "nutrition", "cumulative", "kcal", ["kcal", "kJ"], "recorded_event", Q + "DietaryEnergyConsumed", "sum"],
  ["alcohol", "Alcoholic drinks", "nutrition", "cumulative", "count", ["drinks"], "recorded_event", Q + "NumberOfAlcoholicBeverages", "sum"],

  // Heart.
  ["hr", "Heart rate", "heart", "discrete", "count/min", ["bpm"], "recorded_event", Q + "HeartRate", "mean"],
  ["hr.resting", "Resting heart rate", "heart", "discrete", "count/min", ["bpm"], "device_estimate", Q + "RestingHeartRate", "mean"],
  ["hr.walking", "Walking heart rate", "heart", "discrete", "count/min", ["bpm"], "device_estimate", Q + "WalkingHeartRateAverage", "mean"],
  ["hr.recovery", "Heart rate recovery (1 min)", "heart", "discrete", "count/min", ["bpm"], "device_estimate", Q + "HeartRateRecoveryOneMinute", "mean"],
  ["hrv.sdnn", "Heart rate variability (SDNN)", "heart", "discrete", "ms", ["ms"], "device_estimate", Q + "HeartRateVariabilitySDNN", "median"],
  ["vo2max", "Cardio fitness (VO2 max)", "heart", "discrete", "mL/(kg·min)", ["mL/kg/min"], "device_estimate", Q + "VO2Max", "last"],
  ["afib.burden", "AFib history", "heart", "discrete", "%", ["%"], "device_estimate", Q + "AtrialFibrillationBurden", "last"],
  ["bp.systolic", "Systolic blood pressure", "heart", "discrete", "mmHg", ["mmHg"], "recorded_event", Q + "BloodPressureSystolic", "mean"],
  ["bp.diastolic", "Diastolic blood pressure", "heart", "discrete", "mmHg", ["mmHg"], "recorded_event", Q + "BloodPressureDiastolic", "mean"],
  ["effort", "Physical effort", "activity", "discrete", "kcal/(kg·h)", ["METs"], "device_estimate", Q + "PhysicalEffort", "mean"],

  // Breathing and temperature.
  ["resp", "Respiratory rate", "breathing", "discrete", "count/min", ["breaths/min"], "device_estimate", Q + "RespiratoryRate", "median"],
  ["spo2", "Blood oxygen", "breathing", "discrete", "%", ["%"], "device_estimate", Q + "OxygenSaturation", "median"],
  ["temp.wrist", "Sleeping wrist temperature", "breathing", "discrete", "degC", ["°C", "°F"], "device_estimate", Q + "AppleSleepingWristTemperature", "mean", "end", TEMP_NOTE],
  ["temp.body", "Body temperature", "breathing", "discrete", "degC", ["°C", "°F"], "recorded_event", Q + "BodyTemperature", "mean"],

  // Body.
  ["weight", "Weight", "body", "discrete", "kg", ["kg", "lb"], "recorded_event", Q + "BodyMass", "last"],
  ["bodyfat", "Body fat", "body", "discrete", "%", ["%"], "device_estimate", Q + "BodyFatPercentage", "last"],
  ["lean", "Lean body mass", "body", "discrete", "kg", ["kg", "lb"], "device_estimate", Q + "LeanBodyMass", "last"],
  ["bmi", "Body mass index", "body", "discrete", "count", ["BMI"], "calculated", Q + "BodyMassIndex", "last"],
  ["height", "Height", "body", "discrete", "m", ["cm", "in"], "recorded_event", Q + "Height", "last"],
  ["glucose", "Blood glucose", "body", "discrete", "mg/dL", ["mmol/L", "mg/dL"], "recorded_event", Q + "BloodGlucose", "mean"],

  // Mobility.
  ["walk.speed", "Walking speed", "mobility", "discrete", "m/s", ["km/h", "mph"], "device_estimate", Q + "WalkingSpeed", "median"],
  ["walk.step_length", "Walking step length", "mobility", "discrete", "m", ["cm", "in"], "device_estimate", Q + "WalkingStepLength", "median"],
  ["walk.double_support", "Double support time", "mobility", "discrete", "%", ["%"], "device_estimate", Q + "WalkingDoubleSupportPercentage", "median"],
  ["walk.asymmetry", "Walking asymmetry", "mobility", "discrete", "%", ["%"], "device_estimate", Q + "WalkingAsymmetryPercentage", "median"],
  ["walk.steadiness", "Walking steadiness", "mobility", "discrete", "%", ["%"], "device_estimate", Q + "AppleWalkingSteadiness", "last"],
  ["walk.six_minute", "Six-minute walk distance", "mobility", "discrete", "m", ["m"], "device_estimate", Q + "SixMinuteWalkTestDistance", "last"],
  ["stair.up", "Stair speed up", "mobility", "discrete", "m/s", ["m/s"], "device_estimate", Q + "StairAscentSpeed", "median"],
  ["stair.down", "Stair speed down", "mobility", "discrete", "m/s", ["m/s"], "device_estimate", Q + "StairDescentSpeed", "median"],
  ["run.power", "Running power", "workouts", "discrete", "W", ["W"], "device_estimate", Q + "RunningPower", "mean"],
  ["run.speed", "Running speed", "workouts", "discrete", "m/s", ["min/km", "min/mi"], "device_estimate", Q + "RunningSpeed", "mean"],
  ["run.stride", "Running stride length", "workouts", "discrete", "m", ["m"], "device_estimate", Q + "RunningStrideLength", "mean"],
  ["run.oscillation", "Vertical oscillation", "workouts", "discrete", "m", ["cm"], "device_estimate", Q + "RunningVerticalOscillation", "mean"],
  ["run.contact", "Ground contact time", "workouts", "discrete", "ms", ["ms"], "device_estimate", Q + "RunningGroundContactTime", "mean"],
  ["workout.effort", "Workout effort", "workouts", "discrete", "score", ["/10"], "recorded_event", Q + "WorkoutEffortScore", "max"],
  ["workout.effort_estimate", "Estimated workout effort", "workouts", "discrete", "score", ["/10"], "device_estimate", Q + "EstimatedWorkoutEffortScore", "max"],
  ["water.temp", "Water temperature", "environment", "discrete", "degC", ["°C", "°F"], "device_estimate", Q + "WaterTemperature", "mean"],
  ["dive.depth", "Underwater depth", "workouts", "discrete", "m", ["m", "ft"], "device_estimate", Q + "UnderwaterDepth", "max"],

  // Environment.
  ["audio.env", "Environmental sound level", "environment", "discrete", "dBASPL", ["dB"], "device_estimate", Q + "EnvironmentalAudioExposure", "mean"],
  ["audio.headphone", "Headphone audio level", "environment", "discrete", "dBASPL", ["dB"], "device_estimate", Q + "HeadphoneAudioExposure", "mean"],
  ["audio.reduction", "Sound reduction", "environment", "discrete", "dBASPL", ["dB"], "device_estimate", Q + "EnvironmentalSoundReduction", "mean"],

  // Category types, built by their own modules.
  ["sleep", "Sleep", "sleep", "interval", "min", ["h"], "device_estimate", C + "SleepAnalysis", "sum"],
  ["stand.hours", "Stand hours", "activity", "category", "count", ["h"], "device_estimate", C + "AppleStandHour", "sum"],
  ["mindful.min", "Mindful minutes", "mind", "interval", "min", ["min"], "recorded_event", C + "MindfulSession", "sum"],
  ["hr.high_event", "High heart rate notifications", "heart", "category", "count", ["alerts"], "recorded_event", C + "HighHeartRateEvent", "sum"],
  ["hr.low_event", "Low heart rate notifications", "heart", "category", "count", ["alerts"], "recorded_event", C + "LowHeartRateEvent", "sum"],
  ["hr.irregular_event", "Irregular rhythm notifications", "heart", "category", "count", ["alerts"], "recorded_event", C + "IrregularHeartRhythmEvent", "sum"],
  ["audio.event", "Loud environment notifications", "environment", "category", "count", ["alerts"], "recorded_event", C + "AudioExposureEvent", "sum"],
  ["handwashing", "Handwashing", "other", "category", "count", ["times"], "recorded_event", C + "HandwashingEvent", "sum"],
];

/**
 * Which direction is better than your normal, for metrics and day-table columns where the
 * judgement is uncontroversial (PLAN.md 11: a region glows in its family colour when better and
 * amber when worse). Left out where it depends on the person or context: weight, body fat,
 * temperature, breathing rate, sleep timing, heart rate during the day.
 */
const BETTER: Record<string, "higher" | "lower"> = {
  steps: "higher",
  distance: "higher",
  "energy.active": "higher",
  "exercise.min": "higher",
  "stand.min": "higher",
  "stand.hours": "higher",
  "daylight.min": "higher",
  flights: "higher",
  "mindful.min": "higher",
  "hr.resting": "lower",
  "hr.walking": "lower",
  "hr.recovery": "higher",
  "hrv.sdnn": "higher",
  "hrv.night": "higher",
  "hr.sleep": "lower",
  vo2max: "higher",
  spo2: "higher",
  "spo2.night": "higher",
  "walk.speed": "higher",
  "walk.steadiness": "higher",
  "walk.asymmetry": "lower",
  "walk.double_support": "lower",
  "audio.env": "lower",
  "audio.headphone": "lower",
  "sleep.asleep": "higher",
  "sleep.efficiency": "higher",
  "sleep.waso": "lower",
  "sleep.awakenings": "lower",
  "cov.heart": "higher",
  "cov.sleep": "higher",
};

/** The better direction for a metric or day-table column, or undefined when there is no judgement. */
export function betterDirection(id: string): "higher" | "lower" | undefined {
  return BETTER[id];
}

function fromRow(r: Row): MetricDef {
  const [id, label, family, kind, unit, displayUnits, maturity, apple, daily, anchor, note] = r;
  const def: MetricDef = { id, label, family, kind, unit, displayUnits, maturity, appleTypes: [apple], daily, anchor: anchor ?? "mid" };
  if (note) def.accuracyNote = note;
  const better = BETTER[id];
  if (better) def.better = better;
  return def;
}

const DEFS = ROWS.map(fromRow);
const BY_TYPE = new Map<string, MetricDef>();
const BY_ID = new Map<string, MetricDef>();
for (const d of DEFS) {
  BY_ID.set(d.id, d);
  for (const t of d.appleTypes) BY_TYPE.set(t, d);
}

/** Every catalogued metric, in catalogue order. */
export function catalogue(): readonly MetricDef[] {
  return DEFS;
}

export function metricById(id: MetricId): MetricDef | undefined {
  return BY_ID.get(id);
}

/** The catalogued metric for an Apple type, or undefined if this version does not list it. */
export function knownMetricFor(appleType: string): MetricDef | undefined {
  return BY_TYPE.get(appleType);
}

/** True for Apple types this version knows by name (used by import receipts, NOTES.md S17). */
export function isKnownType(appleType: string): boolean {
  return BY_TYPE.has(appleType);
}

/**
 * The metric for any Apple type: the catalogued one, or a generic discrete metric in the unit
 * the export used. Category types that are not catalogued become counted events.
 */
export function metricFor(appleType: string, unitSeen: string): MetricDef {
  const known = BY_TYPE.get(appleType);
  if (known) return known;
  const name = appleType.replace(/^HK(Quantity|Category|Correlation|Data)TypeIdentifier/, "").replace(/^HKDataType/, "");
  const isCategory = appleType.startsWith(C);
  return {
    id: `apple.${name}`,
    label: capitalise(typeLabel(appleType)),
    family: "other",
    kind: isCategory ? "category" : "discrete",
    unit: isCategory ? "count" : "none",
    displayUnits: [unitSeen || "count"],
    maturity: "recorded_event",
    appleTypes: [appleType],
    daily: isCategory ? "sum" : "mean",
    anchor: "mid",
  };
}

function capitalise(s: string): string {
  return s.length === 0 ? s : s[0]!.toUpperCase() + s.slice(1);
}
