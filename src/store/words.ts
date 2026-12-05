/** Plain wording for import receipts: type names and dates as a person reads them. */

import { civilFromDays, localDayOf } from "../util/tz";

const PREFIXES = [
  "HKQuantityTypeIdentifier",
  "HKCategoryTypeIdentifier",
  "HKCorrelationTypeIdentifier",
  "HKDataTypeIdentifier",
  "HKDataType",
  "HKWorkoutActivityType",
];

const NAMES: Record<string, string> = {
  HKQuantityTypeIdentifierHeartRateVariabilitySDNN: "heart rate variability",
  HKQuantityTypeIdentifierStepCount: "step",
  HKCategoryTypeIdentifierSleepAnalysis: "sleep",
  HKQuantityTypeIdentifierOxygenSaturation: "blood oxygen",
  HKQuantityTypeIdentifierVO2Max: "VO2 max",
  HKQuantityTypeIdentifierAppleSleepingWristTemperature: "wrist temperature",
  HKQuantityTypeIdentifierDistanceWalkingRunning: "walking and running distance",
};

/** "HKQuantityTypeIdentifierRestingHeartRate" → "resting heart rate". */
export function typeLabel(type: string): string {
  const known = NAMES[type];
  if (known) return known;
  if (type.startsWith("HKWorkoutActivityType")) return `${typeLabel(type.slice(21))} workout`;
  let s = type;
  for (const p of PREFIXES) if (s.startsWith(p)) s = s.slice(p.length);
  s = s.replace(/^Apple/, "");
  const words = s
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(" ")
    .filter(Boolean)
    .map((w) => (/^[A-Z][a-z]+$/.test(w) ? w.toLowerCase() : w));
  return words.join(" ") || type;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function dayText(day: number, withYear: boolean): string {
  const c = civilFromDays(day);
  return `${c.day} ${MONTHS[c.month - 1]}${withYear ? ` ${c.year}` : ""}`;
}

/** "12 Nov 2026" or "3 Nov to 9 Nov 2026", in the display zone. */
export function rangeText(zone: string, start: number, end: number): string {
  const a = localDayOf(zone, start);
  const b = localDayOf(zone, Math.max(start, end - 1));
  if (a === b) return dayText(a, true);
  const ya = civilFromDays(a).year;
  const yb = civilFromDays(b).year;
  return `${dayText(a, ya !== yb)} to ${dayText(b, true)}`;
}

export function count(n: number): string {
  return n.toLocaleString("en-AU");
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return n === 1 ? one : many;
}
