/**
 * The overlap diagram (A95, NOTES.md N30) against a brute-force oracle on an invented frame with
 * missing values, poorly recorded nights and a condition judged the day before: every day lands
 * in exactly one intersection (or in `undetermined`), each intersection's dates are exactly the
 * days that met precisely its conditions, and each condition's own days are cohort_count's.
 */
import { describe, expect, it } from "vitest";
import type { CohortFilter, OverlapResult, OverlapSet } from "@/contracts/engine";
import type { CoreError } from "@/contracts/types";
import { runEngine } from "@/engine/run";
import { isoDate, parseIsoDate, weekdayOf } from "@/util/tz";
import { createRng, draws, makeFrame, START } from "./synthetic-frame";

const N = 84;
const first = parseIsoDate(START);
const FROM = isoDate(first + 1);
const TO = isoDate(first + N - 1);

function columns(seed: number) {
  const rng = createRng(`overlap|${seed}`);
  const asleep = Float64Array.from({ length: N }, () => (rng.next() < 0.08 ? NaN : Math.round(420 + 60 * rng.normal())));
  const cov = Float64Array.from({ length: N }, () => (rng.next() < 0.1 ? 0.4 : 1));
  const workout = Float64Array.from({ length: N }, () => (rng.next() < 0.5 ? 0 : rng.next() < 0.8 ? 1 : 2));
  const alcohol = draws(rng, N, () => 0.25);
  for (let i = 0; i < N; i++) if (rng.next() < 0.1) alcohol[i] = NaN; // nothing logged that day
  const fog = Float64Array.from({ length: N }, (_, i) => (rng.next() < 0.1 ? NaN : Math.max(0, Math.min(10, Math.round(3 + (asleep[i] < 390 ? 2 : 0) + 1.5 * rng.normal())))));
  return { "sleep.asleep": asleep, "cov.sleep": cov, "workout.count": workout, "log.alcohol": alcohol, "log.fog": fog };
}

const SETS: OverlapSet[] = [
  { label: "Short night", where: [{ column: "sleep.asleep", op: "<", value: 390 }] },
  { label: "Workout", where: [{ column: "workout.count", op: ">", value: 0 }] },
  { label: "Alcohol the evening before", where: [{ column: "log.alcohol", op: ">", value: 0 }], lag: 1 },
  { label: "Workout after a long night", where: [{ column: "workout.count", op: ">=", value: 1 }, { column: "sleep.asleep", op: ">=", value: 420 }] },
];

/** The oracle: each condition met (1), not met (0) or not judgeable (−1), with the night rule (a night under 60% recorded has no value). */
function oracle(cols: ReturnType<typeof columns>, sets: OverlapSet[], weekdays: number[] | null = null) {
  const value = (col: string, i: number) => {
    if (i < 0 || i >= N) return NaN;
    if (col === "sleep.asleep" && !(cols["cov.sleep"][i] >= 0.6)) return NaN;
    return (cols as Record<string, Float64Array>)[col][i];
  };
  const test = (v: number, f: CohortFilter) => {
    const x = f.value!;
    return f.op === "<" ? v < x : f.op === "<=" ? v <= x : f.op === ">" ? v > x : f.op === ">=" ? v >= x : f.op === "==" ? v === x : v !== x;
  };
  const state = (s: OverlapSet, i: number) => {
    let unknown = false;
    for (const f of s.where) {
      const v = value(f.column, i - (s.lag ?? 0));
      if (f.op === "present" || f.op === "missing") {
        if (Number.isFinite(v) !== (f.op === "present")) return 0;
      } else if (!Number.isFinite(v)) unknown = true;
      else if (!test(v, f)) return 0;
    }
    return unknown ? -1 : 1;
  };
  const byMask = new Map<string, string[]>();
  const undetermined: string[] = [];
  const setDates: string[][] = sets.map(() => []);
  for (let i = 1; i < N; i++) {
    if (weekdays && !weekdays.includes(weekdayOf(first + i))) continue;
    const st = sets.map((s) => state(s, i));
    st.forEach((x, k) => x === 1 && setDates[k].push(isoDate(first + i)));
    if (st.includes(-1)) undetermined.push(isoDate(first + i));
    else {
      const key = st.flatMap((x, k) => (x === 1 ? [k] : [])).join(",");
      byMask.set(key, [...(byMask.get(key) ?? []), isoDate(first + i)]);
    }
  }
  return { byMask, undetermined, setDates, value };
}

function run(cols: ReturnType<typeof columns>, params: Record<string, unknown> = {}): OverlapResult {
  return runEngine(makeFrame(cols), "overlap", { sets: SETS, outcome: "log.fog", from: FROM, to: TO, ...params }).result;
}

function errorOf(f: () => unknown): CoreError {
  try {
    f();
  } catch (e) {
    return e as CoreError;
  }
  throw new Error("expected an error");
}

describe("overlap", () => {
  it("places every day in exactly one intersection, and each intersection holds exactly the days that met precisely its conditions", () => {
    for (const seed of [1, 2, 3]) {
      const cols = columns(seed);
      const r = run(cols);
      const o = oracle(cols, SETS);
      expect(r.ofDays).toBe(N - 1);
      expect(r.intersections.reduce((s, x) => s + x.days, 0) + r.undetermined.days).toBe(r.ofDays);
      const seen = new Set<string>();
      for (const x of [...r.intersections.flatMap((i) => i.dates), ...r.undetermined.dates]) {
        expect(seen.has(x)).toBe(false);
        seen.add(x);
      }
      expect(seen.size).toBe(r.ofDays);
      expect(r.intersections.length).toBe(o.byMask.size);
      for (const x of r.intersections) {
        expect(x.dates).toEqual(o.byMask.get(x.members.join(",")));
        expect(x.days).toBe(x.dates.length);
        expect(x.days).toBeGreaterThan(0);
      }
      expect(r.undetermined.dates).toEqual(o.undetermined);
      expect(r.undetermined.days).toBeGreaterThan(0);
      r.sets.forEach((s, k) => expect(s.dates, s.label).toEqual(o.setDates[k]));
      // largest first
      const sizes = r.intersections.map((x) => x.days);
      expect([...sizes].sort((a, b) => b - a)).toEqual(sizes);
    }
  });

  it("counts each condition's days exactly as cohort_count does", () => {
    const cols = columns(4);
    const frame = makeFrame(cols);
    const r = run(cols);
    for (const [k, s] of SETS.entries()) {
      if (s.lag) continue;
      const c = runEngine(frame, "cohort_count", { where: s.where, from: FROM, to: TO }).result;
      expect(r.sets[k].dates).toEqual(c.dates);
      expect(r.sets[k].days).toBe(c.days);
    }
    // an intersection's days pass all its members' filters and none of the others'
    for (const x of r.intersections) {
      for (const [k, s] of r.sets.entries()) {
        const inSet = x.dates.filter((d) => s.dates.includes(d)).length;
        expect(inSet, `${x.label} / ${s.label}`).toBe(x.members.includes(k) ? x.days : 0);
      }
    }
  });

  it("a condition that cannot be judged sends the day to undetermined, but one failed filter is enough to fail", () => {
    const cols = columns(5);
    // day 10: a short but poorly recorded night; day 11: no sleep value and no workout
    cols["sleep.asleep"][10] = 300;
    cols["cov.sleep"][10] = 0.4;
    cols["sleep.asleep"][11] = NaN;
    cols["workout.count"][11] = 0;
    cols["log.alcohol"][10] = 0;
    cols["log.alcohol"][9] = 0;
    cols["log.alcohol"][11] = 0;
    const r = run(cols);
    expect(r.undetermined.dates).toContain(isoDate(first + 10));
    expect(r.sets[0].dates).not.toContain(isoDate(first + 10));
    // day 11: short night unknown, so the day is undetermined; "workout after a long night" is known to fail
    expect(r.undetermined.dates).toContain(isoDate(first + 11));
    const only = run(cols, { sets: [SETS[3]] });
    expect(only.undetermined.dates).not.toContain(isoDate(first + 11));
    expect(only.intersections.find((x) => x.members.length === 0)!.dates).toContain(isoDate(first + 11));
  });

  it("summarises the outcome in each intersection: mean and median exactly, and an interval only with enough days", () => {
    const cols = columns(6);
    const r = run(cols);
    for (const x of r.intersections) {
      const vals = x.dates.map((d) => cols["log.fog"][parseIsoDate(d) - first]).filter(Number.isFinite);
      const o = x.outcome!;
      expect(o.days).toBe(vals.length);
      if (!vals.length) continue;
      const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
      expect(o.mean).toBeCloseTo(mean, 3);
      const sorted = [...vals].sort((a, b) => a - b);
      const med = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
      expect(o.median).toBeCloseTo(med, 3);
      expect(x.thin).toBe(vals.length < 5);
      if (vals.length < 5) expect(o.interval).toBeNull();
      if (o.interval) {
        expect(o.interval.low).toBeLessThanOrEqual(o.mean);
        expect(o.interval.high).toBeGreaterThanOrEqual(o.mean);
      }
    }
    const none = run(cols, { outcome: null });
    expect(none.outcome).toBeNull();
    for (const x of none.intersections) {
      expect(x.outcome).toBeNull();
      expect(x.thin).toBe(x.days < 5);
    }
  });

  it("keeps to the chosen weekdays, and writes labels and a summary in words", () => {
    const cols = columns(7);
    const r = run(cols, { weekdays: [0, 1, 2, 3, 4] });
    for (const x of r.intersections) for (const d of x.dates) expect(weekdayOf(parseIsoDate(d))).toBeLessThan(5);
    const o = oracle(cols, SETS, [0, 1, 2, 3, 4]);
    expect(r.undetermined.dates).toEqual(o.undetermined);
    const unlabelled = runEngine(makeFrame(cols), "overlap", { sets: SETS.map(({ where, lag }) => ({ where, lag })), from: FROM, to: TO });
    expect(unlabelled.result.sets.map((s) => s.label)).toEqual(["Time asleep under 6 h 30 min", "Some workouts", "Alcohol logged the day before", "Some workouts and time asleep at least 7 h"]);
    expect(r.intersections.some((x) => x.label === "None of these")).toBe(true);
    for (const x of r.intersections) {
      const names = x.members.map((k, i) => (i ? SETS[k].label!.toLowerCase() : SETS[k].label));
      const joined = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
      expect(x.label).toBe(x.members.length === 0 ? "None of these" : x.members.length === SETS.length ? joined : `${joined} only`);
    }
    expect(unlabelled.summary).toMatch(/^Of 83 days from 2026-01-06 to 2026-03-29, the conditions held on \d+ \(time asleep under 6 h 30 min\), \d+ \(some workouts\), \d+ \(alcohol logged the day before\) and \d+ \(some workouts and time asleep at least 7 h\); the largest overlap of two or more was .+, and \d+ days? could not be placed because a value was missing\.$/);
  });

  it("rejects malformed conditions", () => {
    const cols = columns(8);
    const cases: [Record<string, unknown>, string][] = [
      [{ sets: [] }, "invalid_query"],
      [{ sets: Array.from({ length: 7 }, () => SETS[0]) }, "invalid_query"],
      [{ sets: [{ where: [] }] }, "invalid_query"],
      [{ sets: [{ where: [{ column: "nope", op: ">", value: 1 }] }] }, "invalid_query"],
      [{ sets: [{ where: [{ column: "workout.count", op: "~", value: 1 }] }] }, "invalid_query"],
      [{ sets: [{ where: [{ column: "workout.count", op: ">" }] }] }, "invalid_query"],
      [{ sets: [{ ...SETS[0], lag: 8 }] }, "invalid_query"],
      [{ sets: [{ ...SETS[0], label: "" }] }, "invalid_query"],
      [{ outcome: 5 }, "invalid_query"],
      [{ outcome: "nope" }, "invalid_query"],
      [{ weekdays: [7] }, "invalid_query"],
      [{ from: TO, to: FROM }, "invalid_query"],
    ];
    for (const [params, code] of cases) expect(errorOf(() => run(cols, params)).code, JSON.stringify(params)).toBe(code);
    expect(errorOf(() => runEngine(makeFrame({ steps: new Float64Array(N) }), "overlap", {})).code).toBe("not_found");
  });
});
