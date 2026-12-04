/**
 * Features of a day for routine archetypes (A44) and "reverse the question" (A75): any day-table
 * column, plus three worked out here because the day table does not hold them.
 *
 * - `bedtime`: the sleep onset of the night that starts that evening. The day table dates a night
 *   by the morning it ends (NOTES.md D7), so a day's own bedtime is the next row's onset, in
 *   minutes from the day's midnight (23:30 is 1410, 01:00 the next morning is 1500).
 * - `workout.start` and `workout.end`: the wall-clock start of the day's first workout and end of
 *   its last, in minutes from the day's midnight (a workout ending after midnight runs past 1440).
 *   They need the workout list in the engine's context, and are missing on days without a workout.
 *
 * Night columns keep the engine's rule: a night recorded less than WELL_RECORDED reads as missing.
 */
import type { CanonicalUnit } from "../contracts/types";
import { localDayOf, utcToLocal } from "../util/tz";
import { engineError, isNightly, type EngineData } from "./data";

export type DayFeatureKind = "level" | "clock" | "event_clock";

export interface DayFeature {
  id: string;
  label: string;
  unit: CanonicalUnit;
  /** level: an amount; clock: a time of day every recorded day has; event_clock: the time of something only some days have. */
  kind: DayFeatureKind;
  value: (day: number) => number;
}

export const DERIVED_FEATURES = ["bedtime", "workout.start", "workout.end"] as const;

const DERIVED_LABELS: Record<(typeof DERIVED_FEATURES)[number], string> = {
  bedtime: "Bedtime",
  "workout.start": "First workout start",
  "workout.end": "Last workout end",
};

/** Workout start and end clocks by local day, cached per EngineData. */
const workoutCache = new WeakMap<EngineData, Map<number, { start: number; end: number }>>();

function workoutClocks(d: EngineData): Map<number, { start: number; end: number }> {
  let m = workoutCache.get(d);
  if (m) return m;
  m = new Map();
  for (const w of d.workouts ?? []) {
    const day = localDayOf(d.zone, w.start);
    const s = utcToLocal(d.zone, w.start);
    const e = utcToLocal(d.zone, w.end);
    const start = s.secondOfDay / 60;
    const end = e.secondOfDay / 60 + 1440 * (e.dayNumber - day);
    const have = m.get(day);
    if (!have) m.set(day, { start, end });
    else m.set(day, { start: Math.min(have.start, start), end: Math.max(have.end, end) });
  }
  workoutCache.set(d, m);
  return m;
}

/** Whether the frame (and context) can give this feature. */
export function hasFeature(d: EngineData, id: string): boolean {
  if (id === "bedtime") return d.has("sleep.onset");
  if (id === "workout.start" || id === "workout.end") return d.workouts !== undefined;
  return d.has(id);
}

/** A feature by id; throws invalid_query for one the frame cannot give. */
export function dayFeature(d: EngineData, id: string, key = "features"): DayFeature {
  if (!hasFeature(d, id)) {
    if (id === "workout.start" || id === "workout.end") throw engineError("invalid_query", `The engine was not given the workout list, so ${id} (parameter ${key}) is not available.`);
    throw engineError("invalid_query", `Unknown day feature ${id} (parameter ${key}); it must be a day-table column, bedtime, workout.start or workout.end.`);
  }
  if (id === "bedtime") {
    const onset = d.series("sleep.onset");
    return { id, label: DERIVED_LABELS.bedtime, unit: "clock", kind: "clock", value: (day) => onset(day + 1) };
  }
  if (id === "workout.start" || id === "workout.end") {
    const clocks = workoutClocks(d);
    // only days the frame knows had (or had no) workouts; NaN outside the recorded days
    const field = id === "workout.start" ? "start" : "end";
    return { id, label: DERIVED_LABELS[id], unit: "clock", kind: "event_clock", value: (day) => clocks.get(day)?.[field] ?? NaN };
  }
  const s = d.series(id);
  const unit = d.unit(id);
  return { id, label: d.label(id), unit, kind: unit === "clock" ? "clock" : "level", value: s };
}

/** A night column's label says which night it is, since a day's row holds the night before. */
export function nightLabel(id: string, label: string): string {
  return isNightly(id) ? `${label} (night before)` : label;
}
