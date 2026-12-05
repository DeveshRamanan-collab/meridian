/**
 * The history panel (PLAN.md 21.4, A53 and A58) on hand-made history: planned nights as
 * features, the planted analogue nights retrieved for a plan, what followed them, and nights
 * outside your experience with no estimate.
 */
import { describe, expect, it } from "vitest";
import { MIN_NIGHTS, planHistory, planNights } from "@/planner/history";
import { isoDate } from "@/util/tz";
import { block, fixtureData, LAST_DAY, MONDAY, night, random, WEEK, ZONE, type FixtureNight } from "./fixture";

/** 200 ordinary nights (lights-out near 23:00, up near 07:00, a 45-minute run every other evening at 18:00), and five planted late nights after a long late run. */
function history() {
  const r = random(7);
  const nights = new Map<number, FixtureNight>();
  const planted = [150, 120, 90, 60, 30].map((k) => LAST_DAY - k);
  for (let d = LAST_DAY - 199; d <= LAST_DAY; d++) {
    const late = planted.includes(d);
    const bed = late ? 25 * 60 + 30 + Math.round(r() * 6 - 3) : 23 * 60 + Math.round(r() * 40 - 20);
    const wake = late ? 10 * 60 + Math.round(r() * 6 - 3) : 7 * 60 + Math.round(r() * 40 - 20);
    nights.set(d, {
      bed,
      wake,
      workout: late ? { start: 20 * 60, min: 90 } : d % 2 ? { start: 18 * 60, min: 45 } : undefined,
      outcomes: { "sleep.asleep": Math.round(0.9 * (wake + 1440 - bed)), "log.fog": late ? 6 : 2 },
    });
  }
  return { data: fixtureData(nights), planted };
}

/** The usual week: lights-out 23:00, up at 07:00, a run on Wednesday at 18:00. */
const usual = () => [...[0, 1, 2, 3, 4, 5, 6].map((i) => night(i, 23 * 60, 7 * 60)), block("run", "workout", 2 * 1440 + 18 * 60, 2 * 1440 + 18 * 60 + 45)];

describe("planned nights", () => {
  it("are the longest sleep block ending each day, with the workouts of the day before", () => {
    const blocks = [night(1, 25 * 60, 9 * 60), block("nap", "sleep", 1440 + 14 * 60, 1440 + 15 * 60), block("gym", "workout", 18 * 60, 19 * 60 + 30), block("walk", "workout", 7 * 60, 7 * 60 + 30), block("sun", "workout", -6 * 60, -5 * 60)];
    const n = planNights(WEEK, ZONE, [...blocks, night(0, 22 * 60, 6 * 60)]);
    expect(n[0]).toEqual({ bedtime: 22 * 60, wake: 6 * 60, inBedMin: 480, workoutMin: 60, workoutEnd: 19 * 60 }); // the Sunday before
    expect(n[1]).toEqual({ bedtime: 25 * 60, wake: 9 * 60, inBedMin: 480, workoutMin: 120, workoutEnd: 19 * 60 + 30 });
    expect(n.slice(2)).toEqual([null, null, null, null, null]);
  });

  it("measure real time in bed across a daylight-saving change", () => {
    // Sydney's clocks go forward at 2:00 on Sunday 4 October 2026
    expect(planNights("2026-W40", ZONE, [night(6, 23 * 60, 7 * 60)])[6]).toMatchObject({ bedtime: 23 * 60, wake: 7 * 60, inBedMin: 420 });
  });
});

describe("history for a plan", () => {
  it("retrieves the planted analogue nights for a late night after a long late run, with what followed them", () => {
    const { data, planted } = history();
    const plan = usual().map((b) => (b.id === "n3" ? night(3, 25 * 60 + 30, 10 * 60) : b.id === "run" ? block("run", "workout", 2 * 1440 + 20 * 60, 2 * 1440 + 21 * 60 + 30) : b));
    const h = planHistory(data, { week: WEEK, blocks: plan, base: usual(), zone: ZONE });
    expect(h.historyNights).toBe(200);
    expect(h.changedNights).toEqual([isoDate(MONDAY + 3)]);
    expect(h.nights.map((n) => n.changed)).toEqual([false, false, false, true, false, false, false]);
    const thu = h.nights[3]!;
    expect(thu.features).toEqual({ bedtime: 1530, wake: 600, inBedMin: 510, workoutMin: 90, workoutEnd: 21 * 60 + 30 });
    expect(thu.analogues.map((a) => a.date).sort()).toEqual(planted.map(isoDate).sort());
    expect(thu.outsideExperience).toBe(false);
    expect(thu.quality).toBeGreaterThan(0.95);
    expect(thu.analogues[0]!.text).toMatch(/^\w{3} \d+ \w{3} 20\d\d: in bed 1:\d\d\u2009am to 9:5\d\u2009am|^\w{3} \d+ \w{3} 20\d\d: in bed 1:\d\d\u2009am to 10:0\d\u2009am/);
    expect(thu.analogues[0]!.text).toContain("1 h 30 min of workouts the day before, ending 9:30\u2009pm");
    expect(thu.outlook.find((o) => o.outcome === "log.fog")).toMatchObject({ median: 6, low: 6, high: 6, n: 5 });
    const asleep = thu.outlook.find((o) => o.outcome === "sleep.asleep")!;
    expect(Math.abs(asleep.median - 0.9 * 510)).toBeLessThan(10);
    expect(asleep.text).toMatch(/^Time asleep on these nights: median 7 h \d\d min, from 7 h \d\d min to 7 h \d\d min \(5 nights\)\.$/);
    expect(h.outsideExperience).toBe(false);
    expect(h.unsupported).toEqual([]);
    expect(h.lines).toEqual(["Every changed night (Thursday) has close precedents among your 200 recorded nights."]);
    // an ordinary night's closest nights are ordinary
    expect(h.nights[1]!.analogues.every((a) => !planted.map(isoDate).includes(a.date))).toBe(true);
  });

  it("marks a night with no precedent as outside your experience, lists what cannot be estimated and invents nothing", () => {
    const { data } = history();
    const plan = usual().map((b) => (b.id === "n3" ? night(3, 18 * 60, 12 * 60) : b));
    const h = planHistory(data, { week: WEEK, blocks: plan, base: usual(), zone: ZONE });
    const thu = h.nights[3]!;
    expect(thu.outsideExperience).toBe(true);
    expect(thu.outlook).toEqual([]);
    expect(thu.analogues.length).toBe(5); // still listed: they are recorded history
    expect(thu.analogues[0]!.distance).toBeGreaterThan(h.threshold);
    expect(thu.text).toMatch(/^Outside your experience: none of your 200 recorded nights in the last year comes close\. The closest, \w{3} \d+ \w{3} 20\d\d, differs most in that it had \d+ h \d\d min less in bed than planned\.$/);
    expect(h.outsideExperience).toBe(true);
    expect(h.unsupported).toEqual(["Time asleep", "Afternoon fog (0–10)"]);
    expect(h.lines).toEqual([
      "Outside your experience: the night ending Thursday has no close precedent in your last 365 days. Only the arithmetic is shown for this plan.",
      "No estimate is given for: time asleep, afternoon fog.",
    ]);
  });

  it("counts a night of sleep taken out of the plan as outside your experience", () => {
    const { data } = history();
    const h = planHistory(data, { week: WEEK, blocks: usual().filter((b) => b.id !== "n4"), base: usual(), zone: ZONE });
    expect(h.nights[4]).toMatchObject({ changed: true, features: null, outsideExperience: true, analogues: [] });
    expect(h.nights[4]!.text).toContain("cannot say what follows a night without sleep");
    expect(h.outsideExperience).toBe(true);
  });

  it("without a base plan, every planned night is compared; with too little history, none has a precedent", () => {
    const { data } = history();
    const h = planHistory(data, { week: WEEK, blocks: usual(), zone: ZONE });
    expect(h.changedNights).toHaveLength(7);
    expect(h.outsideExperience).toBe(false);
    const short = new Map<number, FixtureNight>();
    for (let d = LAST_DAY - (MIN_NIGHTS - 9); d <= LAST_DAY; d++) short.set(d, { bed: 23 * 60, wake: 7 * 60, outcomes: { "log.fog": 2 } });
    const thin = planHistory(fixtureData(short), { week: WEEK, blocks: usual(), zone: ZONE });
    expect(thin.historyNights).toBe(20);
    expect(thin.nights.every((n) => n.outsideExperience && n.outlook.length === 0)).toBe(true);
    expect(thin.lines[0]).toBe(`Only 20 nights are recorded in the last year, so no plan can be compared with your history yet. The arithmetic still holds.`);
  });

  it("refuses blocks it cannot read", () => {
    const { data } = history();
    expect(() => planHistory(data, { week: WEEK, blocks: [block("a", "sleep", 10, 10)], zone: ZONE })).toThrow(/ends before it starts/);
    expect(() => planHistory(data, { week: "2027-10", blocks: [], zone: ZONE })).toThrow(/ISO week/);
  });
});
