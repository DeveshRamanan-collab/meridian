/**
 * The fact definitions and display rounding (PLAN.md 20.1). One table decides which weekly facts
 * exist, how each is rounded for display and what counts as a meaningful change; the real core
 * (src/evidence/facts.ts), the mock core (src/contracts/mock/facts.ts) and the validator all read
 * it, so the same day table gives the same facts in both.
 */
import type { CanonicalUnit, Maturity } from "../contracts/types";
import { fixed, formatClock, formatDuration, groupThousands, signed } from "../util/format";

export type Fmt = "duration" | "clock" | "pct" | "frac" | "int" | "dec1" | "temp" | "rating" | "km" | "ml";

export interface WeekFactDef {
  column: string;
  label: string;
  kind: Maturity;
  unit: CanonicalUnit;
  fmt: Fmt;
  floor: number;
  nightly: boolean;
  total?: boolean;
  minN: number;
  /** Phrases for the headline and card titles. */
  up: string;
  down: string;
  unitWord: string;
}

export const WEEK_FACTS: WeekFactDef[] = [
  { column: "sleep.asleep", label: "Time asleep", kind: "device_estimate", unit: "min", fmt: "duration", floor: 30, nightly: true, minN: 3, up: "nights were longer", down: "nights were shorter", unitWord: "" },
  { column: "sleep.onset", label: "Sleep onset", kind: "device_estimate", unit: "clock", fmt: "clock", floor: 25, nightly: true, minN: 3, up: "sleep shifted later", down: "sleep shifted earlier", unitWord: "" },
  { column: "sleep.wake", label: "Wake time", kind: "device_estimate", unit: "clock", fmt: "clock", floor: 25, nightly: true, minN: 3, up: "you woke later", down: "you woke earlier", unitWord: "" },
  { column: "sleep.efficiency", label: "Sleep efficiency", kind: "calculated", unit: "none", fmt: "frac", floor: 0.03, nightly: true, minN: 3, up: "sleep efficiency rose", down: "sleep efficiency fell", unitWord: "" },
  { column: "hrv.night", label: "Overnight HRV", kind: "device_estimate", unit: "ms", fmt: "int", floor: 8, nightly: true, minN: 3, up: "overnight HRV was higher", down: "overnight HRV was lower", unitWord: " ms" },
  { column: "resp.night", label: "Overnight respiratory rate", kind: "device_estimate", unit: "count/min", fmt: "dec1", floor: 0.6, nightly: true, minN: 3, up: "breathing rate at night rose", down: "breathing rate at night fell", unitWord: " breaths a minute" },
  { column: "temp.wrist", label: "Sleeping wrist temperature", kind: "device_estimate", unit: "degC", fmt: "temp", floor: 0.3, nightly: true, minN: 3, up: "wrist temperature ran warmer", down: "wrist temperature ran cooler", unitWord: " °C" },
  { column: "hr.resting", label: "Resting heart rate", kind: "device_estimate", unit: "count/min", fmt: "int", floor: 2, nightly: false, minN: 3, up: "resting heart rate was higher", down: "resting heart rate was lower", unitWord: " bpm" },
  { column: "hr.walking", label: "Walking heart rate", kind: "device_estimate", unit: "count/min", fmt: "int", floor: 4, nightly: false, minN: 3, up: "walking heart rate was higher", down: "walking heart rate was lower", unitWord: " bpm" },
  { column: "steps", label: "Daily steps", kind: "recorded_event", unit: "count", fmt: "int", floor: 2500, nightly: false, minN: 3, up: "you walked more", down: "you walked less", unitWord: " steps" },
  { column: "distance", label: "Walking and running distance", kind: "device_estimate", unit: "m", fmt: "km", floor: 2000, nightly: false, minN: 3, up: "you covered more distance", down: "you covered less distance", unitWord: "" },
  { column: "exercise.min", label: "Exercise minutes", kind: "device_estimate", unit: "min", fmt: "int", floor: 15, nightly: false, minN: 3, up: "exercise minutes rose", down: "exercise minutes fell", unitWord: " minutes" },
  { column: "energy.active", label: "Active energy", kind: "device_estimate", unit: "kcal", fmt: "int", floor: 180, nightly: false, minN: 3, up: "active energy rose", down: "active energy fell", unitWord: " kcal" },
  { column: "daylight.min", label: "Time in daylight", kind: "device_estimate", unit: "min", fmt: "int", floor: 30, nightly: false, minN: 3, up: "you spent more time in daylight", down: "you spent less time in daylight", unitWord: " minutes" },
  { column: "log.fog", label: "Afternoon fog", kind: "recorded_event", unit: "score", fmt: "rating", floor: 1.5, nightly: false, minN: 3, up: "afternoon fog was higher", down: "afternoon fog was lower", unitWord: " out of ten" },
  { column: "log.energy", label: "Energy rating", kind: "recorded_event", unit: "score", fmt: "rating", floor: 1.5, nightly: false, minN: 3, up: "energy ratings rose", down: "energy ratings fell", unitWord: " out of ten" },
  { column: "weight", label: "Weight", kind: "recorded_event", unit: "kg", fmt: "dec1", floor: 0.8, nightly: false, minN: 2, up: "weight was higher", down: "weight was lower", unitWord: " kg" },
  { column: "bodyfat", label: "Body fat", kind: "device_estimate", unit: "%", fmt: "dec1", floor: 1, nightly: false, minN: 2, up: "body fat read higher", down: "body fat read lower", unitWord: "%" },
  { column: "vo2max", label: "Cardio fitness (VO2 max)", kind: "device_estimate", unit: "mL/(kg·min)", fmt: "dec1", floor: 2, nightly: false, minN: 1, up: "cardio fitness rose", down: "cardio fitness fell", unitWord: "" },
  { column: "spo2", label: "Blood oxygen", kind: "device_estimate", unit: "%", fmt: "dec1", floor: 1.5, nightly: false, minN: 3, up: "blood oxygen read higher", down: "blood oxygen read lower", unitWord: "%" },
  { column: "water", label: "Water", kind: "recorded_event", unit: "mL", fmt: "ml", floor: 700, nightly: false, minN: 3, up: "you drank more water", down: "you drank less water", unitWord: "" },
  { column: "workout.count", label: "Workouts", kind: "exact_arithmetic", unit: "count", fmt: "int", floor: 3, nightly: false, total: true, minN: 0, up: "training rose", down: "training dropped", unitWord: "" },
];

export const WEEK_FACT_BY_COLUMN = new Map(WEEK_FACTS.map((d) => [d.column, d]));

/** Day facts: one per column per date, where the value exists. */
export const DAY_FACT_COLUMNS = ["sleep.asleep", "sleep.onset", "sleep.wake", "sleep.efficiency", "hrv.night", "hr.resting", "steps", "exercise.min", "energy.active", "log.fog", "log.energy", "workout.count"];

/** Headline-eligible week facts, most interesting first. */
export const HEADLINE_COLUMNS = ["sleep.onset", "sleep.asleep", "log.fog", "hr.resting", "hrv.night", "steps", "exercise.min", "workout.count", "log.energy", "temp.wrist", "weight", "daylight.min"];

export const SHORT_NIGHT_MIN = 390;
export const ASSOC_DAYS = 120;
export const THIN = 0.6;

export function format(fmt: Fmt, v: number): string {
  switch (fmt) {
    case "duration":
      return formatDuration(v);
    case "clock":
      return formatClock(v);
    case "pct":
      return `${Math.round(v)}%`;
    case "frac":
      return `${Math.round(v * 100)}%`;
    case "int":
      return groupThousands(v);
    case "dec1":
      return fixed(v, 1);
    case "temp":
      // Apple records the sleeping wrist temperature itself (about 35 to 36 °C), not a deviation, so a value has no sign.
      return fixed(v, 2);
    case "rating": {
      const r = Math.round(v * 2) / 2;
      return Number.isInteger(r) ? String(r) : fixed(r, 1);
    }
    case "km":
      return `${fixed(v / 1000, 1)} km`;
    case "ml":
      return `${groupThousands(v)} mL`;
  }
}

/**
 * A value as its written form shows it, as a number (minutes, a fraction, metres): the rounding
 * `format` applies, so a change can be worked out from the two numbers a reader sees (NOTES V15).
 */
export function shown(fmt: Fmt, v: number): number {
  switch (fmt) {
    case "duration":
      return Math.sign(v) * Math.round(Math.abs(v));
    case "clock":
    case "pct":
    case "int":
    case "ml":
      return Math.round(v);
    case "frac":
      return Math.round(v * 100) / 100;
    case "dec1":
      return Math.sign(v) * Number(Math.abs(v).toFixed(1));
    case "temp":
      return Math.sign(v) * Number(Math.abs(v).toFixed(2));
    case "rating":
      return Math.round(v * 2) / 2;
    case "km":
      return Math.sign(v) * Number((Math.abs(v) / 1000).toFixed(1)) * 1000;
  }
}

/** The written week value minus the written usual value, free of floating-point residue. */
export function shownChange(fmt: Fmt, value: number, baseline: number): number {
  return Math.round((shown(fmt, value) - shown(fmt, baseline)) * 1e6) / 1e6;
}

export function formatDelta(fmt: Fmt, d: number): string {
  if (fmt === "duration" || fmt === "clock") return signed(formatDuration(d), Math.round(d));
  if (fmt === "pct") return signed(`${Math.abs(Math.round(d))} points`, Math.round(d));
  if (fmt === "frac") return signed(`${Math.abs(Math.round(d * 100))} points`, Math.round(d * 100));
  if (fmt === "temp") return signed(fixed(Math.abs(d), 2), Math.round(d * 100) === 0 ? 0 : d);
  const s = format(fmt, Math.abs(d));
  return signed(s, Number(s.replace(/[^\d.]/g, "")) === 0 ? 0 : d);
}
