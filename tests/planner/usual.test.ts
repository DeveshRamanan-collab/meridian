/**
 * The usual week (PLAN.md 21.2) on hand-made history, and on the real core with a synthetic
 * export; and F3's acceptance test 6: planning never changes a byte of history.
 */
import { describe, expect, it } from "vitest";
import type { SleepSession, WorkoutSummary } from "@/contracts";
import { createHash } from "node:crypto";
import { MemoryFs } from "@/store/fs";
import { usualWeek } from "@/planner/usual";
import { mondayOf } from "@/planner/time";
import { isoDate, localToUtc, civilFromDays } from "@/util/tz";
import { makeReal } from "../contracts/real-core";

const ZONE = "Australia/Sydney";
const at = (day: number, minute: number) => {
  const c = civilFromDays(day);
  return localToUtc(ZONE, c.year, c.month, c.day, Math.floor(minute / 60), minute % 60);
};

/** A main night ending on `wakeDay`, in bed at `bed` minutes from the evening's midnight. */
function session(wakeDay: number, bed: number, wake: number): SleepSession {
  return { id: `s${wakeDay}`, date: isoDate(wakeDay), kind: "main", start: at(wakeDay - 1, 0) + bed * 60, end: at(wakeDay, 0) + wake * 60, inBedMin: null, asleepMin: null, stagesMin: {}, awakenings: 0, wasoMin: null, efficiency: null, onsetClock: null, wakeClock: null, primarySource: "w", intervals: [] };
}

function workout(day: number, start: number, min: number, activity = "running"): WorkoutSummary {
  const s = at(day, start);
  return { id: `w${day}-${start}`, activity, label: activity === "running" ? "Run" : "Strength", start: s, end: s + min * 60, durationMin: min, energyKcal: null, distanceM: null, avgHr: null, maxHr: null, effort: null, indoor: null, hasRoute: false, source: "w" };
}

describe("the usual week from hand-made history", () => {
  const target = mondayOf("2027-W10")!; // 8 March 2027
  const lastDay = target - 2; // the export came on Saturday 6 March

  it("takes the eight newest comparable weeks, skipping travel, exams and thin weeks, with medians and spreads", () => {
    const sessions: SleepSession[] = [];
    const workouts: WorkoutSummary[] = [];
    for (let d = target - 7 * 14; d <= lastDay; d++) {
      const weekday = (d - (target - 7 * 14)) % 7; // 0 = Monday
      const k = Math.floor((target - d) / 7); // weeks before the target
      if (k === 3 && weekday > 1) continue; // a thin week: two nights only
      sessions.push(session(d, 23 * 60 + (k % 3) * 10, weekday >= 5 ? 8 * 60 : 7 * 60));
      if (weekday === 2) workouts.push(workout(d, 18 * 60 + (k % 2) * 30, 45 + (k % 3) * 5));
      if (weekday === 4 && k % 4 === 0) workouts.push(workout(d, 7 * 60, 30, "strength")); // only some weeks: not usual
    }
    const travel = new Set([isoDate(target - 7 * 5 + 2)]);
    const exams = new Set([isoDate(target - 7 * 6 + 4)]);
    const u = usualWeek({ week: "2027-W10", zone: ZONE, snapshot: "snap", lastDay, sessions, workouts, travelDays: travel, examDays: exams });
    // the week of the export (W09) is not complete; W08 is the newest complete week
    expect(u.fromWeeks).toEqual(["2027-W08", "2027-W07", "2027-W03", "2027-W02", "2027-W01", "2026-W53", "2026-W52", "2026-W51"]);
    expect(u.excluded).toEqual([
      { week: "2027-W06", reason: "fewer than four nights recorded" },
      { week: "2027-W05", reason: "travel" },
      { week: "2027-W04", reason: "exam tag" },
    ]);
    expect(u.nights[0]!.bedtime!.n).toBe(8);
    expect(u.nights[0]!.bedtime!.median).toBeGreaterThanOrEqual(23 * 60);
    expect(u.nights[0]!.bedtime!.high).toBeLessThanOrEqual(23 * 60 + 20);
    expect(u.nights[5]!.wake!.median).toBe(8 * 60);
    expect(u.nights[1]!.wake!.median).toBe(7 * 60);
    expect(u.workouts).toEqual([expect.objectContaining({ weekday: 2, activity: "running", label: "Run", weeks: 8 })]);
    const run = u.workouts[0]!;
    expect(run.start.low).toBe(18 * 60);
    expect(run.start.high).toBeLessThanOrEqual(18 * 60 + 30);
    // blocks at the medians, rounded to 15 minutes: seven nights, the next Monday's night, one run
    expect(u.blocks.filter((b) => b.kind === "sleep").map((b) => b.id)).toEqual(["usual-sleep-0", "usual-sleep-1", "usual-sleep-2", "usual-sleep-3", "usual-sleep-4", "usual-sleep-5", "usual-sleep-6", "usual-sleep-7"]);
    const mon = u.blocks.find((b) => b.id === "usual-sleep-0")!;
    expect(mon.end).toBe(7 * 60);
    expect(Math.abs(mon.start % 15)).toBe(0);
    expect(u.blocks.find((b) => b.kind === "workout")).toMatchObject({ label: "Run", activity: "running", source: "usual" });
  });

  it("includes marked weeks when asked, and leaves a weekday without nights empty", () => {
    const sessions = [0, 1, 2, 3, 4].flatMap((k) => [1, 2, 3, 4].map((w) => session(target - 7 * (k + 1) + w, 23 * 60, 7 * 60)));
    const travel = new Set([isoDate(target - 7 + 1)]);
    const plain = usualWeek({ week: "2027-W10", zone: ZONE, snapshot: "s", lastDay: target - 1, sessions, workouts: [], travelDays: travel, examDays: new Set() });
    expect(plain.excluded[0]).toEqual({ week: "2027-W09", reason: "travel" });
    const marked = usualWeek({ week: "2027-W10", zone: ZONE, snapshot: "s", lastDay: target - 1, sessions, workouts: [], travelDays: travel, examDays: new Set(), includeMarked: true });
    expect(marked.fromWeeks[0]).toBe("2027-W09");
    expect(marked.nights[0]!.bedtime).toBeNull();
    expect(marked.blocks.some((b) => b.id === "usual-sleep-0")).toBe(false);
  });
});

describe("the usual week on the real core", () => {
  it("is drawn from the synthetic person's history, and planning changes no byte of history", async () => {
    const fs = new MemoryFs();
    const core = await makeReal(3, { fs });
    const info = await core.vault.info();
    const head = info.snapshots.find((s) => s.id === info.head)!;
    const week = (await core.briefing.weeks())[0]!;
    const u = await core.planner.usualWeek(week);
    expect(u.fromWeeks).toHaveLength(8);
    for (const n of u.nights) {
      expect(n.bedtime!.median).toBeGreaterThan(22 * 60);
      expect(n.bedtime!.median).toBeLessThan(25 * 60);
    }
    // the synthetic person wakes about 6:50 on weekdays and 8:00 at weekends
    expect(u.nights[1]!.wake!.median).toBeLessThan(u.nights[5]!.wake!.median);
    expect(head.exportDate).toBeGreaterThan(0);

    const digest = () => new Map([...fs.files].filter(([p]) => !p.startsWith("stores/plans/")).map(([p, b]) => [p, createHash("sha256").update(b).digest("hex")]));
    const before = digest();
    const s = await core.planner.save({ title: "Plan", week, base: "usual", blocks: u.blocks, baseBlocks: u.blocks, constraints: [], priorities: [] });
    await core.planner.arithmetic({ week, blocks: s.blocks, base: s.baseBlocks });
    await core.planner.history({ week, blocks: s.blocks.slice(1), base: s.baseBlocks });
    await core.planner.forecast({ week, blocks: s.blocks.slice(1), base: s.baseBlocks });
    await core.planner.save({ ...s, blocks: s.blocks.slice(1) });
    await core.planner.archive(s.id);
    expect(digest()).toEqual(before);
    expect([...fs.files.keys()].filter((p) => p.startsWith("stores/plans/"))).toEqual([`stores/plans/${s.id}.json`]);
  }, 120_000);
});
