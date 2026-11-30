import { describe, expect, it } from "vitest";
import {
  civilFromDays,
  dayLengthSeconds,
  dayStartUtc,
  daysFromCivil,
  formatAppleDate,
  isoDate,
  isoWeekOf,
  isValidZone,
  localDayOf,
  localToUtc,
  offsetAt,
  parseAppleDate,
  parseIsoDate,
  transitionsBetween,
  utcToLocal,
  weekdayOf,
  weekStartOf,
} from "@/util/tz";

const SYD = "Australia/Sydney";

describe("civil dates", () => {
  it("round-trips every day across five centuries", () => {
    for (let n = daysFromCivil(1800, 1, 1); n < daysFromCivil(2300, 1, 1); n += 37) {
      const c = civilFromDays(n);
      expect(daysFromCivil(c.year, c.month, c.day)).toBe(n);
    }
    expect(daysFromCivil(1970, 1, 1)).toBe(0);
    expect(daysFromCivil(2000, 3, 1)).toBe(11017);
    expect(civilFromDays(19723)).toEqual({ year: 2024, month: 1, day: 1 });
  });

  it("knows weekdays and ISO weeks", () => {
    expect(weekdayOf(daysFromCivil(2026, 11, 30))).toBe(0); // a Monday
    expect(weekdayOf(daysFromCivil(2026, 11, 29))).toBe(6); // a Sunday
    expect(isoWeekOf(daysFromCivil(2026, 11, 30))).toEqual({ isoYear: 2026, week: 49 });
    expect(isoWeekOf(daysFromCivil(2021, 1, 3))).toEqual({ isoYear: 2020, week: 53 });
    expect(isoWeekOf(daysFromCivil(2024, 12, 30))).toEqual({ isoYear: 2025, week: 1 });
    expect(isoDate(weekStartOf(daysFromCivil(2026, 11, 29)))).toBe("2026-11-23");
    expect(parseIsoDate("2026-11-29")).toBe(daysFromCivil(2026, 11, 29));
    expect(parseIsoDate("29/11/2026")).toBeNaN();
  });
});

describe("zone offsets", () => {
  it("matches Sydney's summer and winter offsets", () => {
    expect(offsetAt(SYD, Date.UTC(2026, 0, 15) / 1000)).toBe(39600);
    expect(offsetAt(SYD, Date.UTC(2026, 6, 15) / 1000)).toBe(36000);
    expect(offsetAt("UTC", 0)).toBe(0);
    expect(offsetAt("America/New_York", Date.UTC(2026, 6, 15) / 1000)).toBe(-14400);
    expect(offsetAt("Asia/Kolkata", Date.UTC(2026, 6, 15) / 1000)).toBe(19800);
  });

  it("finds the exact transition seconds in 2026", () => {
    const tr = transitionsBetween(SYD, Date.UTC(2026, 0, 1) / 1000, Date.UTC(2027, 0, 1) / 1000);
    expect(tr).toHaveLength(2);
    // Daylight saving ends Sunday 5 April 2026 at 3:00 am daylight time = 16:00 UTC Saturday.
    expect(new Date(tr[0]!.at * 1000).toISOString()).toBe("2026-04-04T16:00:00.000Z");
    expect(tr[0]).toMatchObject({ before: 39600, after: 36000 });
    // It starts Sunday 4 October 2026 at 2:00 am standard time = 16:00 UTC Saturday.
    expect(new Date(tr[1]!.at * 1000).toISOString()).toBe("2026-10-03T16:00:00.000Z");
    expect(tr[1]).toMatchObject({ before: 36000, after: 39600 });
  });

  it("agrees with Intl at random instants, inside and outside the cached range", () => {
    const fmt = new Intl.DateTimeFormat("en-GB", {
      timeZone: SYD,
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
      day: "2-digit",
    });
    let x = 12345;
    for (let i = 0; i < 2000; i++) {
      x = (Math.imul(x, 1103515245) + 12345) >>> 0;
      const t = Date.UTC(1975, 0, 1) / 1000 + (x % (90 * 365 * 86400));
      const l = utcToLocal(SYD, t);
      const parts = Object.fromEntries(fmt.formatToParts(t * 1000).map((p) => [p.type, p.value]));
      expect(`${l.day}:${l.hour}:${l.minute}`).toBe(`${+parts.day!}:${+parts.hour!}:${+parts.minute!}`);
    }
  });

  it("rejects unknown zones", () => {
    expect(isValidZone(SYD)).toBe(true);
    expect(isValidZone("Mars/Olympus_Mons")).toBe(false);
  });
});

describe("local days in Sydney", () => {
  it("has a 25-hour day when daylight saving ends and a 23-hour day when it starts", () => {
    expect(dayLengthSeconds(SYD, daysFromCivil(2026, 4, 5))).toBe(90000);
    expect(dayLengthSeconds(SYD, daysFromCivil(2026, 10, 4))).toBe(82800);
    expect(dayLengthSeconds(SYD, daysFromCivil(2026, 6, 1))).toBe(86400);
  });

  it("assigns instants to the right local day on both sides of a transition", () => {
    const d = daysFromCivil(2026, 4, 5);
    const start = dayStartUtc(SYD, d);
    expect(new Date(start * 1000).toISOString()).toBe("2026-04-04T13:00:00.000Z");
    expect(localDayOf(SYD, start)).toBe(d);
    expect(localDayOf(SYD, start - 1)).toBe(d - 1);
    expect(localDayOf(SYD, start + 90000 - 1)).toBe(d);
    expect(localDayOf(SYD, start + 90000)).toBe(d + 1);
  });

  it("resolves repeated and missing wall-clock times", () => {
    // 2:30 am on 5 April 2026 happens twice; the first is still daylight time (+11).
    const twice = localToUtc(SYD, 2026, 4, 5, 2, 30);
    expect(new Date(twice * 1000).toISOString()).toBe("2026-04-04T15:30:00.000Z");
    // 2:30 am on 4 October 2026 never happens; it lands 30 minutes past the gap, at 3:30 am +11.
    const never = localToUtc(SYD, 2026, 10, 4, 2, 30);
    expect(new Date(never * 1000).toISOString()).toBe("2026-10-03T16:30:00.000Z");
    expect(utcToLocal(SYD, never)).toMatchObject({ hour: 3, minute: 30, offset: 39600 });
    // Ordinary times round-trip.
    const t = localToUtc(SYD, 2026, 11, 29, 7, 14, 23);
    expect(utcToLocal(SYD, t)).toMatchObject({ year: 2026, month: 11, day: 29, hour: 7, minute: 14, second: 23 });
  });
});

describe("Apple date text", () => {
  it("parses and formats the export's date format", () => {
    const p = parseAppleDate("2026-11-29 07:14:23 +1100")!;
    expect(new Date(p.utc * 1000).toISOString()).toBe("2026-11-28T20:14:23.000Z");
    expect(p.offset).toBe(39600);
    expect(formatAppleDate(p.utc, p.offset)).toBe("2026-11-29 07:14:23 +1100");
    expect(formatAppleDate(p.utc, -12600)).toBe("2026-11-28 16:44:23 -0330");
    expect(parseAppleDate("2026-11-29T07:14:23Z")).toBeNull();
  });
});
