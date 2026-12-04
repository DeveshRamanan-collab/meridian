/**
 * Calendar files for What if?'s calendar input (PLAN.md 21.7, X3; NOTES L11): zones, all-day
 * events, the repeats classes and shifts use, excluded and moved occurrences, and untrusted text.
 */
import { describe, expect, it } from "vitest";
import { cleanText, occurrences, parseDuration, parseIcs, parseRepeat, zoneOf } from "@/ingest/ics";
import { daysFromCivil, localToUtc } from "@/util/tz";

const SYD = "Australia/Sydney";
const cal = (...events: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", "X-WR-CALNAME:Uni", ...events.flatMap((e) => ["BEGIN:VEVENT", ...e.trim().split("\n").map((l) => l.trim()), "END:VEVENT"]), "END:VCALENDAR"].join("\r\n");
const syd = (y: number, mo: number, d: number, h = 0, mi = 0) => localToUtc(SYD, y, mo, d, h, mi);
/** Monday 8 March 2027 to the Monday after, in Sydney. */
const WEEK = { from: syd(2027, 3, 8), to: syd(2027, 3, 15) };

describe("calendar files", () => {
  it("reads a timed event in its zone, in UTC and floating, with DTEND or DURATION", () => {
    const p = parseIcs(
      cal(
        `UID:a\nSUMMARY:Lecture\\, week 2\nLOCATION:Building 1\nDTSTART;TZID=Australia/Sydney:20270308T090000\nDTEND;TZID=Australia/Sydney:20270308T110000`,
        `UID:b\nSUMMARY:Call\nDTSTART:20270309T230000Z\nDURATION:PT30M`,
        `UID:c\nSUMMARY:Floating\nDTSTART:20270310T180000\nDTEND:20270310T190000`,
      ),
    );
    expect(p.name).toBe("Uni");
    expect(p.series.map((s) => [s.title, s.location, s.calendar, s.zone, s.durationSec])).toEqual([
      ["Lecture, week 2", "Building 1", "Uni", SYD, 7200],
      ["Call", "", "Uni", "UTC", 1800],
      ["Floating", "", "Uni", null, 3600],
    ]);
    const [a, b, c] = p.series.map((s) => occurrences(s, WEEK.from, WEEK.to, SYD));
    expect(a).toEqual([{ start: syd(2027, 3, 8, 9), end: syd(2027, 3, 8, 11), day: daysFromCivil(2027, 3, 8) }]);
    expect(b![0]!.start).toBe(Date.UTC(2027, 2, 9, 23) / 1000);
    expect(c![0]!.start).toBe(syd(2027, 3, 10, 18)); // floating: the plan's zone
  });

  it("expands weekly classes on their weekdays, keeping the wall clock across a daylight-saving change", () => {
    const p = parseIcs(cal(`UID:w\nSUMMARY:Tutorial\nDTSTART;TZID=Australia/Sydney:20260302T140000\nDTEND;TZID=Australia/Sydney:20260302T150000\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20260601T000000Z`));
    const s = p.series[0]!;
    expect(s.repeat).toEqual({ freq: "WEEKLY", interval: 1, byDay: [0, 2], count: null, until: Date.UTC(2026, 5, 1) / 1000 });
    // Sydney's clocks went back on Sunday 5 April 2026: the class stays at 14:00
    const after = occurrences(s, syd(2026, 4, 6), syd(2026, 4, 13), SYD);
    expect(after.map((o) => o.start)).toEqual([syd(2026, 4, 6, 14), syd(2026, 4, 8, 14)]);
    expect(after.every((o) => o.end - o.start === 3600)).toBe(true);
    // no occurrence after UNTIL
    expect(occurrences(s, syd(2026, 6, 1), syd(2026, 6, 30), SYD)).toEqual([]);
  });

  it("honours an interval, a count, excluded dates, and a moved or cancelled occurrence", () => {
    const p = parseIcs(
      cal(
        `UID:fort\nSUMMARY:Shift\nDTSTART;TZID=Australia/Sydney:20270301T170000\nDTEND;TZID=Australia/Sydney:20270301T230000\nRRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=3`,
        `UID:daily\nSUMMARY:Standup\nDTSTART;TZID=Australia/Sydney:20270308T090000\nDURATION:PT15M\nRRULE:FREQ=DAILY;COUNT=5\nEXDATE;TZID=Australia/Sydney:20270309T090000`,
        `UID:daily\nRECURRENCE-ID;TZID=Australia/Sydney:20270310T090000\nSUMMARY:Standup (moved)\nDTSTART;TZID=Australia/Sydney:20270310T100000\nDURATION:PT15M`,
        `UID:daily\nRECURRENCE-ID;TZID=Australia/Sydney:20270311T090000\nSTATUS:CANCELLED\nDTSTART;TZID=Australia/Sydney:20270311T090000`,
      ),
    );
    const [shift, standup, moved] = p.series;
    // every second week from 1 March, three times: 1, 15 and 29 March
    expect(occurrences(shift!, syd(2027, 2, 22), syd(2027, 4, 30), SYD).map((o) => o.start)).toEqual([syd(2027, 3, 1, 17), syd(2027, 3, 15, 17), syd(2027, 3, 29, 17)]);
    // five days from Monday 8 March; Tuesday excluded, Wednesday moved, Thursday cancelled
    expect(occurrences(standup!, WEEK.from, WEEK.to, SYD).map((o) => o.start)).toEqual([syd(2027, 3, 8, 9), syd(2027, 3, 12, 9)]);
    expect(occurrences(moved!, WEEK.from, WEEK.to, SYD).map((o) => o.start)).toEqual([syd(2027, 3, 10, 10)]);
    expect(p.skipped).toEqual([{ reason: "cancelled", count: 1 }]);
  });

  it("reads all-day events by date, and counts what it leaves out", () => {
    const p = parseIcs(
      cal(
        `UID:x\nSUMMARY:Exams\nDTSTART;VALUE=DATE:20270310\nDTEND;VALUE=DATE:20270312`,
        `UID:f\nSUMMARY:Lunch?\nTRANSP:TRANSPARENT\nDTSTART:20270308T120000Z\nDURATION:PT1H`,
        `UID:m\nSUMMARY:Rent\nDTSTART;VALUE=DATE:20270301\nRRULE:FREQ=MONTHLY;BYMONTHDAY=1`,
        `UID:z\nSUMMARY:Somewhere\nDTSTART;TZID=Mars/Olympus:20270309T080000\nDURATION:PT1H`,
        `UID:bad\nSUMMARY:No start`,
      ),
    );
    const exams = p.series.find((s) => s.title === "Exams")!;
    expect(exams).toMatchObject({ allDay: true, durationSec: 2 * 86400, zone: null });
    expect(occurrences(exams, WEEK.from, WEEK.to, SYD)).toEqual([{ start: syd(2027, 3, 10), end: syd(2027, 3, 12), day: daysFromCivil(2027, 3, 10) }]);
    expect(p.series.find((s) => s.title === "Rent")!.repeat).toBeNull(); // first time only
    expect(p.series.find((s) => s.title === "Somewhere")!.zone).toBeNull();
    expect(p.skipped.sort((a, b) => a.reason.localeCompare(b.reason))).toEqual([
      { reason: "a time zone Meridian does not know, read in the plan's zone", count: 1 },
      { reason: "marked free in the calendar", count: 1 },
      { reason: "no readable start", count: 1 },
      { reason: "repeats monthly: only its first time is used", count: 1 },
    ]);
  });

  it("unfolds long lines, keeps quoted parameters, and treats every word as plain text", () => {
    const p = parseIcs(
      [
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT",
        'DTSTART;TZID="AUS Eastern Standard Time":20270308T090000',
        "DURATION:PT1H",
        "SUMMARY:<img src=x onerror=alert(1)> a very long",
        "  title\u0007 that continues",
        "BEGIN:VALARM",
        "SUMMARY:not the event's title",
        "END:VALARM",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\n"),
    );
    expect(p.series).toHaveLength(1);
    expect(p.series[0]!.title).toBe("<img src=x onerror=alert(1)> a very long title that continues");
    expect(p.series[0]!.zone).toBe(SYD);
    expect(cleanText("x".repeat(500))).toHaveLength(200);
    expect(cleanText("a‮b")).toBe("a b");
    expect(() => parseIcs("hello")).toThrow(/not a calendar file/);
  });

  it("reads zone names, durations and repeats the way calendars write them", () => {
    expect(zoneOf("/mozilla.org/20050126_1/Europe/London")).toBe("Europe/London");
    expect(zoneOf("Pacific Standard Time")).toBe("America/Los_Angeles");
    expect(zoneOf("Nowhere")).toBeNull();
    expect([parseDuration("PT1H30M"), parseDuration("P1D"), parseDuration("P2W"), parseDuration("-PT1H"), parseDuration("P")]).toEqual([5400, 86400, 1209600, null, null]);
    expect(parseRepeat("FREQ=WEEKLY;BYDAY=1MO", SYD)).toBe("repeats on numbered weekdays");
    expect(parseRepeat("FREQ=YEARLY", SYD)).toBe("repeats yearly");
    expect(parseRepeat("FREQ=DAILY;UNTIL=20270310", SYD)).toMatchObject({ freq: "DAILY", until: syd(2027, 3, 10, 23, 59) + 59 });
  });
});
