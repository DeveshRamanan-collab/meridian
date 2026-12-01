/**
 * "Your normal" behind a lane (src/derive/band.ts): each bin's band is the median and robust
 * spread of the bins before it over the baseline window, never including itself, and is absent
 * until the window holds enough values.
 */
import { describe, expect, it } from "vitest";
import type { SeriesSlice } from "@/contracts/types";
import { bandNeed, bandQueryProblem, bandsTotals, baselineBand, binValues, wideStart, windowBins } from "@/derive/band";

const DAY = 86400;
const WEEK = 604800;

/** A slice whose bin i holds `values[i]` as one sample (null = no data), or `n` samples summing to it. */
function slice(values: (number | null)[], o: { t0?: number; step?: number; samples?: number } = {}): SeriesSlice {
  const n = values.length;
  const t0 = o.t0 ?? 1_700_000_000;
  const step = o.step ?? DAY;
  const k = o.samples ?? 1;
  return {
    metric: "steps",
    snapshot: "s1",
    t0,
    step,
    count: Uint32Array.from(values, (v) => (v === null ? 0 : k)),
    sum: Float64Array.from(values, (v) => (v === null ? 0 : v)),
    min: new Float64Array(n),
    max: new Float64Array(n),
    last: new Float64Array(n),
    coverage: Float32Array.from(values, (v) => (v === null ? 0 : 1)),
    starts: Float64Array.from(values, (_, i) => t0 + i * step),
    unit: "count",
    maturity: "recorded_event",
  };
}

/** The tail of `wide` that starts `lead` bins in, as the asked slice. */
function tail(wide: SeriesSlice, lead: number): SeriesSlice {
  const cut = <T extends { slice(a: number): T }>(a: T) => a.slice(lead);
  return { ...wide, t0: wide.starts![lead]!, count: cut(wide.count), sum: cut(wide.sum), min: cut(wide.min), max: cut(wide.max), last: cut(wide.last), coverage: cut(wide.coverage), starts: cut(wide.starts!) };
}

const median = (a: number[]) => {
  const s = a.slice().sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

describe("the baseline band", () => {
  it("bands totals for summed measures and means for sampled ones", () => {
    const s = slice([10, null, 30], { samples: 2 });
    expect([...binValues(s, true)]).toEqual([10, NaN, 30]);
    expect([...binValues(s, false)]).toEqual([5, NaN, 15]);
    expect(["cumulative", "interval", "category"].every((k) => bandsTotals(k as never))).toBe(true);
    expect(["discrete", "derived"].some((k) => bandsTotals(k as never))).toBe(false);
  });

  it("gives each day the median and spread of the days before it, never itself", () => {
    const values = Array.from({ length: 40 }, (_, i) => ((i * 37) % 11) * 100 + 1000);
    const wide = slice(values);
    const lead = 30;
    const band = baselineBand(tail(wide, lead), wide, { total: true, baselineDays: 14 });
    expect(band.step).toBe(DAY);
    expect(band.starts.length).toBe(10);
    expect(band.starts[0]).toBe(wide.starts![lead]);
    for (let i = 0; i < 10; i++) {
      const prior = values.slice(lead + i - 14, lead + i);
      const m = median(prior);
      const spread = 1.4826 * median(prior.map((x) => Math.abs(x - m)));
      expect(band.center[i]).toBeCloseTo(m, 9);
      expect(band.low[i]).toBeCloseTo(m - spread, 9);
      expect(band.high[i]).toBeCloseTo(m + spread, 9);
    }
    // a day far above the rest moves its own band not at all, and the next day's only a little
    const spiked = values.slice();
    spiked[lead] = 1e6;
    const b2 = baselineBand(tail(slice(spiked), lead), slice(spiked), { total: true, baselineDays: 14 });
    expect(b2.center[0]).toBe(band.center[0]);
    expect(Math.abs(b2.center[1]! - band.center[1]!)).toBeLessThanOrEqual(200);
  });

  it("has no band until the window holds enough days with data, and skips days without data", () => {
    const B = 30;
    const need = bandNeed(DAY, B);
    expect(need).toBe(10);
    // no data for 5 days, then data every other day
    const values = Array.from({ length: 60 }, (_, i) => (i < 5 || i % 2 ? null : 5000 + i));
    const wide = slice(values);
    const band = baselineBand(wide, wide, { total: true, baselineDays: B });
    const firstBand = [...band.center].findIndex(Number.isFinite);
    let seen = 0;
    let expected = -1;
    for (let i = 0; i < values.length; i++) {
      if (seen >= need) {
        expected = i;
        break;
      }
      if (values[i] !== null) seen++;
    }
    expect(firstBand).toBe(expected);
    const i = 50;
    const prior = values.slice(i - B, i).filter((v): v is number => v !== null);
    expect(band.center[i]).toBe(median(prior));
  });

  it("bands weeks over the baseline in whole weeks", () => {
    expect(windowBins(WEEK, 60)).toBe(9);
    expect(bandNeed(WEEK, 60)).toBe(3);
    const values = Array.from({ length: 20 }, (_, i) => 70000 + (i % 3) * 1000);
    const wide = slice(values, { step: WEEK });
    const band = baselineBand(tail(wide, 12), wide, { total: true, baselineDays: 60 });
    expect(band.step).toBe(WEEK);
    expect(band.center[0]).toBe(median(values.slice(3, 12)));
    expect(band.words).toContain("9 weeks");
  });

  it("stops at zero for a total whose spread is wider than its median, and not for a measure that goes negative", () => {
    // mostly idle days with a few big ones: a median of 50 with a spread of 74
    const counts = [0, 0, 9000, 0, 12000, 0, 0, 300, 8000, 0, 200, 9500, 100, 0, 11000, 400];
    const wide = slice(counts);
    const band = baselineBand(tail(wide, 14), wide, { total: true, baselineDays: 14 });
    expect(band.center[0]).toBeGreaterThan(0);
    expect(band.center[0]!).toBeLessThan(1.4826 * 50 + 1); // unfloored, the first bin's band would reach below zero
    expect(Math.min(...[...band.low].filter(Number.isFinite))).toBe(0);
    expect(band.words).toContain("It stops at zero for a measure that never goes below it.");
    const signed = slice(counts.map((v, i) => (i === 3 ? -50 : v)));
    const free = baselineBand(tail(signed, 14), signed, { total: false, baselineDays: 14 });
    expect(free.low[0]!).toBeLessThan(0);
  });

  it("collapses to a line when the normal never varies, and keeps low ≤ center ≤ high", () => {
    const wide = slice(Array.from({ length: 30 }, () => 62));
    const band = baselineBand(tail(wide, 20), wide, { total: false, baselineDays: 14 });
    expect([...band.low]).toEqual([...band.center]);
    expect([...band.high]).toEqual([...band.center]);
    expect(band.center[0]).toBe(62);
    expect(band.words).toContain("daily averages");
  });

  it("starts the wide slice a window and two bins early, and refuses steps finer than a day", () => {
    expect(wideStart(1_000_000_000, DAY, 60)).toBe(1_000_000_000 - 62 * DAY);
    expect(wideStart(1_000_000_000, WEEK, 60)).toBe(1_000_000_000 - 11 * WEEK);
    expect(bandQueryProblem(DAY, undefined)).toBeNull();
    expect(bandQueryProblem(WEEK, 365)).toBeNull();
    expect(bandQueryProblem(3600, undefined)).toMatch(/day .* and week .* steps only/);
    expect(bandQueryProblem(DAY, 6)).toMatch(/7 to 365/);
    expect(bandQueryProblem(DAY, 30.5)).toMatch(/whole number/);
  });
});
