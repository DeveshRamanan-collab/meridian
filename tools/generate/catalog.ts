/**
 * The record types and sources of the simulated person, in the order the export writes them.
 */
import type { UnitDim, Units } from "./types";

export interface TypeDef {
  /** Position in file order. */
  i: number;
  /** Short key used by the generator. */
  key: string;
  /** Full Apple identifier. */
  id: string;
  /** Unit in the base unit system, or null for category types. */
  unit: string | null;
  /** Which unit preference rewrites this type, if any. */
  dim: UnitDim | null;
  /** True when no registry knows this type (planted "unknown new type"). */
  unknown: boolean;
}

const Q = "HKQuantityTypeIdentifier";
const C = "HKCategoryTypeIdentifier";

const RAW: [key: string, id: string, unit: string | null, dim?: UnitDim][] = [
  ["height", `${Q}Height`, "cm"],
  ["bodyMass", `${Q}BodyMass`, "kg", "mass"],
  ["bmi", `${Q}BodyMassIndex`, "count"],
  ["bodyFat", `${Q}BodyFatPercentage`, "%"],
  ["leanMass", `${Q}LeanBodyMass`, "kg", "mass"],
  ["heartRate", `${Q}HeartRate`, "count/min"],
  ["spo2", `${Q}OxygenSaturation`, "%"],
  ["bpSys", `${Q}BloodPressureSystolic`, "mmHg"],
  ["bpDia", `${Q}BloodPressureDiastolic`, "mmHg"],
  ["respRate", `${Q}RespiratoryRate`, "count/min"],
  ["steps", `${Q}StepCount`, "count"],
  ["distance", `${Q}DistanceWalkingRunning`, "km", "distance"],
  ["basal", `${Q}BasalEnergyBurned`, "kJ", "energy"],
  ["active", `${Q}ActiveEnergyBurned`, "kJ", "energy"],
  ["flights", `${Q}FlightsClimbed`, "count"],
  ["water", `${Q}DietaryWater`, "mL", "water"],
  ["caffeine", `${Q}DietaryCaffeine`, "mg"],
  ["drinks", `${Q}NumberOfAlcoholicBeverages`, "count"],
  ["exercise", `${Q}AppleExerciseTime`, "min"],
  ["cycling", `${Q}DistanceCycling`, "km", "distance"],
  ["swimDistance", `${Q}DistanceSwimming`, "m"],
  ["swimStrokes", `${Q}SwimmingStrokeCount`, "count"],
  ["restingHr", `${Q}RestingHeartRate`, "count/min"],
  ["vo2max", `${Q}VO2Max`, "mL/min·kg"],
  ["walkingHr", `${Q}WalkingHeartRateAverage`, "count/min"],
  ["envAudio", `${Q}EnvironmentalAudioExposure`, "dBASPL"],
  ["headphoneAudio", `${Q}HeadphoneAudioExposure`, "dBASPL"],
  ["doubleSupport", `${Q}WalkingDoubleSupportPercentage`, "%"],
  ["sixMinuteWalk", `${Q}SixMinuteWalkTestDistance`, "m"],
  ["standTime", `${Q}AppleStandTime`, "min"],
  ["walkingSpeed", `${Q}WalkingSpeed`, "km/hr"],
  ["stepLength", `${Q}WalkingStepLength`, "cm"],
  ["asymmetry", `${Q}WalkingAsymmetryPercentage`, "%"],
  ["stairUp", `${Q}StairAscentSpeed`, "m/s"],
  ["stairDown", `${Q}StairDescentSpeed`, "m/s"],
  ["sleepGoal", "HKDataTypeSleepDurationGoal", "hr"],
  ["steadiness", `${Q}AppleWalkingSteadiness`, "%"],
  ["runStride", `${Q}RunningStrideLength`, "m"],
  ["runOscillation", `${Q}RunningVerticalOscillation`, "cm"],
  ["runContact", `${Q}RunningGroundContactTime`, "ms"],
  ["hrRecovery", `${Q}HeartRateRecoveryOneMinute`, "count/min"],
  ["runPower", `${Q}RunningPower`, "W"],
  ["soundReduction", `${Q}EnvironmentalSoundReduction`, "dBASPL"],
  ["runSpeed", `${Q}RunningSpeed`, "km/hr"],
  ["daylight", `${Q}TimeInDaylight`, "min"],
  ["effort", `${Q}PhysicalEffort`, "kcal/hr·kg"],
  ["wristTemp", `${Q}AppleSleepingWristTemperature`, "degC", "temperature"],
  ["waterTemp", `${Q}WaterTemperature`, "degC", "temperature"],
  ["depth", `${Q}UnderwaterDepth`, "m"],
  ["afib", `${Q}AtrialFibrillationBurden`, "%"],
  ["effortScore", `${Q}WorkoutEffortScore`, "appleEffortScore"],
  ["effortEstimate", `${Q}EstimatedWorkoutEffortScore`, "appleEffortScore"],
  ["hydrationIndex", `${Q}HydrationIndex`, "count"],
  ["sleep", `${C}SleepAnalysis`, null],
  ["standHour", `${C}AppleStandHour`, null],
  ["mindful", `${C}MindfulSession`, null],
  ["highHr", `${C}HighHeartRateEvent`, null],
  ["audioEvent", `${C}AudioExposureEvent`, null],
  ["handwashing", `${C}HandwashingEvent`, null],
  ["fatigue", `${C}Fatigue`, null],
  ["headache", `${C}Headache`, null],
  ["postureReminder", `${C}PostureReminderEvent`, null],
  ["hrv", `${Q}HeartRateVariabilitySDNN`, "ms"],
];

/** Types that no registry knows: the planted "unknown new record types". */
export const UNKNOWN_TYPE_KEYS = ["hydrationIndex", "postureReminder"];
/** The planted unknown element. */
export const UNKNOWN_ELEMENT = "MedicationDoseEvent";

export const TYPES: TypeDef[] = RAW.map(([key, id, unit, dim], i) => ({
  i,
  key,
  id,
  unit,
  dim: dim ?? null,
  unknown: UNKNOWN_TYPE_KEYS.includes(key),
}));

const BY_KEY = new Map(TYPES.map((t) => [t.key, t]));

export function T(key: string): TypeDef {
  const t = BY_KEY.get(key);
  if (!t) throw new Error(`generator: unknown type key ${key}`);
  return t;
}

/** The six cumulative metrics the ground truth resolves, with their type keys. */
export const CUMULATIVE: { name: "steps" | "distance" | "flights" | "activeEnergy" | "exerciseMinutes" | "basalEnergy"; type: TypeDef }[] = [
  { name: "steps", type: T("steps") },
  { name: "distance", type: T("distance") },
  { name: "flights", type: T("flights") },
  { name: "activeEnergy", type: T("active") },
  { name: "exerciseMinutes", type: T("exercise") },
  { name: "basalEnergy", type: T("basal") },
];

/* Unit conversion from the base system. */
const FACTOR: Record<string, number> = {
  kJ: 1,
  kcal: 1 / 4.184,
  km: 1,
  mi: 1 / 1.609344,
  kg: 1,
  lb: 1 / 0.45359237,
  mL: 1,
  fl_oz_us: 1 / 29.5735295625,
};

/** Converts a value in the base unit of `dim` to the unit chosen in `units`. */
export function convert(dim: UnitDim, units: Units, base: number): number {
  const u = units[dim];
  if (dim === "temperature") return u === "degF" ? base * 1.8 + 32 : base;
  return base * FACTOR[u]!;
}

/* Source names. The Watch name carries a typographic apostrophe and a no-break space. */
export const NAME_WATCH = "Alex’s Apple Watch";
export const NAME_PHONE = "Alex’s iPhone";
export const NAME_STEPS_APP = "Pace Counter";
export const NAME_SLEEP_APP = "Slumber Log";
export const NAME_SCALE = "Fitline Scale";
export const NAME_BOTTLE = "Sip & Track";
export const NAME_RUN_APP = "Stridewell";
export const NAME_CUFF = "Cuff";
export const NAME_HEALTH = "Health";
export const NAME_SETTINGS = "Settings";
export const NAME_LAB = "Harbour Pathology";

/** One source as it writes records during one period (name, version and device string are fixed). */
export interface Src {
  /** Index in the world's source list. */
  i: number;
  name: string;
  /** 0 Watch, 1 iPhone, 2 anything else. */
  cls: 0 | 1 | 2;
  version: string;
  /** The device string after the memory address, or null when the source writes no device. */
  deviceTail: string | null;
  /** Which physical device the memory address belongs to. */
  deviceId: number;
  hardware: string;
  /** First instant (UTC seconds) at which records are created with this version and device. */
  from: number;
}
