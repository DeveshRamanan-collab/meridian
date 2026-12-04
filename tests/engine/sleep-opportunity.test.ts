/**
 * Sleep-opportunity accounting (A13, PLAN.md 19.13): planned time in bed, recorded time in bed,
 * recorded sleep and unaccounted time stay separate quantities, every split is exact arithmetic
 * on the intervals, and a night with nothing recorded is never counted as sleep.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { PlannedNight, SleepOpportunityResult } from "@/contracts/engine";
import type { CoreError, PlanBlock, SleepSession } from "@/contracts/types";
import { runEngine } from "@/engine/run";
import { planArithmetic } from "@/planner/arithmetic";
import { planNights } from "@/planner/history";
import { mondayOf } from "@/planner/time";
import { dayLengthSeconds, isoDate, parseIsoDate } from "@/util/tz";
import { check, ENGINE_SHAPES } from "../contracts/shapes";
import { frameOf, presetNights, session, sleepColumns, ZONE } from "./sleep-fixture";

const WEEK = "2027-W10"; // 8 to 14 March 2027, no daylight-saving change
const MON = mondayOf(WEEK)!;
const date = (d: number) => isoDate(d);

function errorOf(f: () => unknown): CoreError {
  try {
    f();
  } catch (e) {
    return e as CoreError;
  }
  throw new Error("expected an error");
}

/** Monday: a 15-minute gap with no record; Tuesday: slept past the plan; Wednesday: nothing recorded; Thursday: recorded, no plan. */
const NIGHTS: SleepSession[] = [
  session(date(MON), [
    ["23:30", "02:00", "core"],
    ["02:00", "02:20", "awake"],
    ["02:20", "05:00", "deep"],
    ["05:15", "07:00", "rem"],
  ]),
  session(date(MON + 1), [
    ["00:30", "03:00", "core"],
    ["03:00", "03:10", "awake"],
    ["03:10", "08:30", "core"],
  ]),
  session(date(MON + 3), [["23:00", "06:00", "core"]]),
];
const PLAN: PlannedNight[] = [MON, MON + 1, MON + 2, MON + 4].map((d) => ({ date: date(d), bedtime: 1380, wake: 450 })); // 23:00 to 7:30

function run(params: Record<string, unknown>, o: { sessions?: SleepSession[] | null; lastDay?: number } = {}) {
  const first = MON - 30;
  const frame = frameOf(first, 40, sleepColumns(NIGHTS));
  const sessions = o.sessions === undefined ? NIGHTS : o.sessions;
  return runEngine(frame, "sleep_opportunity", params, { zone: ZONE, lastDay: date(o.lastDay ?? MON + 3), sleepSessions: sessions ? () => sessions : undefined });
}

describe("sleep-opportunity accounting", () => {
  it("splits each planned night into asleep, awake and unaccounted time exactly", () => {
    const out = run({ planned: PLAN });
    const r = out.result;
    expect(check(r, ENGINE_SHAPES.sleep_opportunity)).toEqual([]);
    expect(r.from).toBe(date(MON));
    expect(r.to).toBe(date(MON + 4));
    const [mon, tue, wed, thu, fri] = r.nights;
    // Monday: 23:30 to 7:00 recorded, 23:00 to 7:30 planned (510 min)
    expect(mon).toEqual({
      date: date(MON),
      status: "recorded",
      planned: { bedtime: 1380, wake: 450, minutes: 510 },
      recorded: { onset: 1410, wake: 1860, inBedMin: 450, asleepMin: 415, awakeMin: 20, gapMin: 15 },
      // 30 min before the first record, the 15-minute gap and 30 min after the last record
      withinPlan: { asleepMin: 415, awakeMin: 20, unaccountedMin: 75 },
      outsidePlan: { asleepMin: 0, awakeMin: 0 },
    });
    // Tuesday: asleep 0:30 to 8:30 with a 10-minute waking; the hour after 7:30 is outside the plan
    expect(tue!.recorded).toMatchObject({ inBedMin: 480, asleepMin: 470, awakeMin: 10, gapMin: 0 });
    expect(tue!.withinPlan).toEqual({ asleepMin: 410, awakeMin: 10, unaccountedMin: 90 });
    expect(tue!.outsidePlan).toEqual({ asleepMin: 60, awakeMin: 0 });
    // Wednesday: planned, nothing recorded: all of it unaccounted, none of it sleep
    expect(wed).toMatchObject({ status: "not_recorded", recorded: null, withinPlan: { asleepMin: 0, awakeMin: 0, unaccountedMin: 510 }, outsidePlan: null });
    // Thursday: recorded, nothing planned
    expect(thu).toMatchObject({ status: "recorded", planned: null, withinPlan: null, outsidePlan: null, recorded: { inBedMin: 420, asleepMin: 420 } });
    // Friday: planned but after the last complete day
    expect(fri).toMatchObject({ status: "not_yet", recorded: null, withinPlan: null, planned: { minutes: 510 } });
    // every planned night that has come adds up exactly
    for (const n of r.nights) {
      if (n.withinPlan) expect(n.withinPlan.asleepMin + n.withinPlan.awakeMin + n.withinPlan.unaccountedMin).toBeCloseTo(n.planned!.minutes, 6);
      if (n.recorded) expect(n.recorded.asleepMin + n.recorded.awakeMin + n.recorded.gapMin).toBeCloseTo(n.recorded.inBedMin, 6);
      if (n.outsidePlan) expect(n.withinPlan!.asleepMin + n.outsidePlan.asleepMin).toBeCloseTo(n.recorded!.asleepMin, 6);
    }
    expect(r.totals).toEqual({
      nights: 5,
      plannedNights: 4,
      plannedMin: 2040,
      recordedNights: 3,
      notRecordedNights: 1,
      notYetNights: 1,
      inBedMin: 1350,
      asleepMin: 1305,
      awakeMin: 30,
      gapMin: 15,
      withinPlan: { nights: 3, plannedMin: 1530, asleepMin: 825, awakeMin: 30, unaccountedMin: 675 },
      outsidePlan: { asleepMin: 60, awakeMin: 0 },
    });
    expect(out.summary).toBe(
      `You planned 34 h in bed over 4 nights from ${date(MON)} to ${date(MON + 4)}. In the 25 h 30 min planned on 3 nights that have come, your records show 13 h 45 min asleep (an estimate) and 30 min awake; ` +
        "11 h 15 min has no record and is left unaccounted, not counted as sleep. 1 night had nothing recorded. 1 planned night has not come yet.",
    );
    expect(r.rule).toMatch(/never counted as sleep/);
  });

  it("the four-night example adds exactly 3 h 00 min of planned opportunity and changes nothing recorded", () => {
    // the planner's worked example: lights-out 1:00 → 0:15 on four nights, 9:00 wake (PLAN.md 10.5)
    const block = (w: number, bed: number, wake: number): PlanBlock => ({ id: `n${w}`, kind: "sleep", start: w * 1440 + bed, end: w * 1440 + wake, locked: false, source: "you" });
    const base = [0, 1, 2, 3, 4, 5, 6].map((w) => block(w, 60, 540));
    const plan = base.map((b, w) => (w >= 1 && w <= 4 ? block(w, 15, 540) : b));
    const nights = (blocks: PlanBlock[]): PlannedNight[] => planNights(WEEK, ZONE, blocks).map((n, i) => ({ date: date(MON + i), bedtime: n!.bedtime, wake: n!.wake }));
    const a = run({ planned: nights(base) }, { lastDay: MON + 6 }).result;
    const b = run({ planned: nights(plan) }, { lastDay: MON + 6 }).result;
    expect(b.totals.plannedMin - a.totals.plannedMin).toBe(180);
    // the same numbers as the planner's arithmetic
    expect(a.totals.plannedMin).toBe(planArithmetic({ week: WEEK, zone: ZONE, blocks: base }).sleepOpportunityMin);
    expect(b.totals.plannedMin).toBe(planArithmetic({ week: WEEK, zone: ZONE, blocks: plan }).sleepOpportunityMin);
    // what was recorded does not depend on the plan
    for (const k of ["inBedMin", "asleepMin", "awakeMin", "gapMin", "recordedNights"] as const) expect(b.totals[k]).toBe(a.totals[k]);
    // the extra 45 minutes on Tuesday (0:15 to 1:00): asleep from 0:30 in the records, nothing recorded before
    expect(b.nights[1]!.withinPlan!.asleepMin - a.nights[1]!.withinPlan!.asleepMin).toBe(30);
    expect(b.nights[1]!.withinPlan!.unaccountedMin - a.nights[1]!.withinPlan!.unaccountedMin).toBe(15);
    // on Wednesday nothing was recorded, so all 45 extra minutes are unaccounted
    expect(b.nights[2]!.withinPlan!.unaccountedMin - a.nights[2]!.withinPlan!.unaccountedMin).toBe(45);
  });

  it("measures planned nights in real minutes across daylight saving", () => {
    const frame = frameOf(parseIsoDate("2026-09-01"), 250, {});
    const nightOf = (d: string) => runEngine(frame, "sleep_opportunity", { planned: [{ date: d, bedtime: 1380, wake: 420 }] }, { zone: ZONE, lastDay: "2027-05-01" }).result.nights[0]!.planned!.minutes;
    expect(nightOf("2026-10-04")).toBe(420); // clocks forward at 2:00: 23:00 to 7:00 is 7 hours
    expect(nightOf("2027-04-04")).toBe(540); // clocks back at 3:00: 9 hours
    expect(nightOf("2027-03-10")).toBe(480);
  });

  it("without the night records, keeps the day table's totals and does not split the plan", () => {
    const r = run({ planned: PLAN }, { sessions: null }).result;
    expect(r.nights[0]!.recorded).toMatchObject({ inBedMin: 450, asleepMin: 415, awakeMin: 20, gapMin: 15 });
    expect(r.nights.every((n) => n.withinPlan === null && n.outsidePlan === null)).toBe(true);
    expect(r.totals.withinPlan).toBeNull();
    expect(r.totals.plannedMin).toBe(2040);
  });

  it("with no plan, describes the recorded nights and says there is nothing planned to compare", () => {
    const out = run({});
    expect(out.result.from).toBe(date(MON + 3 - 27));
    expect(out.result.totals).toMatchObject({ plannedNights: 0, plannedMin: 0, recordedNights: 3, withinPlan: null });
    expect(out.summary).toMatch(/^Over the 28 nights from .* your records show 22 h 30 min in bed on 3 nights: 21 h 45 min asleep \(an estimate\), 30 min awake and 15 min with no asleep or awake record\. No planned nights were given/);
  });

  it("rejects malformed planned nights", () => {
    const bad: unknown[] = [
      "monday",
      [{ date: "2027-03-08", bedtime: 1380 }],
      [{ date: "2027-03-08", bedtime: 1380.5, wake: 450 }],
      [{ date: "2027-03-08", bedtime: 1380, wake: 1500 }],
      [{ date: "2027-02-30", bedtime: 1380, wake: 450 }],
      [
        { date: "2027-03-08", bedtime: 1380, wake: 450 },
        { date: "2027-03-08", bedtime: 1400, wake: 450 },
      ],
      [{ date: "2027-03-08", bedtime: 2000, wake: 450 }], // ends before it starts
    ];
    for (const planned of bad) expect(errorOf(() => run({ planned })).code, JSON.stringify(planned)).toBe("invalid_query");
    expect(errorOf(() => run({ from: "2027-03-10", to: "2027-03-08" })).code).toBe("invalid_query");
    expect(errorOf(() => run({ to: "2020-01-01" })).code).toBe("not_found");
  });
});

describe("sleep-opportunity accounting on a derived export", () => {
  let res: SleepOpportunityResult;
  let frame: Awaited<ReturnType<typeof presetNights>>["frame"];
  beforeAll(async () => {
    const p = await presetNights("fortnight");
    frame = p.frame;
    const first = frame.firstDay;
    // plan every night 22:30 to 7:00 across the fortnight's end of daylight saving (5 April 2026)
    const planned = frame.dates.slice(1, -1).map((d) => ({ date: d, bedtime: 1350, wake: 420 }));
    res = runEngine(frame, "sleep_opportunity", { planned, from: isoDate(first + 1) }, { zone: ZONE, lastDay: p.lastDay, sleepSessions: () => p.sessions }).result;
  }, 120_000);

  it("agrees with the day table on every recorded night and adds up exactly", () => {
    const col = (id: string, d: string) => frame.columns[id]![frame.dates.indexOf(d)]!;
    let recorded = 0;
    for (const n of res.nights) {
      if (n.status === "not_yet") continue;
      expect(n.status === "recorded", n.date).toBe(Number.isFinite(col("sleep.inbed", n.date)));
      // 22:30 to 7:00 is 510 minutes, and an hour more on a night the clocks went back
      expect(n.planned!.minutes, n.date).toBe(510 + (dayLengthSeconds(ZONE, parseIsoDate(n.date)) - 86400) / 60);
      const w = n.withinPlan!;
      expect(w.asleepMin + w.awakeMin + w.unaccountedMin).toBeCloseTo(n.planned!.minutes, 6);
      if (!n.recorded) {
        expect(w.unaccountedMin).toBe(n.planned!.minutes);
        continue;
      }
      recorded++;
      expect(n.recorded.inBedMin).toBeCloseTo(col("sleep.inbed", n.date), 1);
      expect(n.recorded.asleepMin).toBeCloseTo(col("sleep.asleep", n.date), 1);
      expect(n.recorded.gapMin).toBeGreaterThanOrEqual(0);
      expect(n.recorded.asleepMin + n.recorded.awakeMin + n.recorded.gapMin).toBeCloseTo(n.recorded.inBedMin, 6);
      expect(w.asleepMin + n.outsidePlan!.asleepMin).toBeCloseTo(n.recorded.asleepMin, 6);
    }
    expect(recorded).toBeGreaterThanOrEqual(10);
  });
});
