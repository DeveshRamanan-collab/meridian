/**
 * analogues (PLAN.md 19.5, A53) and lookalikes (A47): nearest past days, nights or workouts on a
 * Gower distance (numeric features scaled by their robust range in the window, missing features
 * left out, a pair needing at least half the features on both sides). Similarity is 1 − distance.
 *
 * Analogues only look at days at least two days before the target, so what followed each one
 * (the next day's outcomes) was already known on the target day.
 */
import type { AnaloguesResult, LookalikesResult } from "../../contracts/engine";
import type { IsoDate, WorkoutSummary } from "../../contracts/types";
import { median } from "../../util/num";
import { isoDate, localDayOf, weekdayOf } from "../../util/tz";
import { checkParams, engineError, int, oneOf, optDay, orNull, rd, str, strList, type EngineData } from "../data";
import { formatValue, lowerFirst, num } from "../format";
import { gowerDistance, gowerOverlap, robustRange, type GowerFeature } from "../stats/gower";
import type { MethodDef } from "./common";

const ANALOGUE_FEATURES = ["sleep.asleep", "sleep.onset", "hr.resting", "steps"];
const ANALOGUE_NEXT = ["log.fog", "hr.resting", "sleep.asleep"];
const NIGHT_FEATURES = ["sleep.asleep", "sleep.onset", "sleep.wake", "sleep.efficiency", "hrv.night"];
const DAY_FEATURES = ["steps", "exercise.min", "hr.resting", "log.fog", "daylight.min"];
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

function dayFeatures(d: EngineData, cols: string[], a: number, b: number): { vec: (day: number) => number[]; feats: GowerFeature[] } {
  const series = cols.map((c) => d.series(c));
  const feats: GowerFeature[] = series.map((s) => {
    const v: number[] = [];
    for (let day = a; day <= b; day++) v.push(s(day));
    return { kind: "numeric", range: robustRange(v) };
  });
  return { vec: (day) => series.map((s) => s(day)), feats };
}

function targetDay(d: EngineData, p: Record<string, unknown>, key: string): number {
  const t = optDay(p, key) ?? d.lastDay;
  if (t < d.firstDay || t > d.lastDay) throw engineError("not_found", `${isoDate(t)} is outside the data (${isoDate(d.firstDay)} to ${isoDate(d.lastDay)}).`);
  return t;
}

export const analogues: MethodDef<AnaloguesResult> = {
  version: "analogues-gower@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("analogues", raw, ["target", "features", "k", "from", "to"]);
    step("Reading the day table");
    const target = targetDay(d, p, "target");
    const features = strList(p, "features", ANALOGUE_FEATURES.filter((c) => d.has(c)));
    if (!features.length) throw engineError("invalid_query", "Parameter features must name at least one column.");
    for (const f of features) d.need(f, "features");
    const k = int(p, "k", 5, 1, 30);
    const [a, b] = d.window(p, 365);
    step("Scaling the features");
    const { vec, feats } = dayFeatures(d, features, a, b);
    const tv = vec(target);
    if (tv.filter(Number.isFinite).length === 0) throw engineError("not_found", `${isoDate(target)} has none of the features ${features.join(", ")}.`);
    step("Finding the closest days");
    const cands: { day: number; dist: number }[] = [];
    for (let day = a; day <= Math.min(b, target - 2); day++) {
      const v = vec(day);
      if (gowerOverlap(tv, v, feats) < 0.5) continue;
      const dist = gowerDistance(tv, v, feats);
      if (Number.isFinite(dist)) cands.push({ day, dist });
    }
    cands.sort((u, v) => u.dist - v.dist || v.day - u.day);
    const picked = cands.slice(0, k);
    step("Summarising what followed");
    const next = ANALOGUE_NEXT.filter((c) => d.has(c));
    const nextS = next.map((c) => d.series(c));
    const fs = features.map((c) => d.series(c));
    const result: AnaloguesResult = {
      target: isoDate(target),
      features,
      analogues: picked.map(({ day, dist }) => ({
        date: isoDate(day),
        distance: rd(dist, 4),
        features: Object.fromEntries(features.map((f, i) => [f, orNull(fs[i](day))])),
        next: Object.fromEntries(next.map((c, i) => [c, orNull(nextS[i](day + 1))])),
      })),
      outlook: next.map((c, i) => {
        const v = picked.map(({ day }) => nextS[i](day + 1)).filter(Number.isFinite);
        return { column: c, median: v.length ? rd(median(v), 3) : null, low: v.length ? rd(Math.min(...v), 3) : null, high: v.length ? rd(Math.max(...v), 3) : null };
      }),
    };
    const lead = result.outlook.find((o) => o.median !== null);
    const summary = picked.length
      ? `The ${picked.length} past days most like ${result.target} (closest ${result.analogues[0].date}, distance ${num(picked[0].dist, 2)})` +
        (lead ? ` were followed by a median ${lowerFirst(d.label(lead.column))} of ${formatValue(lead.column, d.unit(lead.column), lead.median!)} the next day.` : " had no recorded outcomes the next day.")
      : `No earlier day between ${isoDate(a)} and ${isoDate(b)} shared enough features with ${result.target} to compare.`;
    return { result, summary, days: cands.length };
  },
};

// ───────────────────────────────────────────────────────────── look-alikes

const WORKOUT_FEATURES = ["durationMin", "avgHr", "energyKcal", "distanceM"] as const;

function lookalikeWorkouts(d: EngineData, p: Record<string, unknown>, k: number, a: number, b: number) {
  const all = d.workouts;
  if (!all) throw engineError("not_found", "The engine was not given the workout list, so workouts cannot be compared.");
  const dayOfW = (w: WorkoutSummary) => localDayOf(d.zone, w.start);
  const list = all.filter((w) => dayOfW(w) >= a && dayOfW(w) <= b).sort((u, v) => u.start - v.start);
  if (!list.length) throw engineError("not_found", `No workouts between ${isoDate(a)} and ${isoDate(b)}.`);
  const id = str(p, "id", list[list.length - 1].id);
  const target = list.find((w) => w.id === id) ?? all.find((w) => w.id === id);
  if (!target) throw engineError("not_found", `No workout ${id}.`);
  const acts = [...new Set(list.map((w) => w.activity))];
  const vec = (w: WorkoutSummary) => [...WORKOUT_FEATURES.map((f) => (w[f] ?? NaN) as number), acts.indexOf(w.activity)];
  const feats: GowerFeature[] = [...WORKOUT_FEATURES.map((f) => ({ kind: "numeric" as const, range: robustRange(list.map((w) => (w[f] ?? NaN) as number)) })), { kind: "categorical", weight: 2 }];
  const tv = vec(target);
  const matches = list
    .filter((w) => w.id !== target.id)
    .map((w) => ({ w, v: vec(w) }))
    .filter(({ v }) => gowerOverlap(tv, v, feats) >= 0.5)
    .map(({ w, v }) => ({ w, dist: gowerDistance(tv, v, feats) }))
    .filter((m) => Number.isFinite(m.dist))
    .sort((u, v) => u.dist - v.dist || v.w.start - u.w.start)
    .slice(0, k);
  const result: LookalikesResult = {
    target: { kind: "workout", id: target.id },
    features: [...WORKOUT_FEATURES, "activity"],
    matches: matches.map(({ w, dist }) => ({
      id: w.id,
      date: isoDate(dayOfW(w)),
      similarity: rd(1 - dist, 4),
      features: Object.fromEntries(WORKOUT_FEATURES.map((f) => [f, orNull((w[f] ?? NaN) as number)])),
    })),
  };
  const top = result.matches[0];
  const summary = top
    ? `The workout most like ${target.label} on ${isoDate(dayOfW(target))} was ${matches[0].w.label} on ${top.date}, with a similarity of ${num(top.similarity, 2)}.`
    : `No other workout between ${isoDate(a)} and ${isoDate(b)} could be compared with ${target.label}.`;
  return { result, summary, days: new Set(list.map(dayOfW)).size };
}

export const lookalikes: MethodDef<LookalikesResult> = {
  version: "lookalikes-gower@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("lookalikes", raw, ["kind", "id", "k", "from", "to"]);
    step("Reading the day table");
    const kind = oneOf(p, "kind", ["night", "day", "workout"] as const, "night");
    const k = int(p, "k", 5, 1, 30);
    const [a, b] = d.window(p, 365);
    step("Scaling the features");
    if (kind === "workout") {
      step("Ranking look-alikes");
      return lookalikeWorkouts(d, p, k, a, b);
    }
    const cols = (kind === "night" ? NIGHT_FEATURES : DAY_FEATURES).filter((c) => d.has(c));
    if (!cols.length) throw engineError("not_found", `The day table has none of the ${kind} features.`);
    const target = targetDay(d, p, "id");
    const { vec, feats } = dayFeatures(d, cols, a, b);
    const tv = vec(target);
    if (tv.filter(Number.isFinite).length < Math.ceil(cols.length / 2)) throw engineError("not_found", `The ${kind} of ${isoDate(target)} has too few recorded features to compare.`);
    step("Ranking look-alikes");
    const cands: { day: number; dist: number }[] = [];
    for (let day = a; day <= b; day++) {
      if (day === target) continue;
      const v = vec(day);
      if (gowerOverlap(tv, v, feats) < 0.5) continue;
      const dist = gowerDistance(tv, v, feats);
      if (Number.isFinite(dist)) cands.push({ day, dist });
    }
    cands.sort((u, v) => u.dist - v.dist || v.day - u.day);
    const picked = cands.slice(0, k);
    const series = cols.map((c) => d.series(c));
    const result: LookalikesResult = {
      target: { kind, id: isoDate(target) },
      features: cols,
      matches: picked.map(({ day, dist }) => ({
        id: isoDate(day),
        date: isoDate(day) as IsoDate,
        similarity: rd(1 - dist, 4),
        features: Object.fromEntries(cols.map((c, i) => [c, orNull(series[i](day))])),
      })),
    };
    const top = picked[0];
    const summary = top
      ? `The ${kind} most like ${isoDate(target)} was ${WEEKDAYS[weekdayOf(top.day)]} ${isoDate(top.day)}, with a similarity of ${num(1 - top.dist, 2)} on ${cols.length} features.`
      : `No other ${kind} between ${isoDate(a)} and ${isoDate(b)} shared enough features with ${isoDate(target)} to compare.`;
    return { result, summary, days: cands.length + 1 };
  },
};
