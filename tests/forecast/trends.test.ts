/**
 * Trend lines carried on into the coming weeks (NOTES K5): the line, when a trend counts as
 * clear, what is carried on and how far, the band's honesty on series whose future is known,
 * and every plain reason a part is left out.
 */
import { describe, expect, it } from "vitest";
import type { CanonicalUnit } from "@/contracts/types";
import { metricTrend, noProjection, TREND_LEVEL, type TrendInput } from "@/forecast/trends";
import { createRng } from "@/util/random";
import { isoDate, parseIsoDate } from "@/util/tz";

const TO = parseIsoDate("2026-12-04");

/** A series from a map of day → value. */
function seriesOf(values: Map<number, number>): (day: number) => number {
  return (d) => values.get(d) ?? NaN;
}

/** Daily values over [from, last]: level + slope·(d − from) + AR(1) noise, every `every` days. */
function make(o: { seed: number; level: number; slopePerDay: number; sd: number; phi?: number; from: number; last: number; every?: number; jumpAt?: number; jump?: number }): Map<number, number> {
  const rng = createRng(o.seed);
  const out = new Map<number, number>();
  let e = 0;
  const phi = o.phi ?? 0.3;
  for (let d = o.from; d <= o.last; d++) {
    e = phi * e + Math.sqrt(1 - phi * phi) * o.sd * rng.normal();
    if ((d - o.from) % (o.every ?? 1) !== 0) continue;
    out.set(d, o.level + o.slopePerDay * (d - o.from) + e + (o.jumpAt !== undefined && d >= o.jumpAt ? (o.jump ?? 0) : 0));
  }
  return out;
}

function trend(values: Map<number, number>, over: Partial<TrendInput> = {}) {
  const spanDays = over.spanDays ?? 84;
  const to = over.to ?? TO;
  return metricTrend({ metric: "weight", label: "Weight", unit: "kg", series: seriesOf(values), from: to - spanDays + 1, to, spanDays, horizonDays: 28, lastDay: to, ...over });
}

describe("the line", () => {
  it("past 26 weeks, says the change over the whole span rather than a tiny weekly rate", () => {
    const t = trend(make({ seed: 4, level: 74, slopePerDay: -0.012 / 7, sd: 0.05, from: TO - 363, last: TO }), { spanDays: 364 });
    expect(t.fit!.clear).toBe(true);
    expect(t.lines[0]).toMatch(/^Weight fell by about 0\.\d kg over the 52 weeks to 4 Dec\.$/);
    const half = trend(make({ seed: 4, level: 74, slopePerDay: -0.05 / 7, sd: 0.05, from: TO - 181, last: TO }), { spanDays: 182 });
    expect(half.lines[0]).toMatch(/^Weight fell by about 0\.\d+ kg a week over the 26 weeks to 4 Dec\.$/);
  });

  it("finds a clear fall, says it in a week's terms, and carries it on along the line inside a widening band", () => {
    const t = trend(make({ seed: 1, level: 74, slopePerDay: -0.3 / 7, sd: 0.35, from: TO - 83, last: TO }));
    expect(t).toMatchObject({ metric: "weight", label: "Weight", unit: "kg", from: "2026-09-12", to: "2026-12-04", days: 84, expectedDays: 84, later: [] });
    expect(t.points).toHaveLength(84);
    const f = t.fit!;
    expect(f.clear).toBe(true);
    expect(f.p).toBeLessThan(0.05);
    expect(f.slopePerWeek.level).toBe(0.95);
    expect(f.slopePerWeek.low).toBeLessThan(-0.3);
    expect(f.slopePerWeek.high).toBeGreaterThan(-0.3);
    expect(f.slopePerWeek.high).toBeLessThan(0);
    expect(f.start.date).toBe(t.from);
    expect(f.end.date).toBe(t.to);
    expect(f.start.value - f.end.value).toBeCloseTo((-f.slopePerWeek.estimate * 83) / 7, 6);
    const p = t.projection!;
    expect(p).toMatchObject({ level: TREND_LEVEL, horizonDays: 28, carries: "line" });
    expect(p.points.map((x) => x.date)).toEqual([0, 7, 14, 21, 28].map((h) => isoDate(TO + h)));
    expect(p.points[0]!.value).toBeCloseTo(f.end.value, 9);
    expect(p.points[4]!.value).toBeCloseTo(f.end.value + (f.slopePerWeek.estimate * 28) / 7, 9);
    const widths = p.points.map((x) => x.high - x.low);
    for (let i = 1; i < widths.length; i++) expect(widths[i]!).toBeGreaterThan(widths[i - 1]!);
    for (const x of p.points) expect(x.low < x.value && x.value < x.high).toBe(true);
    expect(p.check.horizonDays).toBe(28);
    expect(p.check.days).toBe(28);
    expect(p.check.inside / p.check.days).toBeGreaterThanOrEqual(0.6);
    expect(t.withheld).toEqual({ fit: null, projection: null });
    expect(t.lines[0]).toMatch(/^Weight fell by about 0\.\d kg a week over the 12 weeks to 4 Dec\.$/);
    expect(t.lines[1]).toMatch(/^Carried on, that is about \d\d\.\d kg by 1 Jan, with 8 days in 10 between \d\d\.\d kg and \d\d\.\d kg\.$/);
    expect(t.baseline).toBeCloseTo([...t.points.map((x) => x.value)].sort((a, b) => a - b).slice(41, 43).reduce((a, b) => a + b) / 2, 9);
  });

  it("says when there is no clear trend, and then carries the usual value on flat while the band still widens both ways", () => {
    const t = trend(make({ seed: 2, level: 60, slopePerDay: 0, sd: 3, phi: 0, from: TO - 83, last: TO }), { metric: "hr.resting", label: "Resting heart rate", unit: "count/min" });
    expect(t.fit!.clear).toBe(false);
    expect(t.fit!.slopePerWeek.low).toBeLessThan(0);
    expect(t.fit!.slopePerWeek.high).toBeGreaterThan(0);
    expect(t.lines[0]).toBe("No clear trend in resting heart rate over the 12 weeks to 4 Dec: the line could as easily be flat.");
    const p = t.projection!;
    expect(p.carries).toBe("level");
    for (const x of p.points) expect(x.value).toBe(t.baseline);
    const first = p.points[0]!;
    const last = p.points.at(-1)!;
    expect(last.high - last.value).toBeGreaterThan(first.high - first.value);
    expect(last.value - last.low).toBeGreaterThan(first.value - first.low);
    expect(t.lines[1]).toMatch(/^Carried on flat at the usual \d+ bpm: by 1 Jan, 8 days in 10 would fall between \d+ bpm and \d+ bpm\.$/);
  });

  it("writes a time of day's trend as later or earlier, and never carries a time of day on", () => {
    const t = trend(make({ seed: 3, level: 23 * 60, slopePerDay: 2, sd: 20, from: TO - 83, last: TO }), { metric: "sleep.onset", label: "Sleep onset", unit: "clock" });
    expect(t.fit!.clear).toBe(true);
    expect(t.lines[0]).toMatch(/^Sleep onset moved later by about 1\d min a week over the 12 weeks to 4 Dec\.$/);
    expect(t.projection).toBeNull();
    expect(t.withheld.projection).toBe(noProjection("sleep.onset", "clock"));
    expect(t.lines[1]).toBe(t.withheld.projection);
  });
});

describe("how honest the band is", () => {
  it("holds about 8 in 10 of the days that came after, over many series with a trend, without one, and with days that run together", () => {
    let held = 0;
    let n = 0;
    let shown = 0;
    for (let seed = 0; seed < 120; seed++) {
      const slope = [0, 0.05, -0.08][seed % 3]!;
      const v = make({ seed: 100 + seed, level: 50, slopePerDay: slope, sd: 2, phi: [0, 0.4, 0.7][seed % 3]!, from: TO - 83, last: TO + 28 });
      const t = trend(v, { lastDay: TO + 28 });
      if (!t.projection) continue;
      shown++;
      const pts = t.projection.points;
      for (const x of t.later) {
        const d = parseIsoDate(x.date);
        const k = Math.max(1, pts.findIndex((q) => parseIsoDate(q.date) >= d));
        const a = pts[k - 1]!;
        const b = pts[k]!;
        const w = (d - parseIsoDate(a.date)) / (parseIsoDate(b.date) - parseIsoDate(a.date));
        n++;
        if (x.value >= a.low + w * (b.low - a.low) && x.value <= a.high + w * (b.high - a.high)) held++;
      }
    }
    expect(shown).toBeGreaterThan(100);
    expect(held / n).toBeGreaterThan(0.72);
    expect(held / n).toBeLessThan(0.9);
  });

  it("calls a flat series a clear trend rarely, even when its days run together, and finds a real one", () => {
    const rate = (phi: number, slopePerDay: number) => {
      let clear = 0;
      for (let seed = 0; seed < 200; seed++) if (trend(make({ seed: 500 + seed, level: 70, slopePerDay, sd: 0.5, phi, from: TO - 83, last: TO })).fit?.clear) clear++;
      return clear / 200;
    };
    // the daily test alone, with the Hamed–Rao correction, called about 1 in 10 of these clear at 0.3 and 1 in 6 at 0.6
    expect(rate(0.3, 0)).toBeLessThanOrEqual(0.05);
    expect(rate(0.6, 0)).toBeLessThanOrEqual(0.08);
    expect(rate(0.3, 0.15 / 7)).toBeGreaterThan(0.95);
  });

  it("does not carry on a line that a recent change has broken", () => {
    // a steady level that drops by six spreads four weeks before the end
    const t = trend(make({ seed: 5, level: 70, slopePerDay: 0, sd: 0.4, phi: 0, from: TO - 83, last: TO, jumpAt: TO - 27, jump: -2.4 }));
    expect(t.fit).not.toBeNull();
    expect(t.projection).toBeNull();
    expect(t.withheld.projection).toMatch(/^Drawn the same way from the weeks before, the band held only \d+ of the last 28 recorded days, so it is not carried on\.$/);
    expect(t.lines.at(-1)).toBe(t.withheld.projection);
  });
});

describe("what is left out, and why", () => {
  it("draws a line through one weigh-in a week and carries it on, but not through a handful of weigh-ins", () => {
    const weekly = trend(make({ seed: 6, level: 80, slopePerDay: -0.5 / 7, sd: 0.4, from: TO - 83, last: TO, every: 7 }));
    expect(weekly.days).toBe(12);
    expect(weekly.fit).not.toBeNull();
    expect(weekly.projection).not.toBeNull();
    const few = new Map([...make({ seed: 7, level: 80, slopePerDay: 0, sd: 0.4, from: TO - 83, last: TO, every: 20 })]);
    const t = trend(few);
    expect(t.days).toBe(5);
    expect(t.fit).toBeNull();
    expect(t.projection).toBeNull();
    expect(t.withheld.fit).toBe("Only 5 days have weight in the 12 weeks to 4 Dec; a trend line needs at least 8, in 4 different weeks.");
    expect(t.withheld.projection).toBe(t.withheld.fit);
    expect(t.lines).toEqual([t.withheld.fit]);
    expect(t.baseline).not.toBeNull();
  });

  it("needs readings spread over several weeks, not a burst in one", () => {
    const burst = new Map<number, number>();
    for (let d = TO - 10; d <= TO; d++) burst.set(d, 70 + (d % 3) * 0.1);
    const t = trend(burst);
    expect(t.fit).toBeNull();
    expect(t.withheld.fit).toBe("The days with weight fall in only 2 different weeks of the 12 weeks to 4 Dec; a trend line needs 4.");
  });

  it("draws the line but does not carry it on from too few weeks, or when the newest value is old", () => {
    const sparse = make({ seed: 8, level: 50, slopePerDay: 0, sd: 1, from: TO - 83, last: TO - 50 });
    const t1 = trend(sparse);
    expect(t1.fit).not.toBeNull();
    expect(t1.projection).toBeNull();
    expect(t1.withheld.projection).toBe("A line is carried on only from values in at least 8 different weeks; weight has values in 5 of the 12 weeks.");
    const old = make({ seed: 9, level: 50, slopePerDay: 0, sd: 1, from: TO - 83, last: TO - 20 });
    const t2 = trend(old);
    expect(t2.fit).not.toBeNull();
    expect(t2.withheld.projection).toBe("The newest weight is from 14 Nov, more than two weeks before 4 Dec, so it is not carried on.");
  });

  it("never carries on a rating or a column about the recording, and fits nothing to the recording", () => {
    const v = make({ seed: 10, level: 5, slopePerDay: 0, sd: 1, from: TO - 83, last: TO });
    const fog = trend(v, { metric: "log.fog", label: "Afternoon fog", unit: "score" });
    expect(fog.fit).not.toBeNull();
    expect(fog.withheld.projection).toBe("Your own ratings and logs are not carried on: a line would soon run off the scale you rate on.");
    const cov = trend(v, { metric: "cov.sleep", label: "Sleep recorded", unit: "none" });
    expect(cov.fit).toBeNull();
    expect(cov.projection).toBeNull();
    expect(cov.withheld.fit).toBe("This column counts how much was recorded, which is not something to carry on.");
    expect(noProjection("weight", "kg")).toBeNull();
    expect(noProjection("steps", "count")).toBeNull();
  });

  it("says when nothing was recorded at all", () => {
    const t = trend(new Map());
    expect(t).toMatchObject({ days: 0, points: [], baseline: null, fit: null, projection: null });
    expect(t.lines).toEqual(["Nothing was recorded for weight in the 12 weeks to 4 Dec."]);
  });
});

describe("how far and from when", () => {
  it("carries the line on at most a third of the span, with a last point on the horizon's own day", () => {
    const v = make({ seed: 11, level: 50, slopePerDay: 0.1, sd: 1, from: TO - 83, last: TO });
    const t = trend(v, { spanDays: 63 });
    expect(t.projection!.horizonDays).toBe(21);
    expect(t.lines[0]).toMatch(/over the 9 weeks to 4 Dec\.$/);
    const odd = trend(v, { horizonDays: 10 });
    expect(odd.projection!.points.map((x) => x.date)).toEqual([0, 7, 10].map((h) => isoDate(TO + h)));
    const none = trend(v, { horizonDays: 0 });
    expect(none.projection).toBeNull();
    expect(none.withheld.projection).toBe("No days ahead were asked for.");
  });

  it("returns the recorded days after a past end, up to the horizon, for drawing as hollow dots", () => {
    const v = make({ seed: 12, level: 50, slopePerDay: 0.05, sd: 1, from: TO - 120, last: TO });
    const past = TO - 21;
    const t = trend(v, { to: past, lastDay: TO });
    expect(t.to).toBe(isoDate(past));
    expect(t.later.map((x) => x.date)).toEqual(Array.from({ length: 21 }, (_, i) => isoDate(past + 1 + i)));
    expect(t.later[0]!.value).toBe(v.get(past + 1));
  });

  it("keeps a band inside what the unit allows", () => {
    const v = make({ seed: 13, level: 98.5, slopePerDay: 0.02, sd: 1.2, from: TO - 83, last: TO });
    const t = trend(v, { metric: "spo2", label: "Blood oxygen", unit: "%" as CanonicalUnit });
    for (const x of t.projection?.points ?? []) expect(x.high).toBeLessThanOrEqual(100);
    const steps = trend(make({ seed: 14, level: 900, slopePerDay: -15, sd: 600, from: TO - 83, last: TO }), { metric: "steps", label: "Daily steps", unit: "count" });
    for (const x of steps.projection?.points ?? []) expect(x.low).toBeGreaterThanOrEqual(0);
    expect(steps.lines.at(-1)).toMatch(/ steps\.$/);
  });
});
