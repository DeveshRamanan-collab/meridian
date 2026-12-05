/**
 * The smallest-change search (PLAN.md 21.5, A60) and time-budget substitution (21.3, A55) on
 * hand-made weeks: "+3 h sleep opportunity, keep work and gym" returns the optimal edit and every
 * tie, checked against brute force; weekly totals the same way; evenings by beam search with an
 * honest gap; and where 30 minutes of walking would come from, by hand.
 */
import { describe, expect, it } from "vitest";
import type { PlanBlock, PlanConstraint, PlanSearch } from "@/contracts";
import { planArithmetic } from "@/planner/arithmetic";
import { minimumChange, PENALTY_PER_DAY } from "@/planner/solver";
import { substitute } from "@/planner/substitute";

const ZONE = "Australia/Sydney";
const WEEK = "2027-W10"; // 8 to 14 March 2027: no daylight-saving change

const block = (id: string, kind: PlanBlock["kind"], start: number, end: number, extra: Partial<PlanBlock> = {}): PlanBlock => ({ id, kind, start, end, locked: false, source: "you", ...extra });
/** The night ending plan day `i`, lights-out `bed` minutes from the evening's midnight. */
const night = (i: number, bed = 23 * 60, wake = 7 * 60) => block(`n${i}`, "sleep", (i - 1) * 1440 + bed, i * 1440 + wake);

/** Nights 23:00 to 07:00 (including the one ending next Monday), work 09:00 to 17:00 on weekdays with 45 minutes of commute before, and the gym on Monday and Wednesday evenings. */
function week(): PlanBlock[] {
  return [
    ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => night(i)),
    ...[0, 1, 2, 3, 4].map((d) => block(`work${d}`, "shift", d * 1440 + 9 * 60, d * 1440 + 17 * 60, { locked: true, bufferBefore: 45, label: "Work" })),
    ...[0, 2].map((d) => block(`gym${d}`, "workout", d * 1440 + 21 * 60, d * 1440 + 22 * 60 + 15, { locked: true, bufferAfter: 15, label: "Gym" })),
  ];
}

/** Every way to give each night or day 0, or `minX` to its room in 15-minute steps, that reaches the goal: the least cost and how many reach it. */
function bruteForce(s: PlanSearch, goal: number, minX = 15): { cost: number; count: number } {
  const rooms = s.room.map((r) => r.minutes);
  let best = Infinity;
  let count = 0;
  const go = (i: number, gain: number, cost: number) => {
    if (i === rooms.length) {
      if (gain < goal) return;
      if (cost < best) [best, count] = [cost, 1];
      else if (cost === best) count++;
      return;
    }
    go(i + 1, gain, cost);
    for (let x = minX; x <= rooms[i]!; x += 15) go(i + 1, gain + x, cost + x + PENALTY_PER_DAY);
  };
  go(0, 0, 0);
  return { cost: best, count };
}

describe("smallest change for sleep opportunity", () => {
  it("+3 h, keeping work and the gym, 45 minutes a night at most: four of the five free evenings, every tie", () => {
    const s = minimumChange({ week: WEEK, zone: ZONE, blocks: week(), goal: { type: "sleepOpportunity", addMin: 180, maxPerNightMin: 45 } });
    expect(s).toMatchObject({ method: "exact", feasible: true, penaltyPerDayMin: 60, gap: 0 });
    // the gym evenings (nights ending Tuesday and Thursday) have 30 minutes before lights-out would meet the gym's 15 minutes after
    expect(s.room.map((r) => r.minutes)).toEqual([45, 30, 45, 30, 45, 45, 45]);
    expect(s.room[1]!.limit).toBe("Gym (Mon 9:00\u2009pm–10:15\u2009pm) and its 15 min after");
    expect(s.room[0]!.limit).toBe("the 45 min a night may move");
    expect(s.best!.cost).toBe(180 + 4 * 60);
    expect(s.best!.daysChanged).toBe(4);
    expect(s.tieCount).toBe(5);
    expect(s.ties).toHaveLength(4);
    expect(bruteForce(s, 180)).toEqual({ cost: s.best!.cost, count: s.tieCount });
    // every tie changes four of the five free nights by 45 minutes, and they are all different
    const sets = [s.best!, ...s.ties].map((t) => t.edits.map((e) => e.blockId).join(","));
    expect(new Set(sets).size).toBe(5);
    for (const t of [s.best!, ...s.ties]) {
      expect(t.edits.every((e) => e.movedMin === 45 && ["n1", "n3"].every((id) => id !== e.blockId))).toBe(true);
      const a = planArithmetic({ week: WEEK, zone: ZONE, blocks: t.blocks, base: week() });
      expect(a.sleepChangeMin).toBe(180);
      expect(a.conflicts).toEqual([]);
    }
    expect(s.arithmetic!.lines).toContain("Change = +3 h 00 min (45 min × 4 nights).");
    expect(s.best!.edits[0]!.text).toBe("The night ending Monday: lights-out Sun 11:00\u2009pm → Sun 10:15\u2009pm (+45 min).");
    // locked blocks never move
    for (const id of ["work0", "gym0", "gym2"]) expect(s.best!.blocks.find((b) => b.id === id)).toEqual(week().find((b) => b.id === id));
    expect(s.lines[1]).toBe("Cost = 3 h 00 min moved + 60 min × 4 nights changed = 420 min, the least possible.");
    expect(s.lines[2]).toBe("4 other plans cost exactly the same; this one spreads the change most evenly.");
  });

  it("with the default 90-minute cap, two nights do it; brute force agrees on the cost and the ties", () => {
    const s = minimumChange({ week: WEEK, zone: ZONE, blocks: week(), goal: { type: "sleepOpportunity", addMin: 180 } });
    expect(s.room.map((r) => r.minutes)).toEqual([90, 30, 90, 30, 90, 90, 90]);
    expect(s.best!.cost).toBe(180 + 2 * 60);
    expect(s.tieCount).toBe(10);
    expect(bruteForce(s, 180)).toEqual({ cost: 300, count: 10 });
  });

  it("moves the wake time when asked, up to the commute before work", () => {
    const s = minimumChange({ week: WEEK, zone: ZONE, blocks: week(), goal: { type: "sleepOpportunity", addMin: 60, direction: "later" } });
    // weekdays: up by 08:15, 45 minutes before work at 09:00; weekends: the 90-minute cap
    expect(s.room.map((r) => r.minutes)).toEqual([75, 75, 75, 75, 75, 90, 90]);
    expect(s.room[0]!.limit).toBe("the 45 min before Work (Mon 9:00\u2009am–5:00\u2009pm)");
    expect(s.best!.daysChanged).toBe(1);
    expect(s.best!.edits[0]!.text).toMatch(/^The night ending \w+day: up \w{3} 7:00\u2009am → \w{3} 8:00\u2009am \(\+1 h 00 min\)\.$/);
    expect(s.tieCount).toBe(7);
  });

  it("leaves locked and kept nights alone, honours sleep's allowed hours, and says when the week has no room", () => {
    const rules: PlanConstraint[] = [{ type: "keep", blockId: "n0" }, { type: "window", kind: "sleep", earliest: 22 * 60 + 30, latest: 33 * 60 }];
    const blocks = week().map((b) => (b.id === "n6" ? { ...b, locked: true } : b));
    const s = minimumChange({ week: WEEK, zone: ZONE, blocks, goal: { type: "sleepOpportunity", addMin: 60 }, constraints: rules });
    expect(s.room.map((r) => r.minutes)).toEqual([0, 30, 30, 30, 30, 30, 0]);
    expect(s.room[0]!.limit).toBe("a rule keeps it as it is");
    expect(s.room[6]!.limit).toBe("the night is locked");
    expect(s.room[2]!.limit).toBe("your allowed hours for sleep");
    expect(s.best!.daysChanged).toBe(2);
    const none = minimumChange({ week: WEEK, zone: ZONE, blocks, goal: { type: "sleepOpportunity", addMin: 200 }, constraints: rules });
    expect(none).toMatchObject({ feasible: false, best: null });
    expect(none.lines[0]).toBe("No plan can add 3 h 20 min of sleep opportunity without moving a locked block or making a conflict: the week has room for 2 h 30 min.");
    const capped = minimumChange({ week: WEEK, zone: ZONE, blocks: week(), goal: { type: "sleepOpportunity", addMin: 60 }, constraints: [{ type: "weeklyTotal", kind: "sleep", max: 56 * 60 }] });
    expect(capped.feasible).toBe(false);
    expect(capped.lines[0]).toBe("No plan can add 1 h 00 min of sleep opportunity: your weekly limit is 56 h 00 min and the plan already has 56 h 00 min.");
  });

  it("refuses a goal it cannot read", () => {
    expect(() => minimumChange({ week: WEEK, zone: ZONE, blocks: week(), goal: { type: "sleepOpportunity", addMin: 0 } })).toThrow(/addMin/);
    expect(() => minimumChange({ week: WEEK, zone: ZONE, blocks: week(), goal: { type: "weeklyTotal", kind: "sleep" as "study", addMin: 30 } })).toThrow(/kind/);
    expect(() => minimumChange({ week: WEEK, zone: ZONE, blocks: week(), goal: { type: "nap" } as never })).toThrow(/type/);
  });
});

describe("smallest change for a weekly total", () => {
  it("+2 h of study: lengthens a study block or adds one, exactly, with every tie", () => {
    const blocks = [...week(), block("study1", "study", 1440 + 19 * 60, 1440 + 20 * 60, { label: "Study" })];
    const s = minimumChange({ week: WEEK, zone: ZONE, blocks, goal: { type: "weeklyTotal", kind: "study", addMin: 120 } });
    expect(s.feasible).toBe(true);
    expect(s.best!.cost).toBe(120 + 60);
    expect(bruteForce(s, 120)).toEqual({ cost: s.best!.cost, count: s.tieCount });
    const a = planArithmetic({ week: WEEK, zone: ZONE, blocks: s.best!.blocks, base: blocks });
    expect(a.totals.study).toBe(60 + 120);
    expect(a.conflicts).toEqual([]);
    // Tuesday's study can run on until 23:00 at the latest; on Tuesday it is lengthened, elsewhere a block is added
    const tue = [s.best!, ...s.ties].find((t) => t.edits[0]!.blockId === "study1");
    expect(tue!.edits[0]).toMatchObject({ change: "lengthened", to: { start: 1440 + 19 * 60, end: 1440 + 22 * 60 } });
    expect([s.best!, ...s.ties].some((t) => t.edits[0]!.change === "added")).toBe(true);
  });

  it("keeps a new block at least as long as its minimum", () => {
    const s = minimumChange({ week: WEEK, zone: ZONE, blocks: week(), goal: { type: "weeklyTotal", kind: "workout", addMin: 30 }, constraints: [{ type: "minDuration", kind: "workout", minutes: 45 }] });
    expect(s.best!.edits[0]).toMatchObject({ change: "added", movedMin: 45 });
    expect(s.best!.gainMin).toBe(45);
  });
});

describe("smallest change for open evenings", () => {
  it("moves study out of the evenings by beam search and reports the gap to a lower bound", () => {
    const blocks = [...week(), ...[1, 5].map((d) => block(`study${d}`, "study", d * 1440 + 19 * 60, d * 1440 + 21 * 60, { label: "Study" })), block("class3", "class", 3 * 1440 + 18 * 60, 3 * 1440 + 19 * 60, { locked: true, label: "Lab" })];
    const s = minimumChange({ week: WEEK, zone: ZONE, blocks, goal: { type: "eveningFree", addMin: 120 } });
    expect(s).toMatchObject({ method: "beam", feasible: true });
    expect(s.best!.gainMin).toBeGreaterThanOrEqual(120);
    expect(s.best!.edits).toHaveLength(1);
    // Tuesday's study cannot move: work and its commute fill the weekday daytime; Saturday's can
    expect(s.best!.edits[0]).toMatchObject({ blockId: "study5", change: "moved", from: { start: 5 * 1440 + 19 * 60, end: 5 * 1440 + 21 * 60 }, to: { start: 5 * 1440 + 16 * 60, end: 5 * 1440 + 18 * 60 } });
    // three hours moved and one day changed; the bound (the least shift out of the evening, plus one day) is the same, so the gap is zero
    expect(s.best!.cost).toBe(180 + 60);
    expect(s.lowerBound).toBe(240);
    expect(s.gap).toBe(s.best!.cost - s.lowerBound!);
    const a = planArithmetic({ week: WEEK, zone: ZONE, blocks: s.best!.blocks, base: blocks });
    expect(a.conflicts).toEqual([]);
    expect(s.best!.blocks.find((b) => b.id === "class3")).toEqual(blocks.find((b) => b.id === "class3"));
    expect(minimumChange({ week: WEEK, zone: ZONE, blocks, goal: { type: "eveningFree", addMin: 240 } }).feasible).toBe(false);
  });
});

describe("where 30 minutes of walking would come from", () => {
  // nights 23:00 to 07:00, work on weekdays, two hours of leisure on Tuesday evening
  const blocks = [...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => night(i)), ...[0, 1, 2, 3, 4].map((d) => block(`work${d}`, "shift", d * 1440 + 9 * 60, d * 1440 + 17 * 60, { locked: true })), block("tv", "free", 1440 + 19 * 60, 1440 + 21 * 60, { label: "TV" })];

  it("matches the hand calculation for leisure, open time and sleep", () => {
    // by hand: free time = 7 × 1440 − 7 × 480 (sleep) − 5 × 480 (work) = 4320 min = 72 h; leisure = 120 min; sleep opportunity = 7 × 480 = 56 h
    const before = planArithmetic({ week: WEEK, zone: ZONE, blocks });
    expect([before.freeMin, before.totals.free, before.sleepOpportunityMin]).toEqual([4320, 120, 3360]);
    const s = substitute({ week: WEEK, zone: ZONE, blocks, add: { kind: "workout", minutes: 30, day: 1, label: "Walk", activity: "walking" } });
    const [leisure, gap, sleep] = s.options;
    expect(leisure).toMatchObject({ source: "leisure", feasible: true, freeChangeMin: -30, leisureChangeMin: -30, sleepChangeMin: 0, placed: { start: 1440 + 19 * 60, end: 1440 + 19 * 60 + 30, label: "Walk" } });
    expect(leisure!.blocks!.find((b) => b.id === "tv")).toMatchObject({ start: 1440 + 19 * 60 + 30, end: 1440 + 21 * 60 });
    expect(leisure!.lines).toEqual(["Walk on Tuesday, Tue 7:00\u2009pm–7:30\u2009pm (30 min).", "Leisure = 2 h 00 min − 30 min = 1 h 30 min this week.", "Free time = 72 h 00 min − 30 min = 71 h 30 min this week.", "Sleep opportunity unchanged (56 h 00 min)."]);
    expect(gap).toMatchObject({ source: "gap", feasible: true, freeChangeMin: -30, leisureChangeMin: 0, sleepChangeMin: 0, placed: { start: 1440 + 7 * 60, end: 1440 + 7 * 60 + 30 } });
    expect(gap!.lines.slice(1)).toEqual(["Leisure unchanged (2 h 00 min).", "Free time = 72 h 00 min − 30 min = 71 h 30 min this week.", "Sleep opportunity unchanged (56 h 00 min)."]);
    expect(sleep).toMatchObject({ source: "sleep", feasible: true, freeChangeMin: 0, leisureChangeMin: 0, sleepChangeMin: -30, placed: { start: 1440 + 6 * 60 + 30, end: 1440 + 7 * 60 } });
    expect(sleep!.blocks!.find((b) => b.id === "n1")).toMatchObject({ end: 1440 + 6 * 60 + 30 });
    expect(sleep!.lines.slice(1)).toEqual(["Leisure unchanged (2 h 00 min).", "Free time unchanged (72 h 00 min).", "Sleep opportunity = 56 h 00 min − 30 min = 55 h 30 min this week."]);
  });

  it("says why a source cannot give the time", () => {
    const s = substitute({ week: WEEK, zone: ZONE, blocks: blocks.map((b) => (b.id === "n2" ? { ...b, locked: true } : b)), add: { kind: "workout", minutes: 30, day: 2 } });
    expect(s.options.map((o) => [o.source, o.feasible, o.reason])).toEqual([
      ["leisure", false, "No unlocked leisure block on Wednesday is 30 min or longer."],
      ["gap", true, null],
      ["sleep", false, "The night ending Wednesday (Sleep) is locked."],
    ]);
    expect(() => substitute({ week: WEEK, zone: ZONE, blocks, add: { kind: "workout", minutes: 30, day: 7 } })).toThrow(/day/);
  });
});
