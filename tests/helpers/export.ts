/**
 * Small hand-written Apple Health exports for store and import tests. Every value is invented;
 * the shapes follow docs/apple-export-format.md. For realistic volumes use tools/generate.
 */
import { formatAppleDate } from "@/util/tz";

export interface RecSpec {
  type: string;
  source?: string;
  version?: string;
  device?: string | null;
  unit?: string | null;
  /** UTC seconds. */
  start: number;
  end?: number;
  creation?: number | null;
  value?: number | string | null;
  meta?: [string, string][];
  beats?: { bpm: number; time: string }[];
}

export interface WorkoutSpec {
  activity: string;
  start: number;
  end: number;
  source?: string;
  /** Extra metadata entries (HKIndoorWorkout=0 is always written). */
  meta?: [string, string][];
  /** Extra child elements as raw XML lines (statistics, events, routes). */
  children?: string[];
}

export const WATCH = "Alex’s Example Watch";
export const PHONE = "Alex’s Example Phone";

export const deviceText = (address: string, name = "Apple Watch") =>
  `&lt;&lt;HKDevice: 0x${address}&gt;, name:${name}, manufacturer:Apple Inc., model:Watch, hardware:Watch7,1, software:11.1, creation date:2025-01-01 00:00:00 +0000&gt;`;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/'/g, "&apos;");

export function recordXml(r: RecSpec, offsetSec = 11 * 3600, address = "a1b2c3"): string {
  const end = r.end ?? r.start;
  const creation = r.creation === undefined ? end + 30 : r.creation;
  let s = ` <Record type="${r.type}" sourceName="${esc(r.source ?? WATCH)}" sourceVersion="${r.version ?? "11.1"}"`;
  if (r.device !== null) s += ` device="${r.device ?? deviceText(address)}"`;
  if (r.unit !== null && r.unit !== undefined) s += ` unit="${r.unit}"`;
  if (creation !== null) s += ` creationDate="${formatAppleDate(creation, offsetSec)}"`;
  s += ` startDate="${formatAppleDate(r.start, offsetSec)}" endDate="${formatAppleDate(end, offsetSec)}"`;
  if (r.value !== null && r.value !== undefined) s += ` value="${esc(String(r.value))}"`;
  const kids: string[] = [];
  for (const [k, v] of r.meta ?? []) kids.push(`  <MetadataEntry key="${esc(k)}" value="${esc(v)}"/>`);
  if (r.beats) {
    kids.push("  <HeartRateVariabilityMetadataList>");
    for (const b of r.beats) kids.push(`   <InstantaneousBeatsPerMinute bpm="${b.bpm}" time="${b.time}"/>`);
    kids.push("  </HeartRateVariabilityMetadataList>");
  }
  return kids.length ? `${s}>\n${kids.join("\n")}\n </Record>\n` : `${s}/>\n`;
}

export function workoutXml(w: WorkoutSpec, offsetSec = 11 * 3600): string {
  const dur = ((w.end - w.start) / 60).toFixed(2);
  return (
    ` <Workout workoutActivityType="HKWorkoutActivityType${w.activity}" duration="${dur}" durationUnit="min" sourceName="${esc(w.source ?? WATCH)}" sourceVersion="11.1" creationDate="${formatAppleDate(w.end + 60, offsetSec)}" startDate="${formatAppleDate(w.start, offsetSec)}" endDate="${formatAppleDate(w.end, offsetSec)}">\n` +
    `  <MetadataEntry key="HKIndoorWorkout" value="0"/>\n` +
    (w.meta ?? []).map(([k, v]) => `  <MetadataEntry key="${esc(k)}" value="${esc(v)}"/>\n`).join("") +
    (w.children ?? []).map((c) => `  ${c}\n`).join("") +
    ` </Workout>\n`
  );
}

export interface ExportSpec {
  exportDate: number;
  /** Offset written on every date (NOTES.md E1). Default +11:00. */
  offsetSec?: number;
  records: RecSpec[];
  workouts?: WorkoutSpec[];
  /** Other top-level elements as raw XML lines (ActivitySummary, Correlation). */
  elements?: string[];
  /** Leave off `</HealthData>`. */
  truncate?: boolean;
  /** Device memory address for this export (it varies between exports, NOTES.md E2). */
  address?: string;
}

const PROLOG = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE HealthData [
<!-- HealthKit Export Version: 17 -->
<!ELEMENT HealthData (ExportDate,Me,(Record|Correlation|Workout|ActivitySummary|ClinicalRecord|Audiogram|VisionPrescription)*)>
]>
`;

export function exportXml(spec: ExportSpec): string {
  const off = spec.offsetSec ?? 11 * 3600;
  let body = "";
  for (const r of spec.records) body += recordXml(r, off, spec.address);
  for (const w of spec.workouts ?? []) body += workoutXml(w, off);
  for (const e of spec.elements ?? []) body += ` ${e}\n`;
  const text =
    PROLOG +
    `<HealthData locale="en_AU">\n <ExportDate value="${formatAppleDate(spec.exportDate, off)}"/>\n` +
    ` <Me HKCharacteristicTypeIdentifierDateOfBirth="1990-01-01" HKCharacteristicTypeIdentifierBiologicalSex="HKBiologicalSexNotSet"/>\n` +
    body;
  return spec.truncate ? text : text + "</HealthData>\n";
}

export const utc = (iso: string) => Date.parse(iso) / 1000;

export const HR = "HKQuantityTypeIdentifierHeartRate";
export const STEPS = "HKQuantityTypeIdentifierStepCount";
export const SLEEP = "HKCategoryTypeIdentifierSleepAnalysis";
export const MASS = "HKQuantityTypeIdentifierBodyMass";
export const ENERGY = "HKQuantityTypeIdentifierActiveEnergyBurned";

/** A deterministic week of invented records, `perDay` heart-rate samples a day plus steps and a night. */
export function week(startIso: string, days = 7, perDay = 24): RecSpec[] {
  const t0 = utc(startIso);
  const out: RecSpec[] = [];
  for (let d = 0; d < days; d++) {
    const day = t0 + d * 86400;
    for (let k = 0; k < perDay; k++) {
      out.push({ type: HR, unit: "count/min", start: day + k * 3600, value: 55 + ((d * 7 + k * 3) % 30), meta: [["HKMetadataKeyHeartRateMotionContext", "1"]] });
    }
    for (let k = 0; k < 6; k++) {
      out.push({ type: STEPS, unit: "count", source: PHONE, device: null, start: day + 8 * 3600 + k * 1800, end: day + 8 * 3600 + k * 1800 + 600, value: 300 + d * 11 + k });
    }
    out.push({ type: SLEEP, start: day - 3 * 3600, end: day + 4 * 3600, value: "HKCategoryValueSleepAnalysisAsleepCore", meta: [["HKTimeZone", "Australia/Sydney"]], unit: null });
  }
  return out;
}
