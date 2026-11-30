import { describe, expect, it } from "vitest";
import type { DayTable } from "@/contracts/types";
import { thinCoverageDays, THIN_HOURS } from "@/derive/thin";
import { isoDate, parseIsoDate } from "@/util/tz";

const START = parseIsoDate("2026-03-01");

/** A day table of heart-rate coverage from hours a day (NaN for a day with nothing). */
function table(hours: number[]): DayTable {
  return {
    snapshot: "s",
    dates: hours.map((_, i) => isoDate(START + i)),
    columns: { "cov.heart": Float64Array.from(hours, (h) => h / 24) },
    info: [],
  };
}

const all = (t: DayTable, exportDay = START + t.dates.length - 1) => thinCoverageDays(t, { from: t.dates[0]!, to: t.dates.at(-1)!, exportDay });

describe("days with thin coverage", () => {
  it("flags a day with four or more hours fewer than usual, and not three", () => {
    const h = Array.from({ length: 40 }, () => 23);
    h[20] = 23 - THIN_HOURS; // a night on the charger
    h[25] = 20; // three hours short
    h[30] = 0; // the watch left at home
    expect(all(table(h))).toEqual([isoDate(START + 20), isoDate(START + 30)]);
  });

  it("judges nobody who does not wear a watch most of the day and night", () => {
    const h = Array.from({ length: 40 }, () => 14);
    h[20] = 2;
    expect(all(table(h))).toEqual([]);
  });

  it("needs a week of history before a day, and leaves the export's own day out", () => {
    const h = Array.from({ length: 20 }, () => 23);
    h[5] = 10; // only five days before it
    h[19] = 9; // the export day, still in progress
    expect(all(table(h))).toEqual([]);
    expect(all(table(h), START + 30)).toEqual([isoDate(START + 19)]);
  });

  it("only judges the affected days within the window before the export", () => {
    const h = Array.from({ length: 200 }, () => 22);
    h[50] = 10;
    h[150] = 10;
    h[180] = 10;
    const t = table(h);
    const exportDay = START + 199;
    expect(thinCoverageDays(t, { from: t.dates[0]!, to: t.dates[199]!, exportDay })).toEqual([isoDate(START + 150), isoDate(START + 180)]);
    expect(thinCoverageDays(t, { from: isoDate(START + 170), to: t.dates[199]!, exportDay })).toEqual([isoDate(START + 180)]);
    expect(thinCoverageDays(t, { from: t.dates[0]!, to: t.dates[199]!, exportDay, window: 365 })).toEqual([isoDate(START + 50), isoDate(START + 150), isoDate(START + 180)]);
  });

  it("is empty without heart-rate coverage", () => {
    expect(thinCoverageDays({ snapshot: "s", dates: [], columns: {}, info: [] }, { from: "2026-03-01", to: "2026-03-09", exportDay: START + 9 })).toEqual([]);
  });
});
