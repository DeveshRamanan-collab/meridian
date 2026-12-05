import { describe, expect, it } from "vitest";
import { clampRange, panBy, zoomAround } from "../../../src/ui/charts/link";
import { distinctTicks, DURATION_LADDER, makeTimeScale, niceDomain, niceTicks, tOf, vOf, xOf, yOf } from "../../../src/ui/charts/scale";

describe("time scale", () => {
  const s = makeTimeScale({ start: 1_000_000, end: 1_086_400 }, 44, 908);

  it("maps the ends of the range to the ends of the plot", () => {
    expect(xOf(s, 1_000_000)).toBe(44);
    expect(xOf(s, 1_086_400)).toBeCloseTo(908, 9);
    expect(xOf(s, 1_043_200)).toBeCloseTo(476, 9);
  });

  it("has an exact inverse", () => {
    for (const t of [1_000_000, 1_012_345.5, 1_086_400, 990_000]) expect(tOf(s, xOf(s, t))).toBeCloseTo(t, 6);
    for (const x of [44, 100.25, 907.5]) expect(xOf(s, tOf(s, x))).toBeCloseTo(x, 9);
  });
});

describe("value scale", () => {
  it("puts the bottom of the domain at the bottom pixel, and inverts", () => {
    const s = { d0: 40, d1: 160, y0: 150, y1: 10 };
    expect(yOf(s, 40)).toBe(150);
    expect(yOf(s, 160)).toBe(10);
    expect(yOf(s, 100)).toBe(80);
    expect(vOf(s, yOf(s, 73.5))).toBeCloseTo(73.5, 9);
  });

  it("widens a domain to round numbers and ticks at round steps", () => {
    expect(niceDomain(45.2, 148.9, 5)).toEqual([40, 160]);
    expect(niceTicks(40, 160, 3)).toEqual([50, 100, 150]);
    expect(niceDomain(0, 0)).toEqual([-1, 1]);
    expect(niceDomain(NaN, NaN)).toEqual([0, 1]);
  });

  it("pins bars at zero and uses whole half hours for durations", () => {
    expect(niceDomain(2100, 13400, 5, true)).toEqual([0, 14000]);
    expect(niceDomain(362, 498, 5, false, DURATION_LADDER)).toEqual([360, 510]);
    expect(niceTicks(360, 510, 3, DURATION_LADDER)).toEqual([360, 420, 480]);
  });
});

describe("zoom and pan arithmetic", () => {
  const extent = { start: 0, end: 90 * 86400 };

  it("keeps the anchor at the same place on screen when zooming in", () => {
    const range = { start: 10 * 86400, end: 50 * 86400 };
    const anchor = 20 * 86400;
    const next = zoomAround(range, 2, anchor, extent);
    expect(next.end - next.start).toBeCloseTo(20 * 86400, 6);
    expect((anchor - next.start) / (next.end - next.start)).toBeCloseTo(0.25, 9);
  });

  it("resists zooming out past the data and never runs away", () => {
    let r = { ...extent };
    for (let i = 0; i < 200; i++) r = zoomAround(r, 0.8, 45 * 86400, extent);
    const span = r.end - r.start;
    expect(span).toBeGreaterThan(90 * 86400);
    expect(span).toBeLessThanOrEqual(90 * 86400 * 1.3 + 1);
    expect(clampRange(r, extent)).toEqual(extent);
  });

  it("rubber-bands a pan at the first day and settles back inside", () => {
    let r = { start: 0, end: 10 * 86400 };
    const first = panBy(r, -86400, extent);
    expect(first.start).toBe(-86400);
    const second = panBy(first, -86400, extent);
    expect(first.start - second.start).toBeLessThan(86400 / 2);
    for (let i = 0; i < 100; i++) r = panBy(r, -86400, extent);
    expect(r.start).toBeGreaterThanOrEqual(-3 * 86400 - 1);
    expect(clampRange(r, extent)).toEqual({ start: 0, end: 10 * 86400 });
  });

  it("does not zoom in past the minimum span", () => {
    const r = zoomAround({ start: 0, end: 3600 }, 100, 1800, extent);
    expect(r.end - r.start).toBe(20 * 60);
  });
});

describe("ticks that never read the same twice", () => {
  const whole = (v: number) => String(Math.round(v));

  it("leaves ticks alone when every label is different", () => {
    expect(distinctTicks(40, 160, 3, whole)).toEqual(niceTicks(40, 160, 3));
    expect(distinctTicks(0, 1, 2, (v) => v.toFixed(1))).toEqual([0, 0.5, 1]);
  });

  it("takes a coarser step when the labels cannot tell two ticks apart", () => {
    // A resting heart rate of 57 and 58 on a short lane: 57, 57.5 and 58 would read "57, 58, 58".
    expect(niceTicks(57, 58, 2).map(whole)).toEqual(["57", "58", "58"]);
    expect(distinctTicks(57, 58, 2, whole)).toEqual([57, 58]);
    expect(distinctTicks(57, 59, 4, whole)).toEqual([57, 58, 59]);
  });

  it("keeps one tick for each label when even one interval repeats a label", () => {
    expect(distinctTicks(57.2, 57.4, 2, whole)).toEqual([57.2]);
  });

  it("looks for a second tick, because one number does not make a scale", () => {
    // 71 to 89 in tens has only 80; in fives it has 75, 80 and 85.
    expect(niceTicks(71, 89, 2)).toEqual([80]);
    expect(distinctTicks(71, 89, 2, whole)).toEqual([75, 80, 85]);
    // A domain fitted to the values, not to round numbers: 69.3 to 88.7 has four fives, thinned to two.
    expect(distinctTicks(69.3, 88.7, 2, whole)).toEqual([70, 80]);
    // A finer step with too many ticks for the room is thinned evenly.
    expect(niceTicks(0.6, 1.4, 2)).toEqual([1]);
    expect(distinctTicks(0.6, 1.4, 2, (v) => v.toFixed(1))).toEqual([0.6, 1, 1.4]);
    // Where the labels cannot tell any two ticks apart, the one tick stays.
    expect(distinctTicks(57.6, 58.4, 2, whole)).toEqual([58]);
    // Two ticks or more are never touched.
    for (const [lo, hi] of [[0, 100], [40, 160], [0, 12000], [45, 50], [0, 1]] as const) expect(distinctTicks(lo, hi, 2, (v) => String(v))).toEqual(niceTicks(lo, hi, 2));
  });

  it("gives no ticks for an empty or upside-down domain, as niceTicks does", () => {
    expect(distinctTicks(5, 5, 3, whole)).toEqual([]);
    expect(distinctTicks(NaN, 5, 3, whole)).toEqual([]);
  });
});
