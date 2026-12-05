/**
 * The Lab's two engine methods (NOTES LC1, LC2) on invented data with a known truth.
 *
 * - compare_days (A74's workbench): a planted next-night rise in HRV after workout days is found
 *   with an interval that excludes zero; on a world with no effect the difference's p-value keeps
 *   its false-positive rate; offsets, weekdays, ranges, the night rule, thin groups and matched
 *   days behave as the contract says.
 * - relate (A10, A41, A50, A49): the planted daylight → deep sleep link at lag 2 and alcohol → HRV
 *   the next night are found with the map's own statistic, matched days and promotion gate; the
 *   null preset gives no clear link. Synthetic data only.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { CoreError } from "@/contracts/types";
import type { CompareDaysResult } from "@/contracts/engine";
import type { DayFrame } from "@/engine/frame";
import { runEngine } from "@/engine/run";
import { isoDate, parseIsoDate, weekdayOf } from "@/util/tz";
import { presetFrame } from "./preset-frame";
import { createRng, draws, makeFrame, noise, START } from "./synthetic-frame";

const N = 182;
const D0 = parseIsoDate(START);

/** HRV the night after a workout day is `effect` ms higher; workouts on 45% of days. */
function world(seed: number, effect: number, o: { poorNights?: number[] } = {}) {
  const rng = createRng(`lab-world|${seed}`);
  const workout = draws(rng, N, () => 0.45);
  const e = noise(rng, N, 5, 0.4, 2);
  const hrv = Float64Array.from({ length: N }, (_, i) => (i === 0 ? NaN : 45 + e[i] + (workout[i - 1] ? effect : 0)));
  const cov = new Float64Array(N).fill(1);
  for (const i of o.poorNights ?? []) cov[i] = 0.3;
  return { frame: makeFrame({ "hrv.night": hrv, "cov.sleep": cov, "workout.count": workout }), workout, hrv };
}

const WORKOUT_VS_OTHER = [
  { label: "Workout days", where: [{ column: "workout.count", op: ">", value: 0 }] },
  { label: "Other days", where: [], otherwise: true },
];

function compare(frame: DayFrame, params: Record<string, unknown>) {
  return runEngine(frame, "compare_days", { from: isoDate(D0), to: isoDate(D0 + N - 1), ...params }, { lastDay: isoDate(D0 + N - 1) });
}

function errorOf(f: () => unknown): CoreError {
  try {
    f();
  } catch (e) {
    return e as CoreError;
  }
  throw new Error("expected an error");
}

describe("compare_days", () => {
  it("finds a planted next-night rise after workout days, reading each night after its day", () => {
    const w = world(1, 6);
    const r = compare(w.frame, { measure: { column: "hrv.night", offset: 1, stat: "mean" }, groups: WORKOUT_VS_OTHER });
    const [g0, g1] = r.result.groups;
    expect(g0.label).toBe("Workout days");
    expect(g1.label).toBe("Other days");
    // every day of the window but the last (whose next night is outside the data) is in exactly one group
    expect(g0.days + g1.days + g0.missing + g1.missing).toBe(N - 1);
    for (const p of g0.points) {
      expect(parseIsoDate(p.read) - parseIsoDate(p.date)).toBe(1);
      expect(w.workout[parseIsoDate(p.date) - D0]).toBe(1);
      expect(p.value).toBeCloseTo(w.hrv[parseIsoDate(p.read) - D0], 3);
    }
    for (const p of g1.points) expect(w.workout[parseIsoDate(p.date) - D0]).toBe(0);
    const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
    expect(g0.value!.estimate).toBeCloseTo(mean(g0.points.map((p) => p.value)), 3);
    const d = r.result.difference!;
    expect(d.estimate).toBeCloseTo(g0.value!.estimate - g1.value!.estimate, 3);
    expect(d.estimate).toBeGreaterThan(3.5);
    expect(d.estimate).toBeLessThan(8.5);
    expect(d.low).toBeGreaterThan(0);
    expect(d.p).toBeLessThan(0.01);
    expect(r.result.maturity).toBe("association");
    expect(r.result.measure).toMatchObject({ column: "hrv.night", offset: 1, stat: "mean", cut: null, unit: "ms" });
    expect(r.summary).toMatch(/^Overnight HRV \(median\), read the night after, averaged .* over \d+ days \(workout days\) and .* over \d+ days \(other days\), from 2026-01-05 to 2026-07-0\d\. The difference is .*an association rather than a proven cause\.$/);
  });

  it("keeps its false-positive rate when nothing is planted", () => {
    let hits = 0;
    const runs = 60;
    for (let s = 0; s < runs; s++) {
      const r = compare(world(100 + s, 0).frame, { measure: { column: "hrv.night", offset: 1 }, groups: WORKOUT_VS_OTHER });
      if (r.result.difference!.p < 0.05) hits++;
    }
    expect(hits / runs).toBeLessThan(0.12);
  });

  it("counts a poorly recorded night as missing, not as a value", () => {
    const w = world(2, 6, { poorNights: [10, 11, 12, 40] });
    const r = compare(w.frame, { measure: { column: "hrv.night", offset: 1 }, groups: WORKOUT_VS_OTHER });
    const missing = r.result.groups[0].missing + r.result.groups[1].missing;
    expect(missing).toBe(4);
    const read = new Set(r.result.groups.flatMap((g) => g.points.map((p) => p.read)));
    for (const i of [10, 11, 12, 40]) expect(read.has(isoDate(D0 + i))).toBe(false);
  });

  it("sums up by median and by the share above a cut, and needs a cut for a share", () => {
    const w = world(3, 6);
    const med = compare(w.frame, { measure: { column: "hrv.night", offset: 1, stat: "median" }, groups: WORKOUT_VS_OTHER });
    expect(med.summary).toMatch(/had a median of/);
    const share = compare(w.frame, { measure: { column: "hrv.night", offset: 1, stat: "share_above", cut: 50 }, groups: WORKOUT_VS_OTHER });
    for (const g of share.result.groups) {
      const above = g.points.filter((p) => p.value > 50).length / g.points.length;
      expect(g.value!.estimate).toBeCloseTo(above, 3);
      expect(g.value!.low).toBeGreaterThanOrEqual(-0.2);
      expect(g.value!.high).toBeLessThanOrEqual(1.2);
    }
    expect(share.result.measure.cut).toBe(50);
    expect(share.summary).toMatch(/was above 50 ms on \d+% of \d+ days \(workout days\)/);
    expect(share.summary).toMatch(/percentage points/);
    expect(errorOf(() => compare(w.frame, { measure: { column: "hrv.night", offset: 1, stat: "share_above" }, groups: WORKOUT_VS_OTHER })).message).toMatch(/needs measure\.cut/);
  });

  it("takes one group alone, weekdays, and a date range", () => {
    const w = world(4, 6);
    const one = compare(w.frame, { measure: { column: "hrv.night", offset: 0 }, groups: [{ label: "Weekend", where: [], weekdays: [5, 6] }] });
    expect(one.result.groups).toHaveLength(1);
    expect(one.result.difference).toBeNull();
    expect(one.result.maturity).toBe("exact_arithmetic");
    for (const p of one.result.groups[0].points) {
      expect([5, 6]).toContain(weekdayOf(parseIsoDate(p.date)));
      expect(p.read).toBe(p.date);
    }
    const split = isoDate(D0 + 91);
    const since = compare(w.frame, {
      measure: { column: "hrv.night", offset: 0 },
      groups: [
        { label: "Since April", where: [], range: { from: split, to: isoDate(D0 + N - 1) } },
        { label: "Before", where: [], otherwise: true },
      ],
    });
    expect(since.result.groups[0].points.every((p) => p.date >= split)).toBe(true);
    expect(since.result.groups[1].points.every((p) => p.date < split)).toBe(true);
  });

  it("marks a group under 5 days or 3 weeks thin and does not compare it", () => {
    const w = world(5, 6);
    const r = compare(w.frame, {
      measure: { column: "hrv.night", offset: 0 },
      groups: [
        { label: "Three days", where: [], range: { from: isoDate(D0 + 30), to: isoDate(D0 + 32) } },
        { label: "Other days", where: [], otherwise: true },
      ],
    });
    expect(r.result.groups[0]).toMatchObject({ days: 3, thin: true });
    expect(r.result.groups[0].value!.low).toBe(r.result.groups[0].value!.estimate);
    expect(r.result.difference).toBeNull();
    expect(r.summary).toMatch(/A group has too few days or weeks to compare\.$/);
  });

  it("matches each workout day with similar other days, listing every pair, the unmatched and the opposite", () => {
    const w = world(6, 6);
    const r = compare(w.frame, { measure: { column: "hrv.night", offset: 1 }, groups: WORKOUT_VS_OTHER, matched: true });
    const m = r.result.matched!;
    expect(m).not.toBeNull();
    const first = new Set(r.result.groups[0].points.map((p) => p.read));
    const second = new Set(r.result.groups[1].points.map((p) => p.read));
    expect(m.pairs.length).toBeGreaterThan(20);
    for (const p of m.pairs) {
      expect(first.has(p.treated)).toBe(true);
      expect(second.has(p.control)).toBe(true);
      expect(p.xTreated).toBe(1);
      expect(p.xControl).toBe(0);
      expect(weekdayOf(parseIsoDate(p.treated))).toBe(weekdayOf(parseIsoDate(p.control)));
    }
    expect(m.difference.estimate).toBeGreaterThan(2);
    expect(m.supports).toBe(true);
    expect(m.matchedDays + m.unmatched.length).toBe(m.exposedDays);
    for (const u of m.unmatched) expect(u.reason).toMatch(/\.$/);
    expect(m.balance.length).toBeGreaterThan(0);
    expect(m.opposite.length).toBeLessThanOrEqual(10);
    for (const o of m.opposite) {
      expect(o.yTreated).toBeLessThan(o.yControl);
      expect(o.why).toMatch(/^Overnight HRV \(median\) the night after \d{4}-\d{2}-\d{2} \(workout days\) was .* lower than the .* the night after its matched day \d{4}-\d{2}-\d{2} \(other days\)\.$/);
    }
  });

  it("refuses what it cannot do, in a sentence", () => {
    const w = world(7, 0);
    const m = { column: "hrv.night", offset: 1 };
    expect(errorOf(() => compare(w.frame, { measure: m, groups: [...WORKOUT_VS_OTHER, WORKOUT_VS_OTHER[0]] })).message).toMatch(/one or two groups/);
    expect(errorOf(() => compare(w.frame, { measure: m, groups: [WORKOUT_VS_OTHER[1]] })).message).toMatch(/Only the second group/);
    expect(errorOf(() => compare(w.frame, { measure: m, groups: [WORKOUT_VS_OTHER[0]], matched: true })).message).toMatch(/need two groups/);
    expect(errorOf(() => compare(w.frame, { measure: { column: "hrv.night", offset: 9 }, groups: WORKOUT_VS_OTHER })).message).toMatch(/0 to 7/);
    expect(errorOf(() => compare(w.frame, { measure: { column: "no.such" }, groups: WORKOUT_VS_OTHER })).code).toBe("invalid_query");
  });

  it("gives the same answer every time", () => {
    const w = world(8, 3);
    const p = { measure: { column: "hrv.night", offset: 1 }, groups: WORKOUT_VS_OTHER, matched: true };
    expect(JSON.stringify(compare(w.frame, p).result)).toBe(JSON.stringify(compare(w.frame, p).result));
  });
});

describe("relate on the patterns and null presets", () => {
  let patterns: DayFrame;
  let nullFrame: DayFrame;
  beforeAll(async () => {
    patterns = (await presetFrame("patterns")).frame;
    nullFrame = (await presetFrame("null")).frame;
  }, 120_000);

  it("finds daylight → deep sleep at lag 2 with the map's statistic, matched days and a replicated promotion", () => {
    const r = runEngine(patterns, "relate", { x: "daylight.min", y: "sleep.deep" });
    const m = r.result;
    expect(m.verdict).toBe("goes_with");
    // lags 0 to 7 with daylight first, 1 to 7 with deep sleep first
    expect(m.comparisons).toHaveLength(15);
    expect(m.comparisons.map((c) => c.lag)).toEqual([...m.comparisons.map((c) => c.lag)].sort((a, b) => a - b));
    const edge = m.edges.find((e) => e.key === "daylight.min>sleep.deep@2");
    expect(edge, JSON.stringify(m.edges.map((e) => e.key))).toBeDefined();
    expect(m.focus).toMatchObject({ x: "daylight.min", y: "sleep.deep", lag: 2 });
    // the same comparison on the map has the same correlation (only the family, so q, differs)
    const map = runEngine(patterns, "relationship_map", { metric: "sleep.deep" }).result.edges.find((e) => e.key === edge!.key)!;
    expect(edge!.rho).toBe(map.rho);
    expect(edge!.q).toBeLessThanOrEqual(map.q);
    const c = m.comparisons.find((x) => x.x === "daylight.min" && x.lag === 2)!;
    expect(m.points).toHaveLength(c.n);
    for (const p of m.points.slice(0, 5)) expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
    expect(m.matched).not.toBeNull();
    expect(m.matched!.matchedDays + m.matched!.unmatched.length).toBe(m.matched!.exposedDays);
    expect(m.matched!.opposite.length).toBeLessThanOrEqual(10);
    const cov = m.matched!.opposite.map((o) => o.coverage);
    expect(cov).toEqual([...cov].sort((a, b) => b - a));
    expect(m.promotion.status).toBe("replicated");
    expect(m.promotion.family).toEqual({ name: "relate:daylight.min|sleep.deep", tests: 15, fdr: 0.05 });
    expect(m.x).toMatchObject({ column: "daylight.min", unit: "min" });
    expect(r.summary).toMatch(/went with more .* an association, not a proven cause\.$/);
  });

  it("finds alcohol → lower HRV the next night", () => {
    const m = runEngine(patterns, "relate", { x: "hrv.night", y: "log.alcohol" }).result;
    expect(m.verdict).toBe("goes_against");
    expect(m.edges.some((e) => e.key === "log.alcohol>hrv.night@1")).toBe(true);
    expect(m.focus).toMatchObject({ x: "log.alcohol", y: "hrv.night", lag: 1 });
  });

  it("opens the comparison asked for, and refuses one it does not make", () => {
    const m = runEngine(patterns, "relate", { x: "daylight.min", y: "sleep.deep", maxLag: 3, focus: { x: "sleep.deep", y: "daylight.min", lag: 1 } }).result;
    expect(m.comparisons).toHaveLength(7);
    expect(m.focus).toEqual({ x: "sleep.deep", y: "daylight.min", lag: 1, why: "The comparison you chose." });
    const bad = (p: Record<string, unknown>) => errorOf(() => runEngine(patterns, "relate", p));
    expect(bad({ x: "sleep.deep", y: "sleep.deep" }).message).toMatch(/the same column/);
    expect(bad({ x: "daylight.min", y: "sleep.deep", maxLag: 3, focus: { x: "sleep.deep", y: "daylight.min", lag: 0 } }).message).toMatch(/The focus must be/);
    expect(bad({ x: "daylight.min", y: "sleep.deep", maxLag: 3, focus: { x: "daylight.min", y: "sleep.deep", lag: 4 } }).message).toMatch(/The focus must be/);
    expect(bad({ x: "daylight.min", y: "no.such" }).code).toBe("invalid_query");
  });

  it("gives no clear link on the null preset", () => {
    const r = runEngine(nullFrame, "relate", { x: "daylight.min", y: "sleep.deep" });
    expect(r.result.verdict).toBe("no_clear_link");
    expect(r.result.edges).toEqual([]);
    expect(r.result.promotion.status).toBe("none");
    expect(r.result.focus.why).toBe("No comparison is a link, so this is the strongest of them.");
    expect(r.summary).toMatch(/^No comparison between time in daylight and deep sleep .* cleared the false-discovery check/);
  });
});
