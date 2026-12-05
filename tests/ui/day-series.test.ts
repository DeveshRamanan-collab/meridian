import { describe, expect, it } from "vitest";
import type { DayTable } from "@/contracts";
import { daySeries, daysRange, marksMissingDays, spanForScope } from "@/app/charts/day-series";
import { dayStartUtc, parseIsoDate } from "@/util/tz";

const ZONE = "Australia/Sydney";

const table = (dates: string[], values: number[]): DayTable => ({
  snapshot: "s_test",
  dates,
  columns: { "hr.resting": Float64Array.from(values) },
  info: [{ id: "hr.resting", label: "Resting heart rate", unit: "count/min", family: "heart", maturity: "device_estimate" }],
});

describe("a day-table column as a daily series", () => {
  it("puts each day's stored value in its own bin and leaves unrecorded days empty", () => {
    const s = daySeries(table(["2026-11-23", "2026-11-24", "2026-11-25"], [57, NaN, 55]), "hr.resting", ZONE)!;
    expect(s.step).toBe(86400);
    expect(s.t0).toBe(dayStartUtc(ZONE, parseIsoDate("2026-11-23")));
    expect([...s.count]).toEqual([1, 0, 1]);
    expect(s.sum[0]).toBe(57);
    expect(s.min[2]).toBe(55);
    expect(s.max[2]).toBe(55);
    expect(Number.isNaN(s.sum[1]!)).toBe(true);
    expect([...s.coverage]).toEqual([1, 0, 1]);
    expect(s.unit).toBe("count/min");
    expect(s.maturity).toBe("device_estimate");
  });

  it("starts each bin at its own local midnight, across the start of daylight saving", () => {
    // Sydney clocks go forward on Sunday 4 Oct 2026, so that local day has 23 hours.
    const s = daySeries(table(["2026-10-03", "2026-10-04", "2026-10-05"], [57, 56, 55]), "hr.resting", ZONE)!;
    expect(s.starts![1]! - s.starts![0]!).toBe(86400);
    expect(s.starts![2]! - s.starts![1]!).toBe(82800);
    expect(s.starts![2]).toBe(dayStartUtc(ZONE, parseIsoDate("2026-10-05")));
  });

  it("returns null for a column the table does not have, and for an empty table", () => {
    expect(daySeries(table(["2026-11-23"], [57]), "steps", ZONE)).toBeNull();
    expect(daySeries(table([], []), "hr.resting", ZONE)).toBeNull();
  });
});

describe("the days a chart covers", () => {
  it("covers whole local days, both ends included", () => {
    const r = daysRange("2026-11-23", "2026-11-29", ZONE);
    expect(r.start).toBe(dayStartUtc(ZONE, parseIsoDate("2026-11-23")));
    expect(r.end - r.start).toBe(7 * 86400);
  });

  it("is an hour short across the start of daylight saving", () => {
    // Sydney clocks go forward on Sunday 4 Oct 2026, so that local day has 23 hours.
    const r = daysRange("2026-10-03", "2026-10-05", ZONE);
    expect(r.end - r.start).toBe(3 * 86400 - 3600);
  });

  it("shows a week with the 28 days before it", () => {
    const weekRange = () => daysRange("2026-11-23", "2026-11-29", ZONE);
    expect(spanForScope({ week: "2026-W48" }, ZONE, weekRange)).toEqual({ from: "2026-10-26", to: "2026-11-29", focus: { from: "2026-11-23", to: "2026-11-29" } });
  });

  it("shows a single day with its lead-in, and nothing for a fact without a period", () => {
    const never = () => ({ start: 0, end: 0 });
    expect(spanForScope({ date: "2026-11-25" }, ZONE, never, 14)).toEqual({ from: "2026-11-11", to: "2026-11-25", focus: { from: "2026-11-25", to: "2026-11-25" } });
    expect(spanForScope({}, ZONE, never)).toBeNull();
  });
});

describe("whether a daily chart hatches the days without a value", () => {
  it("marks a missing day where at least half the days have a value", () => {
    expect(marksMissingDays(Uint32Array.from([1, 1, 0, 1, 1, 1, 1]))).toBe(true);
    expect(marksMissingDays(Uint32Array.from([1, 0, 1, 0]))).toBe(true);
  });

  it("leaves the spaces alone where most days have none, as with a weigh-in twice a week", () => {
    expect(marksMissingDays(Uint32Array.from([1, 0, 0, 1, 0, 0, 0]))).toBe(false);
    expect(marksMissingDays(Uint32Array.from([0, 0, 0, 0]))).toBe(false);
    expect(marksMissingDays(new Uint32Array(0))).toBe(false);
  });

  it("reads a day table's column the same way", () => {
    const sparse = daySeries(table(["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27"], [NaN, 55, NaN, NaN, NaN]), "hr.resting", ZONE)!;
    const full = daySeries(table(["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27"], [54, 55, NaN, 56, 55]), "hr.resting", ZONE)!;
    expect(marksMissingDays(sparse.count)).toBe(false);
    expect(marksMissingDays(full.count)).toBe(true);
  });
});
