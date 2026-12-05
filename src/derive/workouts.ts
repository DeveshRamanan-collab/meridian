/**
 * Workouts from `<Workout>` elements (PLAN.md 16.7, 17.4; NOTES.md D4).
 *
 * Each workout becomes a summary in canonical units: duration, active energy, distance, average
 * and maximum heart rate, effort, indoor or outdoor, and whether a route file is attached.
 * Values come from `WorkoutStatistics` children, or from the `totalDistance` and
 * `totalEnergyBurned` attributes older exports put on the element itself.
 *
 * Workouts from different sources that overlap by more than 80% of the shorter one are the same
 * session recorded twice (a gym app and the watch, say). They merge: the richer record is kept
 * (more statistics, a route, heart rate; then the higher-priority source) and lists the others in
 * `mergedFrom`.
 */

import type { EventId } from "../contracts/types";
import { appleDateToUtc } from "../ingest/identity";
import { attr, type GenericElement, type XmlNode } from "../ingest/model";
import { lanesToHex } from "../util/hash";
import { convert } from "./units";

export const MERGE_OVERLAP = 0.8;

export interface Workout {
  id: EventId;
  activity: string;
  label: string;
  start: number;
  end: number;
  durationMin: number;
  energyKcal: number;
  distanceM: number;
  avgHr: number;
  maxHr: number;
  minHr: number;
  effort: number;
  indoor: boolean | null;
  hasRoute: boolean;
  /** Source name as exported; the registry maps it to an index. */
  sourceName: string;
  src: number;
  statistics: { type: string; sum?: number; avg?: number; min?: number; max?: number; unit: string }[];
  events: { type: string; at: number; durationS?: number }[];
  zone: string | null;
  mergedFrom: EventId[];
  /** Index of the element in the input list, for the detail view. */
  element: number;
}

const ACTIVITY_PREFIX = "HKWorkoutActivityType";

/** "HKWorkoutActivityTypeTraditionalStrengthTraining" → "traditionalStrengthTraining". */
export function activityId(type: string): string {
  const s = type.startsWith(ACTIVITY_PREFIX) ? type.slice(ACTIVITY_PREFIX.length) : type;
  return s.length ? s[0]!.toLowerCase() + s.slice(1) : "other";
}

/** "traditionalStrengthTraining" → "Traditional strength training". */
export function activityLabel(id: string): string {
  const words = id
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(" ")
    .map((w) => w.toLowerCase());
  const s = words.join(" ");
  return s.length ? s[0]!.toUpperCase() + s.slice(1) : "Workout";
}

/** Activities counted as strength training ("gym" in a question). */
export const STRENGTH_ACTIVITIES = ["traditionalStrengthTraining", "functionalStrengthTraining", "coreTraining", "crossTraining"];
/** Activities counted as cardio. */
export const CARDIO_ACTIVITIES = [
  "running",
  "cycling",
  "swimming",
  "rowing",
  "elliptical",
  "stairClimbing",
  "stairs",
  "stepTraining",
  "highIntensityIntervalTraining",
  "mixedCardio",
  "crossCountrySkiing",
  "hiking",
  "walking",
  "jumpRope",
  "handCycling",
  "paddleSports",
  "wheelchairRunPace",
  "wheelchairWalkPace",
];

/** Which day-table workout kind an activity counts towards (NOTES D-W1). */
export function workoutKind(activity: string): "strength" | "cardio" | "other" {
  if (STRENGTH_ACTIVITIES.includes(activity)) return "strength";
  if (CARDIO_ACTIVITIES.includes(activity)) return "cardio";
  return "other";
}

function num(text: string | undefined): number {
  if (text === undefined || text === "") return NaN;
  const v = Number(text);
  return Number.isFinite(v) ? v : NaN;
}

function children(node: XmlNode, tag: string): XmlNode[] {
  return node[2].filter((c) => c[0] === tag);
}

function metadata(node: XmlNode): Map<string, string> {
  const m = new Map<string, string>();
  for (const c of children(node, "MetadataEntry")) {
    const k = attr(c, "key");
    const v = attr(c, "value");
    if (k !== undefined && v !== undefined) m.set(k, v);
  }
  return m;
}

const DISTANCE_TYPES = /Distance(WalkingRunning|Cycling|Swimming|Wheelchair|DownhillSnowSports|Rowing|Paddle|CrossCountrySkiing|SkatingSports)?$/;

/** Parses one `<Workout>`; null when it has no usable start and end. */
export function parseWorkout(e: GenericElement, element: number): Workout | null {
  const node = e.node;
  const start = appleDateToUtc(attr(node, "startDate") ?? "");
  const end = appleDateToUtc(attr(node, "endDate") ?? "");
  if (!(start === start) || !(end === end) || end < start) return null;
  const activity = activityId(attr(node, "workoutActivityType") ?? "");
  const meta = metadata(node);
  const stats: Workout["statistics"] = [];
  let energyKcal = NaN;
  let distanceM = NaN;
  let avgHr = NaN;
  let maxHr = NaN;
  let minHr = NaN;
  const walk = (n: XmlNode) => {
    for (const st of children(n, "WorkoutStatistics")) {
      const type = attr(st, "type") ?? "";
      const unit = attr(st, "unit") ?? "";
      const row: Workout["statistics"][number] = { type, unit };
      const sum = num(attr(st, "sum"));
      const avg = num(attr(st, "average"));
      const mn = num(attr(st, "minimum"));
      const mx = num(attr(st, "maximum"));
      if (sum === sum) row.sum = sum;
      if (avg === avg) row.avg = avg;
      if (mn === mn) row.min = mn;
      if (mx === mx) row.max = mx;
      stats.push(row);
      if (/ActiveEnergyBurned$/.test(type) && sum === sum) energyKcal = (energyKcal === energyKcal ? energyKcal : 0) + convert(sum, unit, "kcal");
      else if (DISTANCE_TYPES.test(type) && sum === sum) distanceM = (distanceM === distanceM ? distanceM : 0) + convert(sum, unit, "m");
      else if (/HeartRate$/.test(type)) {
        if (avg === avg) avgHr = convert(avg, unit, "count/min");
        if (mx === mx) maxHr = convert(mx, unit, "count/min");
        if (mn === mn) minHr = convert(mn, unit, "count/min");
      }
    }
  };
  walk(node);
  // Multi-sport workouts keep their statistics one level down.
  if (stats.length === 0) for (const a of children(node, "WorkoutActivity")) walk(a);
  if (!(energyKcal === energyKcal)) {
    const v = num(attr(node, "totalEnergyBurned"));
    if (v === v) energyKcal = convert(v, attr(node, "totalEnergyBurnedUnit") ?? "kcal", "kcal");
  }
  if (!(distanceM === distanceM)) {
    const v = num(attr(node, "totalDistance"));
    if (v === v) distanceM = convert(v, attr(node, "totalDistanceUnit") ?? "km", "m");
  }
  let effort = NaN;
  for (const r of children(node, "Record")) {
    if ((attr(r, "type") ?? "").endsWith("WorkoutEffortScore")) {
      const v = num(attr(r, "value"));
      if (v === v) effort = v;
    }
  }
  const events: Workout["events"] = [];
  for (const ev of children(node, "WorkoutEvent")) {
    const at = appleDateToUtc(attr(ev, "date") ?? "");
    if (!(at === at)) continue;
    const row: Workout["events"][number] = { type: (attr(ev, "type") ?? "").replace(/^HKWorkoutEventType/, "").toLowerCase(), at };
    const d = num(attr(ev, "duration"));
    if (d === d) row.durationS = convert(d, attr(ev, "durationUnit") ?? "min", "s");
    events.push(row);
  }
  const indoorText = meta.get("HKIndoorWorkout");
  const hasRoute = children(node, "WorkoutRoute").some((r) => children(r, "FileReference").length > 0);
  let durationMin = (end - start) / 60;
  const d = num(attr(node, "duration"));
  if (d === d) durationMin = convert(d, attr(node, "durationUnit") ?? "min", "min");
  return {
    id: `ev:workout:${lanesToHex(e.hash).slice(0, 12)}`,
    activity,
    label: activityLabel(activity),
    start,
    end,
    durationMin,
    energyKcal,
    distanceM,
    avgHr,
    maxHr,
    minHr,
    effort,
    indoor: indoorText === undefined ? null : indoorText === "1",
    hasRoute,
    sourceName: attr(node, "sourceName") ?? "",
    src: -1,
    statistics: stats,
    events,
    zone: meta.get("HKTimeZone") ?? null,
    mergedFrom: [],
    element,
  };
}

function richness(w: Workout): number {
  return w.statistics.length + (w.hasRoute ? 5 : 0) + (w.avgHr === w.avgHr ? 2 : 0) + (w.effort === w.effort ? 1 : 0);
}

/**
 * Merges workouts from different sources that overlap by more than `MERGE_OVERLAP` of the
 * shorter one. Input sorted by start; `rank[src]` is the source priority (0 wins).
 */
export function mergeWorkouts(list: Workout[], rank: ArrayLike<number>): Workout[] {
  const sorted = [...list].sort((a, b) => a.start - b.start || a.end - b.end);
  const absorbed = new Set<Workout>();
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]!;
    if (absorbed.has(a)) continue;
    for (let j = i + 1; j < sorted.length && sorted[j]!.start < a.end; j++) {
      const b = sorted[j]!;
      if (absorbed.has(b) || b.src === a.src) continue;
      const overlap = Math.min(a.end, b.end) - Math.max(a.start, b.start);
      const shorter = Math.min(a.end - a.start, b.end - b.start);
      if (shorter <= 0 || overlap / shorter <= MERGE_OVERLAP) continue;
      const ra = richness(a);
      const rb = richness(b);
      const keepA = ra !== rb ? ra > rb : rank[a.src]! <= rank[b.src]!;
      const [keep, drop] = keepA ? [a, b] : [b, a];
      keep.mergedFrom.push(drop.id, ...drop.mergedFrom);
      absorbed.add(drop);
      if (!keepA) break; // `a` is gone; the next outer step carries on from b.
    }
  }
  return sorted.filter((w) => !absorbed.has(w));
}
