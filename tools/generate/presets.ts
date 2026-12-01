/**
 * Named worlds and their export schedules. See docs/synthetic-data.md for what each plants.
 * Day numbers are offsets from the world's first day; clocks are Sydney wall-clock times.
 */
import type { SnapshotSpec, WeekShift, WorldOptionsInput } from "./types";

export interface Preset {
  name: PresetName;
  description: string;
  options: WorldOptionsInput;
  snapshots: SnapshotSpec[];
}

export const PRESET_NAMES = ["tiny", "bad-input", "fortnight", "two-exports", "dst", "patterns", "null", "ai-eval", "year", "decade"] as const;
export type PresetName = (typeof PRESET_NAMES)[number];

const ALL_PATTERNS = {
  rhrChange: { day: 120, delta: 4 },
  alcoholHrv: { effect: -6 },
  lag2: { slope: 4 },
  reversal: { periodDays: 28, withinSlope: -3, betweenSteps: 2500, betweenHr: 4 },
  recordingBias: { pBad: 0.9, pGood: 0.35 },
  fog: { pShort: 0.75, pLong: 0.12 },
};

const NO_PATTERNS = { rhrChange: null, alcoholHrv: null, lag2: null, reversal: null, recordingBias: null, fog: null };

/**
 * The AI evaluation set's planted weeks (PLAN.md 28.4), by the week's Monday (days from 5 Jan
 * 2026). Each metric comes back at most every fifth week, so a baseline window (four weeks)
 * holds at most one planted week of it. `late` 6 leaves one usual night (a contrary example
 * exists); `late` 7 leaves none. `off` 2 or 3 is a thinly recorded week; 4 or more makes the
 * week's sleep unreliable. The preset has no third-party sleep app, so a night without the watch
 * has no sleep record at all.
 */
const AI_EVAL_WEEKS: WeekShift[] = [
  { day: 35, kind: "steps", amount: 5000 },
  { day: 42, kind: "rhr", amount: 5 },
  { day: 49, kind: "late", amount: 6 },
  { day: 56, kind: "off", amount: 2 },
  { day: 63, kind: "hrv", amount: -15 },
  { day: 70, kind: "steps", amount: -4500 },
  { day: 77, kind: "rhr", amount: -5 },
  { day: 84, kind: "late", amount: 7 },
  { day: 91, kind: "off", amount: 5 },
  { day: 98, kind: "hrv", amount: 15 },
  { day: 105, kind: "steps", amount: 5000 },
  { day: 105, kind: "rhr", amount: 5 },
  { day: 112, kind: "late", amount: 5 },
  { day: 119, kind: "off", amount: 3 },
  { day: 126, kind: "steps", amount: -4500 },
  { day: 133, kind: "rhr", amount: 6 },
  { day: 140, kind: "hrv", amount: -15 },
  { day: 140, kind: "off", amount: 2 },
  { day: 147, kind: "late", amount: 6 },
  { day: 154, kind: "steps", amount: 5500 },
  { day: 161, kind: "rhr", amount: -5 },
  { day: 168, kind: "off", amount: 4 },
];

const TINY_OPTIONS: WorldOptionsInput = {
  startDate: "2026-06-01",
  density: 0.05,
  content: { ecgs: 1, unknownTypes: true, duplicates: 3, clinical: false, audiogram: false },
  time: { midnightRecords: [1] },
  events: { lateSync: [{ day: 1, fromHour: 7, toHour: 11, syncDay: 2, syncHour: 9 }] },
};

function presets(seed: number): Record<PresetName, Omit<Preset, "name">> {
  return {
    tiny: {
      description: "3 days in winter at low density (about 0.6 MB of XML), two exports a day apart; for unit tests.",
      options: { ...TINY_OPTIONS, seed },
      snapshots: [
        { label: "day-2", day: 1, clock: "21:15:00" },
        { label: "day-3", day: 2, clock: "20:40:00", previous: 0 },
      ],
    },
    "bad-input": {
      description: "The tiny world, exported with planted damage: malformed elements, a truncated XML, a corrupted zip and a truncated zip.",
      options: { ...TINY_OPTIONS, seed },
      snapshots: [
        { label: "malformed", day: 2, clock: "20:40:00", malformed: 2 },
        { label: "truncated-xml", day: 2, clock: "20:40:00", truncateXml: 0.6 },
        { label: "corrupt-zip", day: 2, clock: "20:40:00", zipCorrupt: true },
        { label: "truncated-zip", day: 2, clock: "20:40:00", zipTruncate: 0.5 },
      ],
    },
    fortnight: {
      description: "14 days at full density across the April 2026 end of daylight saving, with a trip to Auckland and every time case.",
      options: {
        seed,
        startDate: "2026-03-23",
        density: 1,
        content: { ecgs: 2, unknownTypes: true, duplicates: 3 },
        time: {
          trip: { zone: "Pacific/Auckland", departDay: 5, returnDay: 9, flightHours: 3 },
          lateNights: [3],
          napAfterMidnight: 2,
          midnightRecords: [1],
          watchOffNights: [11],
        },
      },
      snapshots: [{ label: "fortnight", day: 13, clock: "21:05:00" }],
    },
    "two-exports": {
      description:
        "8 weeks of history, then exports a week apart with every reconciliation case planted: late Watch syncs, two corrected nights, a corrected weight, a removed source, kJ to kcal, a software update, a new Watch with an overlap, the offset change at the October 2026 start of daylight saving, and an iPhone rename.",
      options: {
        seed,
        startDate: "2026-08-03",
        density: 0.5,
        content: { ecgs: 3, unknownTypes: true, duplicates: 3 },
        time: { lateNights: [12], napAfterMidnight: 30, midnightRecords: [20], watchOffNights: [25] },
        events: {
          lateSync: [
            { day: 54, fromHour: 6, toHour: 14, syncDay: 57, syncHour: 8.25 },
            { day: 61, fromHour: 15, toHour: 19, syncDay: 64, syncHour: 7.5 },
          ],
          sleepCorrections: [
            { day: 50, kind: "stage", atDay: 58 },
            { day: 52, kind: "times", atDay: 59 },
          ],
          weightCorrection: { day: 49, atDay: 60, wrongByKg: 2.4 },
          removeSource: { source: "steps-app", fromDay: 40, toDay: 47, atDay: 58 },
          softwareUpdates: [{ device: "watch", day: 57 }],
          deviceChange: { day: 59, overlapDays: 2 },
          rename: { device: "phone", to: "Alex’s iPhone 17 Pro", atDay: 66 },
        },
      },
      snapshots: [
        { label: "week-8", day: 55, clock: "19:30:00" },
        { label: "week-9", day: 62, clock: "19:30:00", previous: 0, units: { energy: "kcal" } },
        { label: "week-10", day: 69, clock: "19:30:00", previous: 1, units: { energy: "kcal" } },
      ],
    },
    dst: {
      description:
        "1 April to 7 October 2026 with data only on 1 to 13 April and 25 September to 7 October: both Sydney daylight-saving changes, a trip to Tokyo, a winter and a summer export.",
      options: {
        seed,
        startDate: "2026-04-01",
        density: 0.05,
        content: { ecgs: 1 },
        time: {
          dataDays: [
            [0, 12],
            [177, 189],
          ],
          trip: { zone: "Asia/Tokyo", departDay: 178, returnDay: 182, flightHours: 9.5 },
          napAfterMidnight: 7,
          midnightRecords: [4, 186],
          lateNights: [5],
        },
      },
      snapshots: [
        { label: "winter", day: 10, clock: "08:10:00" },
        { label: "summer", day: 189, clock: "20:00:00", previous: 0 },
      ],
    },
    patterns: {
      description: "220 days at low density with every planted pattern (change point, alcohol and HRV, lag-2, reversal, recording bias, fog).",
      options: { seed, startDate: "2026-01-05", density: 0.05, content: { ecgs: 0, clinical: false }, patterns: ALL_PATTERNS },
      snapshots: [{ label: "patterns", day: 219, clock: "21:00:00" }],
    },
    null: {
      description: "The patterns world with every planted pattern switched off: statistics tests must find nothing.",
      options: { seed, startDate: "2026-01-05", density: 0.05, content: { ecgs: 0, clinical: false }, patterns: NO_PATTERNS },
      snapshots: [{ label: "null", day: 219, clock: "21:00:00" }],
    },
    "ai-eval": {
      description:
        "The AI evaluation set (PLAN.md 28.4): 182 days at low density whose weeks 5 to 24 each have planted findings (steps, resting heart rate, HRV, late nights, nights without the watch), with the fog and alcohol associations.",
      options: {
        seed,
        startDate: "2026-01-05",
        density: 0.05,
        content: { ecgs: 0, clinical: false, sleepApp: false },
        patterns: { ...NO_PATTERNS, alcoholHrv: ALL_PATTERNS.alcoholHrv, fog: ALL_PATTERNS.fog, weekShifts: AI_EVAL_WEEKS },
      },
      snapshots: [{ label: "ai-eval", day: 175, clock: "21:00:00" }],
    },
    year: {
      description: "365 days at full density (about 2,100 records a day, roughly 400 MB of XML).",
      options: { seed, startDate: "2025-12-01", density: 1 },
      snapshots: [{ label: "year", day: 364, clock: "21:30:00" }],
    },
    decade: {
      description: "3,650 days at full density (several GB), grouped by type inside 28-day chunks and streamed.",
      options: { seed, startDate: "2016-12-05", density: 1 },
      snapshots: [{ label: "decade", day: 3649, clock: "21:30:00", order: "chunked" }],
    },
  };
}

export function getPreset(name: string, seed = 1): Preset {
  const all = presets(seed);
  const p = all[name as PresetName];
  if (!p) throw new Error(`generator: unknown preset "${name}" (known: ${PRESET_NAMES.join(", ")})`);
  return { name: name as PresetName, ...p };
}
