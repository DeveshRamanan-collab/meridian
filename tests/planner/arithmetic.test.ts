/**
 * The planner's exact arithmetic (PLAN.md 21.3) and F3's acceptance tests 1 to 4 at the core:
 * sleep opportunity, free time, conflicts with buffers, cross-midnight blocks, daylight saving,
 * rules and input checks.
 */
import { describe, expect, it } from "vitest";
import type { PlanBlock } from "@/contracts";
import { checkBlocks, planArithmetic } from "@/planner/arithmetic";
import { mondayOf, planClock, planDuration, planUtc } from "@/planner/time";
import { isoDate } from "@/util/tz";

const ZONE = "Australia/Sydney";
const WEEK = "2027-W10"; // 8 to 14 March 2027: no daylight-saving change

const block = (id: string, kind: PlanBlock["kind"], start: number, end: number, extra: Partial<PlanBlock> = {}): PlanBlock => ({ id, kind, start, end, locked: false, source: "you", ...extra });
/** A night that ends on plan day `w` (0 = Monday morning), lights-out `bed` minutes after that day's midnight (negative = the evening before). */
const night = (w: number, bed: number, wake: number, id = `n${w}`) => block(id, "sleep", w * 1440 + bed, w * 1440 + wake);

describe("plan time", () => {
  it("names the Monday of an ISO week and formats plan minutes", () => {
    expect(isoDate(mondayOf("2027-W10")!)).toBe("2027-03-08");
    expect(isoDate(mondayOf("2026-W01")!)).toBe("2025-12-29");
    expect(mondayOf("2027-W54")).toBeNull();
    expect(planClock(1440 + 15)).toBe("Tue 12:15\u2009am");
    expect(planClock(-60)).toBe("Sun 11:00\u2009pm");
    expect(planDuration(180)).toBe("3 h 00 min");
    expect(planDuration(45)).toBe("45 min");
    expect(planDuration(3150)).toBe("52 h 30 min");
  });
});

describe("sleep opportunity", () => {
  it("the four-night example: lights-out 1:00 to 12:15 on four nights, 9:00 wake, is exactly +3 h 00 min", () => {
    const base = [0, 1, 2, 3, 4, 5, 6].map((w) => night(w, 60, 540));
    const plan = base.map((b, w) => (w >= 1 && w <= 4 ? night(w, 15, 540) : b));
    const a = planArithmetic({ week: WEEK, zone: ZONE, blocks: plan, base });
    expect(a.baseSleepOpportunityMin).toBe(7 * 480);
    expect(a.sleepOpportunityMin).toBe(7 * 480 + 180);
    expect(a.sleepChangeMin).toBe(180);
    expect(a.nights.map((n) => n.date)).toEqual(["2027-03-08", "2027-03-09", "2027-03-10", "2027-03-11", "2027-03-12", "2027-03-13", "2027-03-14"]);
    expect(a.lines).toEqual(["Sleep opportunity = 59 h 00 min this week.", "Change = +3 h 00 min (45 min × 4 nights).", `Free time = ${planDuration(a.freeMin)} this week (−3 h 00 min).`]);
  });

  it("names each night when the changes differ, and counts a night by the day it ends on", () => {
    const base = [night(1, -60, 420), night(2, -60, 420)];
    const plan = [night(1, -105, 420), night(2, -90, 420)];
    const a = planArithmetic({ week: WEEK, zone: ZONE, blocks: plan, base });
    expect(a.lines[1]).toBe("Change = +1 h 15 min (+45 min Tuesday, +30 min Wednesday).");
    // the night that ends on the Monday after belongs to next week; the one ending this Monday counts
    const edge = planArithmetic({ week: WEEK, zone: ZONE, blocks: [night(0, -60, 420), night(7, -60, 420, "next")] });
    expect(edge.sleepOpportunityMin).toBe(480);
    expect(edge.nights[0]!.blockIds).toEqual(["n0"]);
    expect(edge.days[6]!.freeMin).toBe(1440 - 60); // Sunday 23:00 to midnight is in bed
  });

  it("measures real time across daylight saving: a 7-hour night when clocks go forward, 9 when they go back", () => {
    // Sydney: clocks go forward at 2:00 on Sunday 4 October 2026 and back at 3:00 on Sunday 4 April 2027
    const fwd = planArithmetic({ week: "2026-W40", zone: ZONE, blocks: [night(6, -60, 420)] });
    expect(fwd.nights[6]!.inBedMin).toBe(420);
    expect(fwd.days[6]!.lengthMin).toBe(1380);
    const back = planArithmetic({ week: "2027-W13", zone: ZONE, blocks: [night(6, -60, 420)] });
    expect(back.nights[6]!.inBedMin).toBe(540);
    expect(back.days[6]!.lengthMin).toBe(1500);
    expect(planUtc(ZONE, mondayOf("2027-W13")!, 6 * 1440 + 420) - planUtc(ZONE, mondayOf("2027-W13")!, 6 * 1440 - 60)).toBe(540 * 60);
  });
});

describe("conflicts and free time", () => {
  const gym = block("gym", "workout", 2 * 1440 + 18 * 60, 2 * 1440 + 19 * 60, { locked: true, bufferBefore: 30, bufferAfter: 45, label: "Gym" });

  it("flags a move into the gym's travel time before any benefit, and names both blocks", () => {
    const study = block("study", "study", 2 * 1440 + 16 * 60, 2 * 1440 + 17 * 60 + 45, { label: "Study" });
    const a = planArithmetic({ week: WEEK, zone: ZONE, blocks: [gym, study] });
    expect(a.conflicts).toEqual([{ a: "gym", b: "study", from: 2 * 1440 + 17 * 60 + 30, to: 2 * 1440 + 17 * 60 + 45, minutes: 15, kind: "buffer", locked: true, text: "The time needed around Study and Gym (travel, changing) overlaps by 15 min: Study ends Wed 5:45\u2009pm, Gym starts Wed 6:00\u2009pm." }]);
    expect(a.blocked).toBe(true);
    expect(a.lines[0]).toBe(a.conflicts[0]!.text);
    // the buffers count as busy time: Wednesday loses 30 + 60 + 45 for the gym and 105 for study, less the 15 they share
    expect(a.days[2]!.freeMin).toBe(1440 - (30 + 60 + 45) - 105 + 15);
    expect(a.days[2]!.bufferMin).toBe(30 + 45 - 15);
  });

  it("flags two commitments at the same time as an overlap, and ignores free blocks", () => {
    const m1 = block("m1", "commitment", 3 * 1440 + 600, 3 * 1440 + 660, { locked: true, label: "Dentist" });
    const m2 = block("m2", "commitment", 3 * 1440 + 630, 3 * 1440 + 690, { locked: true, label: "Tutorial" });
    const f = block("f", "free", 3 * 1440 + 600, 3 * 1440 + 700);
    const a = planArithmetic({ week: WEEK, zone: ZONE, blocks: [m1, m2, f] });
    expect(a.conflicts.map((c) => [c.a, c.b, c.kind, c.minutes])).toEqual([["m1", "m2", "overlap", 30]]);
    expect(a.conflicts[0]!.text).toBe("Dentist (Thu 10:00\u2009am–11:00\u2009am) overlaps Tutorial (Thu 10:30\u2009am–11:30\u2009am) by 30 min.");
    expect(a.days[3]!.freeMin).toBe(1440 - 90);
  });

  it("splits a night shift across the two days it touches, and totals each kind inside the week", () => {
    const shift = block("s", "shift", 6 * 1440 + 22 * 60, 7 * 1440 + 6 * 60, { locked: true });
    const a = planArithmetic({ week: WEEK, zone: ZONE, blocks: [shift, block("c", "class", 600, 720)] });
    expect(a.days[6]!.freeMin).toBe(1440 - 120);
    expect(a.totals.shift).toBe(120); // the rest falls in next week
    expect(a.totals.class).toBe(120);
    expect(a.freeMin).toBe(7 * 1440 - 120 - 120);
  });
});

describe("rules", () => {
  it("reports a short block, one outside its hours, one not kept and a weekly total out of range", () => {
    const base = [block("w1", "workout", 1080, 1140), night(1, -60, 420)];
    const plan = [block("w1", "workout", 1100, 1130), block("late", "sleep", 1440 + 120, 1440 + 600)];
    const a = planArithmetic({
      week: WEEK,
      zone: ZONE,
      blocks: plan,
      base,
      constraints: [
        { type: "minDuration", kind: "workout", minutes: 45 },
        { type: "window", kind: "sleep", earliest: 21 * 60, latest: 24 * 60 + 9 * 60 },
        { type: "keep", blockId: "w1" },
        { type: "weeklyTotal", kind: "workout", min: 120 },
        { type: "noOverlap" },
      ],
    });
    expect(a.violations.map((v) => v.text)).toEqual([
      "Workout (Mon 6:20\u2009pm–6:50\u2009pm) is 30 min, shorter than the 45 min it needs.",
      "Sleep (Tue 2:00\u2009am–10:00\u2009am) falls outside its allowed hours (21:00 to 09:00 the next day).",
      "Workout was to be kept at Mon 6:00\u2009pm–7:00\u2009pm but is now Mon 6:20\u2009pm–6:50\u2009pm.",
      "Weekly workout = 30 min, 1 h 30 min short of the 2 h 00 min you set.",
    ]);
    expect(a.blocked).toBe(true);
    // a night that starts after midnight but inside the window is fine
    const ok = planArithmetic({ week: WEEK, zone: ZONE, blocks: [block("n", "sleep", 1440 + 30, 1440 + 480)], constraints: [{ type: "window", kind: "sleep", earliest: 21 * 60, latest: 33 * 60 }] });
    expect(ok.violations).toEqual([]);
  });

  it("refuses blocks it cannot plan with, naming the first problem", () => {
    expect(checkBlocks([block("a", "sleep", 10, 10)])).toMatch(/ends before it starts/);
    expect(checkBlocks([block("a b", "sleep", 0, 10)])).toMatch(/id/);
    expect(checkBlocks([block("a", "sleep", 0, 10), block("a", "meal", 20, 30)])).toMatch(/share the id/);
    expect(checkBlocks([block("a", "sleep", -2000, 10)])).toMatch(/range/);
    expect(checkBlocks([block("a", "sleep", 0, 10.5)])).toMatch(/range/);
    expect(checkBlocks([block("a", "nap" as PlanBlock["kind"], 0, 10)])).toMatch(/kind/);
    expect(checkBlocks([block("a", "meal", 0, 10, { bufferAfter: 500 })])).toMatch(/buffer/);
    expect(() => planArithmetic({ week: "2027-10", zone: ZONE, blocks: [] })).toThrow(/ISO week/);
    expect(() => planArithmetic({ week: WEEK, zone: ZONE, blocks: [], constraints: [{ type: "window", kind: "sleep", earliest: 600, latest: 500 }] })).toThrow(/window/);
  });
});
