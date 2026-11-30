import { describe, expect, it } from "vitest";
import { chooseStep, timeTicks } from "../../../src/ui/charts/ticks";
import { dayStartUtc, daysFromCivil, utcToLocal } from "../../../src/util/tz";

const ZONE = "Australia/Sydney";
const day = (y: number, m: number, d: number) => dayStartUtc(ZONE, daysFromCivil(y, m, d));
const labels = (r: { ticks: { label: string }[] }) => r.ticks.map((t) => t.label.replace(/\s/g, " "));
const gaps = (r: { ticks: { t: number }[] }) => r.ticks.slice(1).map((t, i) => t.t - r.ticks[i]!.t);

describe("time ticks", () => {
  it("chooses a step that keeps labels apart, from minutes to years", () => {
    expect(chooseStep({ start: 0, end: 3600 }, 900)).toEqual({ unit: "minute", every: 5 });
    expect(chooseStep({ start: 0, end: 86400 }, 900)).toEqual({ unit: "hour", every: 3 });
    expect(chooseStep({ start: 0, end: 7 * 86400 }, 900)).toEqual({ unit: "day", every: 1 });
    expect(chooseStep({ start: 0, end: 90 * 86400 }, 1200)).toEqual({ unit: "week", every: 1 });
    expect(chooseStep({ start: 0, end: 90 * 86400 }, 300)).toEqual({ unit: "month", every: 1 });
    expect(chooseStep({ start: 0, end: 3650 * 86400 }, 900)).toEqual({ unit: "year", every: 1 });
  });

  it("writes no 2 am on the Sydney day the clocks go forward (4 Oct 2026, 23 hours)", () => {
    const range = { start: day(2026, 10, 4), end: day(2026, 10, 5) };
    expect(range.end - range.start).toBe(23 * 3600);
    const r = timeTicks(range, 1840, ZONE);
    expect(r.unit).toBe("hour");
    expect(r.every).toBe(1);
    const text = labels(r);
    expect(text.slice(0, 4)).toEqual(["Sun 4", "1 am", "3 am", "4 am"]);
    expect(text).not.toContain("2 am");
    expect(text[text.length - 1]).toBe("Mon 5");
    expect(r.ticks).toHaveLength(24);
    expect(new Set(gaps(r))).toEqual(new Set([3600]));
    expect(r.ticks[0]!.major).toBe(true);
    for (const t of r.ticks) expect(utcToLocal(ZONE, t.t).minute).toBe(0);
  });

  it("writes 2 am once on the day the clocks go back (5 Apr 2026, 25 hours)", () => {
    const range = { start: day(2026, 4, 5), end: day(2026, 4, 6) };
    expect(range.end - range.start).toBe(25 * 3600);
    const r = timeTicks(range, 2000, ZONE);
    const text = labels(r);
    expect(text.filter((l) => l === "2 am")).toHaveLength(1);
    expect(r.ticks).toHaveLength(25);
    expect(gaps(r).every((g) => g > 0)).toBe(true);
    expect(gaps(r).filter((g) => g === 7200)).toHaveLength(1);
  });

  it("puts day ticks on local midnight on both sides of a daylight-saving change", () => {
    const r = timeTicks({ start: day(2026, 10, 1), end: day(2026, 10, 8) }, 700, ZONE);
    expect(r.unit).toBe("day");
    expect(labels(r).slice(0, 5)).toEqual(["1 Oct", "Fri 2", "Sat 3", "Sun 4", "Mon 5"]);
    expect(gaps(r)).toEqual([86400, 86400, 86400, 82800, 86400, 86400, 86400]);
    for (const t of r.ticks) expect(utcToLocal(ZONE, t.t).secondOfDay).toBe(0);
  });

  it("three-hour ticks stay on the wall clock across the change", () => {
    const r = timeTicks({ start: day(2026, 10, 3), end: day(2026, 10, 6) }, 1800, ZONE);
    expect(r).toMatchObject({ unit: "hour", every: 3 });
    for (const t of r.ticks) expect(utcToLocal(ZONE, t.t).hour % 3).toBe(0);
    expect(labels(r).slice(8, 11)).toEqual(["Sun 4", "3 am", "6 am"]);
  });

  it("labels weeks, months and years", () => {
    const weeks = timeTicks({ start: day(2026, 9, 2), end: day(2026, 12, 1) }, 1200, ZONE);
    expect(labels(weeks).slice(0, 3)).toEqual(["7 Sep", "14 Sep", "21 Sep"]);
    const months = timeTicks({ start: day(2026, 9, 2), end: day(2026, 12, 1) }, 300, ZONE);
    expect(labels(months)).toEqual(["Oct", "Nov", "Dec"]);
    const quarters = timeTicks({ start: day(2025, 6, 1), end: day(2027, 6, 1) }, 600, ZONE);
    expect(labels(quarters)).toEqual(["Jul", "Oct", "2026", "Apr", "Jul", "Oct", "2027", "Apr"]);
    expect(quarters.ticks[2]!.major).toBe(true);
    const years = timeTicks({ start: day(2019, 3, 1), end: day(2026, 12, 1) }, 800, ZONE);
    expect(labels(years)).toEqual(["2020", "2021", "2022", "2023", "2024", "2025", "2026"]);
  });

  it("returns nothing for an empty range or no width", () => {
    expect(timeTicks({ start: 5, end: 5 }, 500, ZONE).ticks).toEqual([]);
    expect(timeTicks({ start: 0, end: 86400 }, 0, ZONE).ticks).toEqual([]);
  });
});
