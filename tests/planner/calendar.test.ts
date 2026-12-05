/**
 * Calendar input for What if? (PLAN.md 21.7, X3; NOTES L11): next week's events sorted by the
 * rules into categories and laid onto the plan week as blocks the arithmetic accepts, from a
 * calendar file and from Apple Calendar's events, with titles left out unless kept.
 */
import { describe, expect, it } from "vitest";
import type { CalendarEventInput, CalendarRule } from "@/contracts";
import { planArithmetic, checkBlocks } from "@/planner/arithmetic";
import { CalendarRuleStore, DEFAULT_CALENDAR_RULES, RULES_PATH, calendarWeek, categorize, checkCalendarRules, ruleMatches } from "@/planner/calendar";
import { MemoryFs, writeAtomic } from "@/store/fs";
import { localToUtc } from "@/util/tz";

const SYD = "Australia/Sydney";
const WEEK = "2027-W10"; // Monday 8 March 2027
const syd = (mo: number, d: number, h = 0, mi = 0) => localToUtc(SYD, 2027, mo, d, h, mi);
const cal = (...events: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", "X-WR-CALNAME:Uni", ...events.flatMap((e) => ["BEGIN:VEVENT", ...e.trim().split("\n").map((l) => l.trim()), "END:VEVENT"]), "END:VCALENDAR"].join("\r\n");
const at = (d: number, h: number, m = 0) => d * 1440 + h * 60 + m; // plan minute: day 0 is Monday

const FILE = cal(
  `UID:lec\nSUMMARY:COMP1511 Lecture\nLOCATION:Ainsworth G03\nDTSTART;TZID=Australia/Sydney:20270301T090000\nDTEND;TZID=Australia/Sydney:20270301T110000\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=20`,
  `UID:shift\nSUMMARY:Night shift\nDTSTART;TZID=Australia/Sydney:20270312T220000\nDTEND;TZID=Australia/Sydney:20270313T060000`,
  `UID:exams\nSUMMARY:Final exams\nDTSTART;VALUE=DATE:20270310\nDTEND;VALUE=DATE:20270312`,
  `UID:dinner\nSUMMARY:Dinner with Sam\nDTSTART;TZID=Australia/Sydney:20270313T190000\nDTEND;TZID=Australia/Sydney:20270313T210000`,
  `UID:dinner-copy\nSUMMARY:dinner with sam\nDTSTART;TZID=Australia/Sydney:20270313T190000\nDTEND;TZID=Australia/Sydney:20270313T210000`,
  `UID:collab\nSUMMARY:Collaborate on project\nDTSTART;TZID=Australia/Sydney:20270311T140000\nDTEND;TZID=Australia/Sydney:20270311T150000`,
  `UID:dentist\nSUMMARY:Dentist\nDTSTART;TZID=Australia/Sydney:20270311T143000\nDTEND;TZID=Australia/Sydney:20270311T153000`,
  `UID:party\nSUMMARY:Birthday party\nDTSTART;TZID=Australia/Sydney:20270307T220000\nDTEND;TZID=Australia/Sydney:20270308T010000`,
  `UID:gone\nSUMMARY:Lab\nSTATUS:CANCELLED\nDTSTART;TZID=Australia/Sydney:20270309T100000\nDURATION:PT2H`,
  `UID:later\nSUMMARY:Lecture\nDTSTART;TZID=Australia/Sydney:20270316T090000\nDURATION:PT1H`,
);

describe("calendar rules", () => {
  it("match words at the start of a word, ignoring case and accents", () => {
    expect(ruleMatches("lab", "Lab 3")).toBe(true);
    expect(ruleMatches("lab", "Chemistry labs")).toBe(true);
    expect(ruleMatches("lab", "Collaborate")).toBe(false);
    expect(ruleMatches("test", "Latest news")).toBe(false);
    expect(ruleMatches("on call", "On  call (weekend)")).toBe(true);
    expect(ruleMatches("cafe", "Café with Jo")).toBe(true);
    expect(ruleMatches("gp", "GP-review")).toBe(true);
    expect(ruleMatches("  ", "anything")).toBe(false);
  });

  it("choose the first rule that matches, so an exam in a class's name is an exam", () => {
    const e = (title: string, location = "", calendar = "") => ({ title, location, calendar });
    expect(categorize(e("Lecture"), DEFAULT_CALENDAR_RULES).category).toBe("class");
    expect(categorize(e("Lab exam"), DEFAULT_CALENDAR_RULES).category).toBe("exam");
    expect(categorize(e("Coffee"), DEFAULT_CALENDAR_RULES)).toEqual({ category: "other", rule: null });
    const mine: CalendarRule[] = [{ field: "calendar", contains: "Work", category: "shift" }, { field: "location", contains: "gym", category: "social" }];
    expect(categorize(e("Stocktake", "", "Work"), mine)).toEqual({ category: "shift", rule: 0 });
    expect(categorize(e("Spin", "Uni Gym"), mine)).toEqual({ category: "social", rule: 1 });
  });

  it("are checked, and kept in the vault, with the defaults until you save your own", async () => {
    expect(checkCalendarRules(DEFAULT_CALENDAR_RULES)).toBeNull();
    expect(checkCalendarRules("exam")).toMatch(/list/);
    expect(checkCalendarRules([{ field: "notes", contains: "x", category: "class" }])).toMatch(/field/);
    expect(checkCalendarRules([{ field: "title", contains: " ", category: "class" }])).toMatch(/words/);
    expect(checkCalendarRules([{ field: "title", contains: "x", category: "nap" }])).toMatch(/category/);
    expect(checkCalendarRules(Array(101).fill(DEFAULT_CALENDAR_RULES[0]))).toMatch(/at most 100/);
    const fs = new MemoryFs();
    const store = new CalendarRuleStore(fs);
    const d = await store.get();
    expect(d).toEqual(DEFAULT_CALENDAR_RULES);
    d[0]!.contains = "changed";
    expect((await store.get())[0]!.contains).toBe("exam"); // a copy, never the defaults themselves
    expect(await store.set([{ field: "title", contains: "  standup ", category: "shift" }])).toEqual([{ field: "title", contains: "standup", category: "shift" }]);
    expect(await store.get()).toEqual([{ field: "title", contains: "standup", category: "shift" }]);
    await expect(store.set([{ field: "title", contains: "", category: "shift" }])).rejects.toThrow(/words/);
    await writeAtomic(fs, RULES_PATH, "{not json");
    expect(await store.get()).toEqual(DEFAULT_CALENDAR_RULES);
  });
});

describe("a calendar file laid onto the plan week", () => {
  const w = calendarWeek({ week: WEEK, zone: SYD, source: { kind: "ics", text: FILE }, rules: DEFAULT_CALENDAR_RULES });

  it("makes one block per timed event in the week, in plan minutes, by category", () => {
    expect(w).toMatchObject({ week: WEEK, zone: SYD, calendar: "Uni" });
    expect(w.blocks).toEqual([
      // the party started on Sunday evening and runs into Monday: kept, before Monday 00:00
      { id: "cal-1", kind: "commitment", start: -120, end: 60, locked: false, source: "calendar", label: "Social" },
      { id: "cal-2", kind: "class", start: at(0, 9), end: at(0, 11), locked: true, source: "calendar", label: "Class" },
      { id: "cal-3", kind: "class", start: at(2, 9), end: at(2, 11), locked: true, source: "calendar", label: "Class" },
      { id: "cal-4", kind: "commitment", start: at(3, 14), end: at(3, 15), locked: true, source: "calendar", label: "Commitment" },
      { id: "cal-5", kind: "commitment", start: at(3, 14, 30), end: at(3, 15, 30), locked: true, source: "calendar", label: "Appointment" },
      // a night shift crosses midnight into Saturday
      { id: "cal-6", kind: "shift", start: at(4, 22), end: at(5, 6), locked: true, source: "calendar", label: "Shift" },
      // social plans stay movable
      { id: "cal-7", kind: "commitment", start: at(5, 19), end: at(5, 21), locked: false, source: "calendar", label: "Social" },
    ]);
    expect(checkBlocks(w.blocks)).toBeNull();
  });

  it("marks the days of all-day events, and leaves titles out", () => {
    expect(w.dayCategories).toEqual([
      { date: "2027-03-10", categories: ["exam"] },
      { date: "2027-03-11", categories: ["exam"] },
    ]);
    const exam = w.events.find((e) => e.allDay)!;
    expect(exam).toMatchObject({ blockId: null, category: "exam", start: at(2, 0), end: at(4, 0), title: null, location: null });
    expect(w.events.every((e) => e.title === null && e.location === null)).toBe(true);
    expect(JSON.stringify(w)).not.toMatch(/COMP1511|Ainsworth|Sam|Dentist|Collaborate/);
    expect(w.events.find((e) => e.blockId === "cal-6")!.text).toBe("Shift: Fri 10:00\u2009pm to Sat 6:00\u2009am (8 h 00 min), locked.");
    expect(w.events.find((e) => e.blockId === "cal-7")!.text).toBe("Social: Sat 7:00\u2009pm to Sat 9:00\u2009pm (2 h 00 min), movable.");
    expect(w.lines).toEqual([
      "7 events this week became blocks: 2 classes, 1 shift, 2 social events, 1 appointment, 1 commitment.",
      "All day: Exam: all day Wed, Thu (exam).",
      "Titles and locations were left out; each block is named by its category.",
      '1 event matched no rule and is "other": edit the rules to sort it.',
      "Left out or read approximately: cancelled (1).",
      "Left out or read approximately: the same event listed twice (1).",
    ]);
    expect(w.skipped).toEqual([
      { reason: "cancelled", count: 1 },
      { reason: "the same event listed twice", count: 1 },
    ]);
  });

  it("gives the arithmetic blocks it accepts, and two events at once are a conflict", () => {
    const a = planArithmetic({ week: WEEK, zone: SYD, blocks: w.blocks });
    expect(a.conflicts).toHaveLength(1);
    expect(a.conflicts[0]).toMatchObject({ a: "cal-4", b: "cal-5", kind: "overlap", minutes: 30, locked: true });
    expect(a.totals.class).toBe(240);
    expect(a.totals.shift).toBe(480);
  });

  it("keeps titles and locations as plain text when asked", () => {
    const k = calendarWeek({ week: WEEK, zone: SYD, source: { kind: "ics", text: FILE, name: "ignored, the file names itself" }, rules: DEFAULT_CALENDAR_RULES, keepTitles: true });
    expect(k.blocks.map((b) => b.label)).toEqual(["Birthday party", "COMP1511 Lecture", "COMP1511 Lecture", "Collaborate on project", "Dentist", "Night shift", "Dinner with Sam"]);
    expect(k.events.find((e) => e.blockId === "cal-2")).toMatchObject({ title: "COMP1511 Lecture", location: "Ainsworth G03", text: "COMP1511 Lecture: Mon 9:00\u2009am to Mon 11:00\u2009am (2 h 00 min), class, locked." });
    expect(k.lines).toContain("Titles and locations are kept as your calendar wrote them.");
  });

  it("uses your own rules", () => {
    const mine: CalendarRule[] = [{ field: "title", contains: "collaborate", category: "class" }];
    const m = calendarWeek({ week: WEEK, zone: SYD, source: { kind: "ics", text: FILE }, rules: mine });
    expect(m.events.filter((e) => !e.allDay).map((e) => e.category)).toEqual(["other", "other", "other", "class", "other", "other", "other"]);
    expect(m.events.find((e) => e.blockId === "cal-4")!.rule).toBe(0);
  });

  it("refuses an unreadable week, source or rule list", () => {
    expect(() => calendarWeek({ week: "soon", zone: SYD, source: { kind: "ics", text: FILE }, rules: [] })).toThrow(/ISO week/);
    expect(() => calendarWeek({ week: WEEK, zone: SYD, source: { kind: "ics", text: "hello" }, rules: [] })).toThrow(/not a calendar file/);
    expect(() => calendarWeek({ week: WEEK, zone: SYD, source: { kind: "url" } as never, rules: [] })).toThrow(/calendar source/);
    expect(() => calendarWeek({ week: WEEK, zone: SYD, source: { kind: "ics", text: FILE }, rules: [{}] as never })).toThrow(/field/);
    const none = calendarWeek({ week: "2027-W20", zone: SYD, source: { kind: "ics", text: FILE }, rules: [] });
    expect(none.lines[0]).toBe("No timed event falls in this week.");
  });
});

describe("Apple Calendar's events laid onto the plan week", () => {
  const ev = (title: string, start: number, end: number, extra: Partial<CalendarEventInput> = {}): CalendarEventInput => ({ title, location: "", calendar: "Uni", start, end, allDay: false, ...extra });
  const events: CalendarEventInput[] = [
    // twice a week since February, with Thursday 11 March off
    ev("Tutorial", syd(2, 23, 14), syd(2, 23, 15), { recurrence: "FREQ=WEEKLY;BYDAY=TU,TH", excluded: [syd(3, 11, 14)] }),
    ev("Exam", syd(3, 12), syd(3, 13), { allDay: true }),
    ev("Rent", syd(2, 1), syd(2, 2), { allDay: true, recurrence: "RRULE:FREQ=MONTHLY;BYMONTHDAY=1" }),
    ev("Team dinner", syd(3, 10, 18), syd(3, 10, 20), { calendar: "Work" }),
    ev("Team dinner", syd(3, 10, 18), syd(3, 10, 20), { calendar: "Home" }),
    { title: "Broken", start: Number.NaN, end: 0 } as CalendarEventInput,
  ];

  it("expands repeats in the Mac's zone, skipping excluded days", () => {
    const w = calendarWeek({ week: WEEK, zone: SYD, source: { kind: "events", events, name: "Calendar" }, rules: DEFAULT_CALENDAR_RULES });
    expect(w.calendar).toBe("Calendar");
    expect(w.blocks.map((b) => [b.label, b.start, b.end])).toEqual([
      ["Class", at(1, 14), at(1, 15)],
      ["Social", at(2, 18), at(2, 20)],
    ]);
    expect(w.dayCategories).toEqual([{ date: "2027-03-12", categories: ["exam"] }]);
    expect(w.skipped).toEqual([
      { reason: "repeats monthly: only its first time is used", count: 1 },
      { reason: "an unreadable start or end", count: 1 },
      { reason: "the same event listed twice", count: 1 },
    ]);
  });

  it("refuses something that is not a list of events", () => {
    expect(() => calendarWeek({ week: WEEK, zone: SYD, source: { kind: "events", events: "x" as never }, rules: [] })).toThrow(/list/);
  });
});
