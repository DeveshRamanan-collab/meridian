/**
 * Hand-made history for the planner's history and forecast tests: nights, workouts, day-table
 * columns and ratings written night by night, so a test knows exactly which past nights are like
 * a plan and what followed them. Invented values only.
 */
import type { DayTable, LogEntry, PlanBlock, SleepSession, WorkoutSummary } from "@/contracts";
import { planData, type PlanData } from "@/planner/history";
import { mondayOf } from "@/planner/time";
import { civilFromDays, isoDate, localToUtc } from "@/util/tz";

export const ZONE = "Australia/Sydney";
/** 8 to 14 March 2027: no daylight-saving change. */
export const WEEK = "2027-W10";
export const MONDAY = mondayOf(WEEK)!;
/** The export came on Saturday 6 March, so Friday is the last complete day. */
export const LAST_DAY = MONDAY - 3;

export const at = (day: number, minute: number) => {
  const c = civilFromDays(day);
  return localToUtc(ZONE, c.year, c.month, c.day, 0, 0) + minute * 60;
};

/** A seeded generator of numbers in [0, 1). */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface FixtureNight {
  /** Lights-out, minutes from midnight at the start of the evening. */
  bed: number;
  /** Out of bed, minutes from midnight on the wake day. */
  wake: number;
  /** A workout the day before: start (minutes from that day's midnight) and length. */
  workout?: { start: number; min: number };
  /** Outcomes on the wake day, by column id ("sleep.asleep", "log.fog", ...). */
  outcomes?: Record<string, number>;
}

/** History from nights by wake day. */
export function fixtureData(nights: Map<number, FixtureNight>, o: { lastDay?: number; key?: string } = {}): PlanData {
  const lastDay = o.lastDay ?? LAST_DAY;
  const sessions: SleepSession[] = [];
  const workouts: WorkoutSummary[] = [];
  const ratings: LogEntry[] = [];
  const days = [...nights.keys()].sort((a, b) => a - b);
  const first = (days[0] ?? lastDay) - 1;
  const dates: string[] = [];
  for (let d = first; d <= lastDay; d++) dates.push(isoDate(d));
  const columns: Record<string, Float64Array> = {};
  const col = (id: string) => (columns[id] ??= new Float64Array(dates.length).fill(NaN));
  for (const d of days) {
    const n = nights.get(d)!;
    const start = at(d - 1, n.bed);
    const end = at(d, n.wake);
    sessions.push({ id: `s${d}`, date: isoDate(d), kind: "main", start, end, inBedMin: null, asleepMin: null, stagesMin: {}, awakenings: 0, wasoMin: null, efficiency: null, onsetClock: null, wakeClock: null, primarySource: "w", intervals: [] });
    if (n.workout) {
      const ws = at(d - 1, n.workout.start);
      workouts.push({ id: `w${d}`, activity: "running", label: "Run", start: ws, end: ws + n.workout.min * 60, durationMin: n.workout.min, energyKcal: null, distanceM: null, avgHr: null, maxHr: null, effort: null, indoor: null, hasRoute: false, source: "w" });
    }
    for (const [id, v] of Object.entries(n.outcomes ?? {})) {
      if (id.startsWith("log.")) {
        const t = at(d, 15 * 60);
        ratings.push({ id: `r${d}${id}`, version: 1, kind: "rating", key: id.slice(4), value: v, recordedAt: t, refersTo: { start: t, end: t }, lane: "app" });
      } else col(id)[d - first] = v;
    }
  }
  const table: DayTable = {
    snapshot: "snap",
    dates,
    columns,
    info: Object.keys(columns).map((id) => ({ id, label: id === "sleep.asleep" ? "Time asleep" : id, unit: id === "sleep.asleep" ? "min" : "none", family: "sleep", maturity: "device_estimate" })),
  };
  return planData({ snapshot: "snap", zone: ZONE, lastDay, sessions, workouts, days: table, ratings, key: o.key ?? "k" });
}

export const block = (id: string, kind: PlanBlock["kind"], start: number, end: number): PlanBlock => ({ id, kind, start, end, locked: false, source: "you" });
/** A planned night that ends on plan day `i` (0 = Monday morning), lights-out `bed` minutes from the evening's midnight. */
export const night = (i: number, bed: number, wake: number, id = `n${i}`) => block(id, "sleep", (i - 1) * 1440 + bed, i * 1440 + wake);
