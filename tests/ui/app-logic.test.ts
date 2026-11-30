import { beforeEach, describe, expect, it } from "vitest";
import { fuzzyScore } from "@/app/fuzzy";
import { comboLabel, comboOf } from "@/app/hotkeys";
import {
  backToWeek,
  canStepForward,
  canStepWeek,
  crumbs,
  goToCrumb,
  isNarrowed,
  parseWeek,
  propose,
  refine,
  selection,
  setDisplayZone,
  setFocus,
  setViewSnapshot,
  setWeek,
  setWeeks,
  shiftWeek,
  stepBack,
  stepForward,
  stepWeek,
  week,
  weekOf,
  weekRange,
} from "@/app/selection";

const origin = { view: "test", gesture: "click" } as const;
const key = (init: Partial<KeyboardEvent>) => ({ key: "", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...init }) as KeyboardEvent;

describe("weeks", () => {
  it("reads an ISO week label", () => {
    expect(parseWeek("2026-W48")).toEqual({ year: 2026, week: 48 });
  });

  it("gives a week that starts on Monday midnight in the display zone and lasts seven days", () => {
    const r = weekRange("2026-W48", "Australia/Sydney");
    // Monday 23 November 2026 00:00 in Sydney (UTC+11) is Sunday 13:00 UTC.
    expect(r.start).toBe(Date.UTC(2026, 10, 22, 13) / 1000);
    expect(r.end - r.start).toBe(7 * 86400);
    expect(weekOf(r.start, "Australia/Sydney")).toBe("2026-W48");
    expect(weekOf(r.end - 1, "Australia/Sydney")).toBe("2026-W48");
    expect(weekOf(r.end, "Australia/Sydney")).toBe("2026-W49");
  });

  it("keeps a week 167 or 169 hours long across a daylight-saving change", () => {
    // Sydney clocks go forward on Sunday 4 October 2026, inside ISO week 40.
    const r = weekRange("2026-W40", "Australia/Sydney");
    expect((r.end - r.start) / 3600).toBe(167);
  });

  it("steps across a year boundary", () => {
    expect(shiftWeek("2026-W53", 1)).toBe("2027-W01");
    expect(shiftWeek("2027-W01", -1)).toBe("2026-W53");
  });
});

describe("the shared selection", () => {
  beforeEach(() => {
    setDisplayZone("Australia/Sydney");
    setWeeks(["2026-W46", "2026-W47", "2026-W48"]);
    setWeek("2026-W48");
  });

  it("starts as the whole week", () => {
    expect(crumbs.value).toHaveLength(1);
    expect(isNarrowed.value).toBe(false);
    expect(selection.value.ranges).toEqual([weekRange("2026-W48")]);
  });

  it("adds a breadcrumb per proposal and walks back and forward through them", () => {
    propose({ metrics: ["sleep.onset"] }, origin, "Sleep onset");
    propose({ metrics: ["sleep.onset", "hrv.sdnn"] }, origin, "With HRV");
    expect(crumbs.value.map((c) => c.label)).toEqual([crumbs.value[0]!.label, "Sleep onset", "With HRV"]);
    expect(stepBack()).toBe(true);
    expect(selection.value.metrics).toEqual(["sleep.onset"]);
    expect(canStepForward.value).toBe(true);
    expect(stepForward()).toBe(true);
    expect(selection.value.metrics).toEqual(["sleep.onset", "hrv.sdnn"]);
    expect(stepForward()).toBe(false);
  });

  it("jumping to the week leaves the forward steps in walking order", () => {
    propose({ metrics: ["a"] }, origin, "A");
    propose({ metrics: ["b"] }, origin, "B");
    propose({ metrics: ["c"] }, origin, "C");
    backToWeek();
    expect(isNarrowed.value).toBe(false);
    stepForward();
    expect(crumbs.value.at(-1)!.label).toBe("A");
    stepForward();
    expect(crumbs.value.at(-1)!.label).toBe("B");
    goToCrumb(1);
    expect(crumbs.value.at(-1)!.label).toBe("A");
    stepForward();
    expect(crumbs.value.at(-1)!.label).toBe("B");
  });

  it("a new proposal clears the forward steps", () => {
    propose({ metrics: ["a"] }, origin, "A");
    stepBack();
    propose({ metrics: ["b"] }, origin, "B");
    expect(canStepForward.value).toBe(false);
  });

  it("refine replaces the current step instead of adding one", () => {
    propose({ metrics: ["a"] }, origin, "A");
    refine({ metrics: ["a", "b"] }, origin, "A and B");
    refine({ metrics: ["a", "c"] }, origin, "A and C");
    expect(crumbs.value).toHaveLength(2);
    expect(selection.value.metrics).toEqual(["a", "c"]);
  });

  it("moving the needle does not add a breadcrumb", () => {
    const before = crumbs.value.length;
    setFocus(weekRange("2026-W48").start + 3600);
    expect(crumbs.value).toHaveLength(before);
    expect(selection.value.focus).toBe(weekRange("2026-W48").start + 3600);
  });

  it("steps between weeks that have data and stops at the ends", () => {
    expect(canStepWeek(1)).toBe(false);
    stepWeek(1);
    expect(week.value).toBe("2026-W48");
    stepWeek(-1);
    expect(week.value).toBe("2026-W47");
    stepWeek(-1);
    expect(canStepWeek(-1)).toBe(false);
    stepWeek(-1);
    expect(week.value).toBe("2026-W46");
  });

  it("changing week resets the selection to that whole week", () => {
    propose({ metrics: ["a"] }, origin, "A");
    setWeek("2026-W47");
    expect(isNarrowed.value).toBe(false);
    expect(selection.value.ranges).toEqual([weekRange("2026-W47")]);
  });

  it("stamps every breadcrumb with the snapshot being viewed", () => {
    propose({ metrics: ["a"] }, origin, "A");
    setViewSnapshot("s_test");
    expect(crumbs.value.every((c) => c.selection.snapshot === "s_test")).toBe(true);
  });
});

describe("the command palette ranking", () => {
  it("prefers a match at the start of a word", () => {
    expect(fuzzyScore("sle", "Sleep onset")).toBeGreaterThan(fuzzyScore("sle", "Time asleep"));
  });

  it("matches letters in order across words and rejects the rest", () => {
    expect(fuzzyScore("rhr", "Resting heart rate")).toBeGreaterThan(0);
    expect(fuzzyScore("xyz", "Resting heart rate")).toBe(-1);
  });

  it("ignores case and surrounding spaces", () => {
    expect(fuzzyScore("  TIMELINE ", "Timeline")).toBeGreaterThan(0);
  });
});

describe("keyboard combinations", () => {
  it("names plain keys, shifted punctuation and named keys", () => {
    expect(comboOf(key({ key: "1" }))).toBe("1");
    expect(comboOf(key({ key: "?", shiftKey: true }))).toBe("?");
    expect(comboOf(key({ key: "Backspace", shiftKey: true }))).toBe("shift+Backspace");
    expect(comboOf(key({ key: "+", shiftKey: true }))).toBe("plus");
    expect(comboOf(key({ key: " " }))).toBe("Space");
  });

  it("treats Command and Control as the same modifier", () => {
    expect(comboOf(key({ key: "k", metaKey: true }))).toBe("mod+k");
    expect(comboOf(key({ key: "K", ctrlKey: true, shiftKey: true }))).toBe("mod+shift+k");
  });

  it("labels a combination as key caps", () => {
    expect(comboLabel("shift+Backspace")).toBe("⇧ ⌫");
    expect(comboLabel("plus")).toBe("+");
  });
});
