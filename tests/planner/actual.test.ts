/**
 * Plan versus actual (PLAN.md 21.6, A59; NOTES L10), on a hand-built saved plan and recorded
 * week: the intended and recorded tracks with their differences, workouts paired by start, the
 * saved forecast against what was recorded, and the days after the import read.
 */
import { describe, expect, it } from "vitest";
import type { PlanBlock, PlanForecast, SavedPlan, SleepSession, WorkoutSummary } from "@/contracts";
import { AS_PLANNED_MIN, planVersusActual, type ActualWeek } from "@/planner/actual";
import { planArithmetic } from "@/planner/arithmetic";
import { mondayOf } from "@/planner/time";
import { isoDate, localToUtc, civilFromDays } from "@/util/tz";

const ZONE = "Australia/Sydney";
const WEEK = "2027-W10"; // Mon 8 to Sun 14 March 2027
const MONDAY = mondayOf(WEEK)!;

const block = (id: string, kind: PlanBlock["kind"], start: number, end: number, label?: string): PlanBlock => ({ id, kind, start, end, locked: false, source: "you", ...(label ? { label } : {}) });

/** UTC seconds of wall clock `hh:mm` on plan day `i` (0 = Monday). */
function at(i: number, hh: number, mm = 0): number {
  const c = civilFromDays(MONDAY + i);
  return localToUtc(ZONE, c.year, c.month, c.day, hh, mm);
}

function session(id: string, start: number, end: number): SleepSession {
  return { id, date: "", kind: "main", start, end, inBedMin: null, asleepMin: null, stagesMin: {}, awakenings: 0, wasoMin: null, efficiency: null, onsetClock: null, wakeClock: null, primarySource: "src:watch", intervals: [] };
}

function workout(id: string, label: string, start: number, end: number): WorkoutSummary {
  return { id, activity: label.toLowerCase(), label, start, end, durationMin: (end - start) / 60, energyKcal: null, distanceM: null, avgHr: null, maxHr: null, effort: null, indoor: null, hasRoute: false, source: "src:watch" };
}

const blocks: PlanBlock[] = [
  ...[0, 1, 2, 3, 4, 5, 6].map((i) => block(`n${i}`, "sleep", (i - 1) * 1440 + 23 * 60, i * 1440 + 7 * 60)),
  block("gym0", "workout", 19 * 60, 20 * 60, "Gym"),
  block("run2", "workout", 2 * 1440 + 7 * 60 + 30, 2 * 1440 + 8 * 60 + 15, "Run"),
  block("gym4", "workout", 4 * 1440 + 18 * 60, 4 * 1440 + 19 * 60, "Gym"),
];

const estimates = [420, 430, null, 410, 400, 450, 440];
const forecast: PlanForecast = {
  week: WEEK,
  snapshot: "snap-a",
  zone: ZONE,
  model: "a model",
  baselineModel: "a baseline",
  level: 0.8,
  outcomes: [
    {
      outcome: "sleep.asleep",
      label: "Time asleep",
      unit: "min",
      gate: { passed: true, reason: "passed", skill: 0.2, mae: 25, baselineMae: 31, testDays: 56, testWeeks: 8, coverage80: 0.8 },
      planSensitive: true,
      days: estimates.map((e, i) => ({ date: isoDate(MONDAY + i), estimate: e, low: e === null ? null : e - 30, high: e === null ? null : e + 30, baseEstimate: null, withheld: e === null ? "outside your experience" : null })),
      whatToLog: null,
      text: "",
    },
    {
      outcome: "log.fog",
      label: "Afternoon fog (0–10)",
      unit: "score",
      gate: { passed: false, reason: "not_enough_data", skill: null, mae: null, baselineMae: null, testDays: 3, testWeeks: 0, coverage80: null },
      planSensitive: null,
      days: [],
      whatToLog: "Rate fog each afternoon for six weeks.",
      text: "",
    },
  ],
  lines: [],
};

const saved: SavedPlan = {
  id: "saved-0123456789ab",
  scenarioId: "plan-0123456789ab",
  savedAt: at(-1, 20),
  title: "Earlier nights",
  week: WEEK,
  zone: ZONE,
  blocks,
  baseBlocks: blocks,
  constraints: [],
  priorities: [],
  arithmetic: planArithmetic({ week: WEEK, zone: ZONE, blocks }),
  history: null,
  forecast,
  withheld: null,
  versions: { snapshot: "snap-a", data: { importer: "importer-1", derive: "derive-4" }, planner: "planner-1", forecast: "forecast-1" },
};

/** Recorded through Saturday: Wednesday has no main sleep, the run was skipped, Friday's gym moved, Saturday had an unplanned walk. */
function recorded(): ActualWeek {
  const asleep = new Float64Array([400, 470, NaN, 405, NaN, 455]);
  return {
    snapshot: "snap-b",
    zone: ZONE,
    monday: MONDAY,
    lastDay: MONDAY + 5,
    sessions: [
      session("s0", at(-1, 23, 40), at(0, 6, 55)),
      session("s1", at(0, 23), at(1, 7)),
      session("s3", at(2, 22, 50), at(3, 6, 30)),
      session("s4", at(3, 23, 10), at(4, 7, 20)),
      session("s5", at(4, 23, 10), at(5, 7, 20)),
    ],
    workouts: [
      workout("w0", "Strength training", at(0, 19, 20), at(0, 20, 5)),
      workout("w4", "Strength training", at(4, 20, 30), at(4, 21, 30)),
      workout("w5", "Walking", at(5, 10), at(5, 10, 45)),
    ],
    frame: { firstDay: MONDAY, dates: [0, 1, 2, 3, 4, 5].map((i) => isoDate(MONDAY + i)), columns: { "sleep.asleep": asleep }, info: { "sleep.asleep": { label: "Time asleep", unit: "min", maturity: "device_estimate" } } },
  };
}

describe("plan versus actual", () => {
  const v = planVersusActual(saved, recorded(), { planner: "planner-1", forecast: "forecast-1" });

  it("lays each day out as intended, recorded and the difference", () => {
    expect(v).toMatchObject({ saved: saved.id, scenarioId: saved.scenarioId, week: WEEK, zone: ZONE, snapshot: "snap-b", recordedThrough: isoDate(MONDAY + 5), modelChanged: false });
    expect(v.days.map((d) => d.status)).toEqual(["recorded", "recorded", "recorded", "recorded", "recorded", "recorded", "not_yet"]);
    const mon = v.days[0]!;
    expect(mon.intended.night).toEqual({ bedtime: 23 * 60, wake: 7 * 60, inBedMin: 480 });
    expect(mon.actual!.night).toEqual({ bedtime: 23 * 60 + 40, wake: 6 * 60 + 55, inBedMin: 435 });
    expect([mon.bedtimeDiffMin, mon.wakeDiffMin, mon.inBedDiffMin, mon.nightAsPlanned]).toEqual([40, -5, -45, false]);
    expect(v.days.map((d) => d.nightAsPlanned)).toEqual([false, true, null, true, true, true, null]); // Thursday's 30 minutes is still kept
    expect(mon.text).toBe(
      "Mon 8 Mar: planned in bed 11:00\u2009pm to 7:00\u2009am (8 h 00 min), recorded 11:40\u2009pm to 6:55\u2009am (7 h 15 min): lights-out 40 min later, up 5 min earlier. " +
        "Gym planned 7:00\u2009pm to 8:00\u2009pm: recorded Strength training 7:20\u2009pm to 8:05\u2009pm (45 min), 20 min later. " +
        "Time asleep: forecast 7 h (6 h 30 min to 7 h 30 min), recorded 6 h 40 min: 20 min below, inside the 80% range.",
    );
    expect(v.days[1]!.bedtimeDiffMin).toBe(0);
    expect(v.days[1]!.text).toContain("lights-out on time, up on time");
    // Wednesday: a night was planned and none recorded
    expect(v.days[2]).toMatchObject({ bedtimeDiffMin: null, actual: { night: null } });
    expect(v.days[2]!.text).toMatch(/^Wed 10 Mar: planned in bed 11:00\u2009pm to 7:00\u2009am \(8 h 00 min\); no main sleep recorded\./);
    // Sunday is after the import read: intended only
    expect(v.days[6]).toMatchObject({ status: "not_yet", actual: null, workouts: [] });
    expect(v.days[6]!.intended.night).toEqual({ bedtime: 23 * 60, wake: 7 * 60, inBedMin: 480 });
    expect(v.days[6]!.text).toBe("Sun 14 Mar: planned in bed 11:00\u2009pm to 7:00\u2009am (8 h 00 min); not recorded yet. Time asleep: forecast 7 h 20 min (6 h 50 min to 7 h 50 min); not recorded yet.");
  });

  it("pairs planned and recorded workouts on each day by the closest start", () => {
    const all = v.days.flatMap((d) => d.workouts);
    expect(all.map((m) => [m.status, m.planned?.id ?? null, m.actual?.id ?? null, m.startDiffMin])).toEqual([
      ["as_planned", "gym0", "w0", 20],
      ["skipped", "run2", null, null],
      ["moved", "gym4", "w4", 150],
      ["unplanned", null, "w5", null],
    ]);
    expect(20).toBeLessThanOrEqual(AS_PLANNED_MIN);
    expect(all[3]!.actual).toEqual({ id: "w5", label: "Walking", start: 5 * 1440 + 600, end: 5 * 1440 + 645, minutes: 45 });
    expect(all[1]!.text).toBe("Run planned 7:30\u2009am to 8:15\u2009am: no workout recorded that day.");
    expect(all[2]!.text).toBe("Gym planned 6:00\u2009pm to 7:00\u2009pm: recorded Strength training 8:30\u2009pm to 9:30\u2009pm (1 h 00 min), 2 h 30 min later.");
  });

  it("checks the saved forecast against what was recorded, and never invents a check", () => {
    const checks = v.days.map((d) => d.forecast.map((c) => [c.estimate, c.actual, c.error, c.inside]));
    expect(checks).toEqual([
      [[420, 400, -20, true]],
      [[430, 470, 40, false]],
      [], // withheld when saved: outside your experience
      [[410, 405, -5, true]],
      [[400, null, null, null]], // not recorded that day
      [[450, 455, 5, true]],
      [[440, null, null, null]], // not yet
    ]);
    // the failed gate saved no estimate, so fog has no check
    expect(v.outcomes).toEqual([
      {
        outcome: "sleep.asleep",
        label: "Time asleep",
        unit: "min",
        days: 4,
        inside: 3,
        meanAbsError: 17.5,
        bias: 5,
        // Monday's night was 40 minutes late, so its forecast assumed a night that did not happen
        daysAsPlanned: 3,
        insideAsPlanned: 2,
        text: "Time asleep: 3 of 4 recorded days inside the saved 80% range (2 of the 3 nights kept to the plan); the forecast missed by 18 min on average, and outcomes ran 5 min above it.",
      },
    ]);
  });

  it("sums the week up in plain lines", () => {
    expect(v.lines).toEqual([
      "Nights: kept to the plan (lights-out and waking within 30 minutes) on 4 of 5 recorded nights; lights-out was 10 min later than planned on average; 1 planned night has no main sleep recorded.",
      "Workouts: 2 of 3 planned were recorded (1 at another time; 1 not planned).",
      "Sleep opportunity over the 6 recorded days: planned in bed 48 h 00 min and recorded in bed 39 h 15 min.",
      "Time asleep: 3 of 4 recorded days inside the saved 80% range (2 of the 3 nights kept to the plan); the forecast missed by 18 min on average, and outcomes ran 5 min above it.",
      "Sun 14 Mar is after the import read, which ends Sat 13 Mar.",
    ]);
  });

  it("keeps planned time in bed, recorded time in bed, recorded sleep and unaccounted time apart (A13, NOTES L13)", () => {
    const week = recorded();
    const asleep: Record<string, number> = { s0: 400, s1: 450, s3: 420, s4: 460, s5: 455 };
    week.sessions = week.sessions.map((x) => ({ ...x, asleepMin: asleep[x.id]! }));
    const w = planVersusActual(saved, week, { planner: "planner-1", forecast: "forecast-1" });
    expect(w.days.map((d) => d.sleep)).toEqual([
      { plannedInBedMin: 480, recordedInBedMin: 435, asleepMin: 400, unaccountedMin: 35 },
      { plannedInBedMin: 480, recordedInBedMin: 480, asleepMin: 450, unaccountedMin: 30 },
      { plannedInBedMin: 480, recordedInBedMin: null, asleepMin: null, unaccountedMin: null }, // nothing recorded is not zero
      { plannedInBedMin: 480, recordedInBedMin: 460, asleepMin: 420, unaccountedMin: 40 },
      { plannedInBedMin: 480, recordedInBedMin: 490, asleepMin: 460, unaccountedMin: 30 },
      { plannedInBedMin: 480, recordedInBedMin: 490, asleepMin: 455, unaccountedMin: 35 },
      { plannedInBedMin: 480, recordedInBedMin: null, asleepMin: null, unaccountedMin: null }, // not yet
    ]);
    expect(w.sleep).toEqual({
      plannedInBedMin: 2880,
      recordedInBedMin: 2355,
      asleepMin: 2185,
      unaccountedMin: 170,
      nights: 5,
      text: "Sleep opportunity over the 6 recorded days: planned in bed 48 h 00 min, recorded in bed 39 h 15 min, recorded asleep 36 h 25 min (the watch's estimate) and 2 h 50 min in bed not recorded as asleep.",
    });
    // Each quantity adds up on its own: recorded in bed is asleep plus unaccounted, night by night.
    for (const d of w.days) if (d.sleep.asleepMin !== null) expect(d.sleep.asleepMin + d.sleep.unaccountedMin!).toBe(d.sleep.recordedInBedMin);
  });

  it("says when the model has changed since, and shows the forecast as saved", () => {
    const later = planVersusActual(saved, recorded(), { planner: "planner-1", forecast: "forecast-2" });
    expect(later.modelChanged).toBe(true);
    expect(later.lines).toContain("The forecast is shown as it was saved; the model has changed since.");
    expect(later.days).toEqual(v.days);
  });

  it("says nothing is recorded yet before the week, and names a plan saved without a forecast", () => {
    const before = planVersusActual({ ...saved, forecast: null, withheld: "there was no import yet, so no history or forecast was shown." }, { ...recorded(), lastDay: MONDAY - 2, sessions: [], workouts: [], frame: null }, { planner: "planner-1", forecast: "forecast-1" });
    expect(before.days.every((d) => d.status === "not_yet" && d.forecast.length === 0)).toBe(true);
    expect(before.outcomes).toEqual([]);
    expect(before.lines).toEqual([
      "No forecast was saved with this plan: there was no import yet, so no history or forecast was shown.",
      "Nothing in this week has been recorded yet; the import read ends Sat 6 Mar.",
    ]);
  });
});
