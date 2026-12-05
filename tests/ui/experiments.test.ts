/**
 * The Experiments screen (src/app/views/experiments), under Node: the rules that turn a plan
 * into what the core is asked, the core's answers into words and marks, and the flows on the
 * mock core: design, check, precision, schedule, lock, mark, stop, and the readout of a trial
 * that has been lived through on a clock the test moves (src/app/demo-trials).
 *
 * Every question, routine and rating here is invented.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MeridianCore } from "@/contracts";
import type { Experiment, ProtocolCheck, ProtocolInput, Readout, ReadoutEstimate } from "@/contracts/experiments";
import { createMockMeridian } from "@/contracts/mock";
import { DEFAULT_NOW } from "@/contracts/mock/truth";
import { core, switchCore, toCoreError } from "@/app/core";
import { liveThrough, mockWithMovableTrials, tamperWithRecord, type TimeMachine } from "@/app/demo-trials";
import { setDisplayZone } from "@/app/selection";
import { announcement } from "@/app/ui";
import {
  CHECK_DELAY_MS,
  EXAMPLE_QUESTIONS,
  GLOSS,
  LOCKED_AFTER,
  STEPS,
  addDays,
  adherenceRows,
  amountText,
  analysedWords,
  auditWords,
  axisFor,
  betterChoices,
  betterWords,
  bootstrapWords,
  calendarWeeks,
  carryoverRows,
  conditionWords,
  dayWords,
  daysBetween,
  designWords,
  differenceText,
  draftFromExperiment,
  emptyDraft,
  estimateWords,
  exploratoryRows,
  filterOutcomes,
  findOutcome,
  fitWords,
  groupTrials,
  hashOfView,
  intervalMark,
  intervalText,
  isOpen,
  lengthWords,
  lockSummary,
  markedLine,
  observationDots,
  observationTable,
  outcomeGroups,
  place,
  precisionPicture,
  namedOutcome,
  problemStep,
  plannedWords,
  progressWords,
  protocolOf,
  readAmount,
  readDate,
  readoutAxis,
  readoutUnit,
  repeatGroups,
  repeatsOf,
  replicationAxis,
  replicationRows,
  sharedThreshold,
  spanWords,
  statusLabel,
  stepBlockers,
  stepFilled,
  stepProblems,
  stepRefusal,
  stepSummary,
  summaryOf,
  tickText,
  todayOf,
  unitOfColumn,
  unitWords,
  valueAxis,
  valueText,
  verdictWords,
  viewFromHash,
  writtenUnit,
  zoneBands,
  type Draft,
} from "@/app/views/experiments/experiments-rules";
import {
  askStop,
  cancelStop,
  check,
  checking,
  chosenDay,
  confirmStop,
  designAgain,
  designProblem,
  draft,
  drawSchedule,
  exView,
  furthest,
  goBack,
  goNext,
  goStep,
  loadPrecision,
  lockTrial,
  markDay,
  marking,
  noteShown,
  patchDraft,
  patchStopReason,
  precision,
  resetExperiments,
  runCheck,
  schedule,
  startDesign,
  step,
  stopping,
  today,
  touched,
  trialClock,
  trialProblem,
} from "@/app/views/experiments/experiments-state";
import { createRng } from "@/util/random";

const ZONE = "Australia/Sydney";
/** Monday 30 November 2026, 2:00 pm in Sydney: the moment the mock's data ends. */
const NOW = DEFAULT_NOW;
const TODAY = "2026-11-30";
const plain = (s: string) => s.replace(/\s/g, " ");

const REFUSAL =
  "Meridian only runs trials of low-risk routines, such as the timing of sleep, meals, caffeine, walks, workouts, screens, light and study blocks; medicines, supplements, doses, alcohol and other drugs are for you and your doctor or pharmacist, so it will not schedule this one.";

const walk: Draft = {
  question: "Does a 10-minute walk after lunch help my afternoon focus?",
  a: "10-minute walk after lunch",
  b: "No walk",
  column: "log.focus",
  measuredAt: "3 pm",
  better: "higher",
  difference: "1",
  exploratory: [],
  start: "2026-12-01",
  days: 28,
  blocking: "weekday",
  carryoverDays: 1,
  seed: null,
};

const estimate = (o: Partial<ReadoutEstimate> & Pick<ReadoutEstimate, "difference" | "low" | "high">): ReadoutEstimate => ({ randomisation: { low: o.low, high: o.high, p: 0.01 }, bootstrap: { low: NaN, high: NaN }, n: { a: 10, b: 10 }, blocks: 3, ...o });

// ───────────────────────────────────────────────────────────── rules

describe("Experiments: the designer's steps and the plan", () => {
  it("asks one thing per step, in the order of the plan", () => {
    expect(STEPS.map((s) => s.id)).toEqual(["question", "conditions", "outcome", "difference", "precision", "schedule", "lock"]);
    for (const s of STEPS) expect(s.label && s.title && s.hint).toBeTruthy();
  });

  it("starts an empty plan tomorrow, four weeks long, weekdays balanced, one day left out after a switch", () => {
    expect(todayOf(NOW, ZONE)).toBe(TODAY);
    expect(emptyDraft(TODAY)).toEqual({ question: "", a: "", b: "", column: "", measuredAt: "", better: null, difference: "", exploratory: [], start: "2026-12-01", days: 28, blocking: "weekday", carryoverDays: 1, seed: null });
  });

  it("passes the plan to the core as typed, leaving out what is empty", () => {
    expect(protocolOf(walk)).toEqual({
      question: walk.question,
      conditions: ["10-minute walk after lunch", "No walk"],
      outcome: { column: "log.focus", measuredAt: "3 pm" },
      better: "higher",
      meaningfulDifference: 1,
      design: { start: "2026-12-01", days: 28, blocking: "weekday", carryoverDays: 1 },
    });
    const more = protocolOf({ ...walk, measuredAt: "  ", exploratory: ["sleep.asleep"], seed: "abc", difference: "1,5" });
    expect(more.outcome).toEqual({ column: "log.focus" });
    expect(more).toMatchObject({ exploratory: ["sleep.asleep"], seed: "abc", meaningfulDifference: 1.5 });
    // An empty or unreadable difference goes as not-a-number, so the core's own sentence says what is wrong.
    expect(protocolOf({ ...walk, difference: "" }).meaningfulDifference).toBeNaN();
    expect(protocolOf({ ...walk, difference: "a lot" }).meaningfulDifference).toBeNaN();
  });

  it("reads a number with a comma or a point, and nothing else", () => {
    expect(readAmount("1")).toBe(1);
    expect(readAmount(" 0,5 ")).toBe(0.5);
    expect(readAmount(".25")).toBe(0.25);
    expect(readAmount("30.")).toBe(30);
    for (const bad of ["", "abc", "1e3", "1 2", "--1", "Infinity"]) expect(readAmount(bad), bad).toBeNaN();
  });

  it("knows when a step has something in it", () => {
    const empty = emptyDraft(TODAY);
    expect(stepFilled(empty, "question")).toBe(false);
    expect(stepFilled({ ...empty, question: "  " }, "question")).toBe(false);
    expect(stepFilled(walk, "question")).toBe(true);
    expect(stepFilled({ ...walk, b: "" }, "conditions")).toBe(false);
    expect(stepFilled({ ...walk, better: null }, "outcome")).toBe(false);
    expect(stepFilled(walk, "outcome")).toBe(true);
    expect(stepFilled({ ...walk, difference: "" }, "difference")).toBe(false);
    for (const s of ["precision", "schedule", "lock"] as const) expect(stepFilled(empty, s)).toBe(true);
  });

  it("says each answer in a few words for the list of steps", () => {
    const focus = { label: "Focus (0–10)", unit: "score" as const };
    expect(stepSummary(walk, "question", focus)).toBe(walk.question);
    expect(stepSummary(walk, "conditions", focus)).toBe("10-minute walk after lunch / No walk");
    expect(stepSummary(walk, "outcome", focus)).toBe("Focus (0–10), higher is better");
    expect(stepSummary({ ...walk, column: "sleep.onset", better: "lower" }, "outcome", { label: "Sleep onset", unit: "clock" })).toBe("Sleep onset, earlier is better");
    expect(stepSummary(walk, "difference", focus)).toBe("1 point");
    expect(stepSummary({ ...walk, difference: "1.5" }, "difference", focus)).toBe("1.5 points");
    expect(stepSummary(walk, "schedule", focus)).toBe("4 weeks from Tue 1 Dec");
    expect(stepSummary(emptyDraft(TODAY), "outcome", null)).toBe("");
  });

  it("lists the plan row by row before it is locked, and what locking fixes", () => {
    const rows = lockSummary({ ...walk, days: 42 }, { label: "Focus (0–10)", unit: "score" });
    expect(rows.map((r) => [r.label, plain(r.value)])).toEqual([
      ["Question", walk.question],
      ["A, the change", "10-minute walk after lunch"],
      ["B, the comparison", "No walk"],
      ["Outcome", "Focus (0–10), higher is better"],
      ["Measured", "3 pm"],
      ["Smallest difference that matters", "1 point"],
      ["Runs", "Tue 1 Dec 2026 – Mon 11 Jan 2027, 6 weeks"],
      ["Days are balanced", "Within each weekday"],
      ["Left out after a switch", "1 day"],
    ]);
    expect(rows.filter((r) => r.own).map((r) => r.label)).toEqual(["Question", "A, the change", "B, the comparison", "Measured"]);
    expect(LOCKED_AFTER.length).toBeGreaterThan(2);
  });

  it("makes a new plan from an earlier trial, with new dates and no seed", () => {
    const e = { protocol: { ...protocolOf({ ...walk, seed: "old", exploratory: ["hr.resting"] }), exploratory: ["hr.resting"], seed: "old" } } as Pick<Experiment, "protocol">;
    expect(draftFromExperiment(e, "2027-02-01")).toEqual({ ...walk, exploratory: ["hr.resting"], start: "2027-02-02", seed: null });
  });
});

describe("Experiments: dates and lengths", () => {
  it("writes a length in weeks and days", () => {
    expect(lengthWords(14)).toBe("2 weeks");
    expect(lengthWords(42)).toBe("6 weeks");
    expect(lengthWords(30)).toBe("4 weeks and 2 days");
    expect(lengthWords(15)).toBe("2 weeks and 1 day");
    expect(lengthWords(9)).toBe("9 days");
    expect(lengthWords(1)).toBe("1 day");
  });

  it("steps and compares dates across months and years", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(daysBetween("2026-11-30", "2026-12-07")).toBe(7);
    expect(daysBetween("2026-12-07", "2026-11-30")).toBe(-7);
    expect(spanWords("2026-11-30", "2026-12-27")).toBe("Mon 30 Nov – Sun 27 Dec");
    expect(spanWords("2026-12-07", "2027-01-17")).toBe("Mon 7 Dec 2026 – Sun 17 Jan 2027");
    expect(readDate("2026-12-07")).toBe("2026-12-07");
    for (const bad of ["", "2026-13-01", "2026-02-30", "7 Dec", "2026-12-7"]) expect(readDate(bad), bad).toBeNull();
  });
});

describe("Experiments: writing the core's numbers", () => {
  it("writes a size in the outcome's unit", () => {
    expect(amountText(1, "score")).toBe("1 point");
    expect(amountText(1.83, "score")).toBe("1.8 points");
    expect(amountText(2, "score")).toBe("2 points");
    expect(plain(amountText(30, "min"))).toBe("30 min");
    expect(plain(amountText(97.5, "clock"))).toBe("1 h 38 min");
    expect(plain(amountText(2.5, "count/min"))).toBe("2.5 bpm");
    expect(plain(amountText(12, "ms"))).toBe("12 ms");
    expect(amountText(0.04, "none")).toBe("0.04");
    expect(unitWords("score")).toBe("points on the 0 to 10 scale");
    expect(unitWords("min")).toBe("minutes");
    expect(unitWords("clock")).toBe("minutes");
    expect(unitWords("ms")).toBe("ms");
    expect(unitWords("count/min")).toBe("beats a minute");
  });

  it("writes a breathing rate in breaths, never as a pulse", () => {
    // Both are kept as a count a minute; the family says which it is.
    expect(writtenUnit("count/min", "breathing")).toBe("breaths/min");
    expect(writtenUnit("count/min", "heart")).toBe("count/min");
    expect(writtenUnit("%", "breathing")).toBe("%");
    expect(writtenUnit("count/min", undefined)).toBe("count/min");
    // One decimal, as the core's own sentences and the Timeline write it.
    expect(plain(amountText(1, "breaths/min"))).toBe("1.0 breaths/min");
    expect(plain(amountText(2.24, "breaths/min"))).toBe("2.2 breaths/min");
    expect(plain(differenceText(0.4167, "breaths/min"))).toBe("+0.4 breaths/min");
    expect(plain(differenceText(-0.02, "breaths/min"))).toBe("0.0 breaths/min");
    expect(plain(intervalText(-0.33, 1.195, "breaths/min"))).toBe("−0.3 to +1.2 breaths/min");
    expect(plain(intervalText(-Infinity, 1.195, "breaths/min"))).toBe("not bounded below, up to +1.2 breaths/min");
    expect(plain(valueText(14.52, "breaths/min"))).toBe("14.5 breaths/min");
    expect(valueText(null, "breaths/min")).toBe("No value");
    expect(unitWords("breaths/min")).toBe("breaths a minute");
    expect(tickText(-0.5, "breaths/min")).toBe("−0.5");
    expect(betterChoices("breaths/min").map((c) => c.label)).toEqual(["Higher is better", "Lower is better"]);
  });

  it("gives a difference its sign, and writes a value a hair from zero as zero", () => {
    expect(differenceText(1.83, "score")).toBe("+1.8 points");
    expect(differenceText(-0.94, "score")).toBe("−0.9 points");
    expect(plain(differenceText(-14.1, "min"))).toBe("−14 min");
    expect(differenceText(0, "score")).toBe("0 points");
    expect(differenceText(2, "score")).toBe("+2.0 points");
    expect(plain(differenceText(0.4167, "count/min"))).toBe("+0.4 bpm");
    expect(differenceText(-1240, "count")).toBe("−1,240");
    // The core's interval ends come from a search and can stop a few billionths from zero.
    expect(differenceText(5.000000081618253e-9, "score")).toBe("0 points");
    expect(differenceText(-4.785714546644512e-9, "score")).toBe("0 points");
    expect(plain(differenceText(-0.2, "min"))).toBe("0 min");
  });

  it("never writes an end that is not bounded as a number", () => {
    const texts = [
      differenceText(Infinity, "score"),
      differenceText(-Infinity, "min"),
      amountText(Infinity, "score"),
      intervalText(-Infinity, Infinity, "score"),
      intervalText(-Infinity, 0.9, "score"),
      intervalText(-2.6, Infinity, "score"),
      estimateWords(estimate({ difference: 2.75, low: -Infinity, high: Infinity }), "score").interval,
      bootstrapWords(estimate({ difference: 1, low: 0, high: 2 }), "score"),
    ];
    expect(texts).toEqual([
      "not bounded",
      "not bounded",
      "not bounded",
      "not bounded in either direction",
      "not bounded below, up to +0.9 points",
      "from −2.6 points, not bounded above",
      "not bounded in either direction",
      "Not available with fewer than 2 weeks.",
    ]);
    for (const t of texts) expect(t).not.toMatch(/Infinity|∞|NaN|e[-+]?\d/);
    expect(intervalText(-2.6, -0.9, "score")).toBe("−2.6 to −0.9 points");
    // Both ends get the same decimals, as in the core's own sentences, and an end at zero carries no sign.
    expect(intervalText(1.2, 3, "score")).toBe("+1.2 to +3.0 points");
    expect(intervalText(-4.785714546644512e-9, 0.81, "score")).toBe("0.0 to +0.8 points");
    expect(plain(intervalText(-0.33, 1.195, "count/min"))).toBe("−0.3 to +1.2 bpm");
    expect(plain(intervalText(-97.5, 77, "min"))).toBe("−1 h 38 min to +1 h 17 min");
    expect(intervalText(-420.4, 1310, "count")).toBe("−420 to +1,310");
    expect(intervalText(NaN, NaN, "score")).toBe("not available");
    expect(isOpen({ low: -Infinity, high: 2 })).toBe(true);
    expect(isOpen({ low: -1, high: 2 })).toBe(false);
  });

  it("writes a day's value as it was recorded", () => {
    expect(valueText(6, "score")).toBe("6");
    expect(valueText(6.5, "score")).toBe("6.5");
    expect(plain(valueText(432, "min"))).toBe("7 h 12 min");
    expect(valueText(null, "score")).toBe("No value");
    expect(valueText(NaN, "min")).toBe("No value");
  });

  it("names the direction in the outcome's own terms", () => {
    expect(betterWords("higher")).toBe("Higher is better");
    expect(betterWords("lower", "score")).toBe("Lower is better");
    expect(betterChoices("clock").map((c) => c.label)).toEqual(["Later is better", "Earlier is better"]);
    expect(designWords({ start: "2026-12-07", days: 42, blocking: "weekday", carryoverDays: 1 })).toBe("6 weeks from Mon 7 Dec 2026, each weekday balanced, 1 day left out after a switch");
    expect(designWords({ start: "2026-12-07", days: 20, blocking: "none", carryoverDays: 0 })).toBe("2 weeks and 6 days from Mon 7 Dec 2026, the whole trial balanced, no days left out after a switch");
  });
});

describe("Experiments: the calendar of days", () => {
  const days = Array.from({ length: 12 }, (_, i) => ({ date: addDays("2026-11-26", i), condition: (i % 3 === 0 ? "a" : "b") as "a" | "b", analysed: i % 4 !== 1, adherence: i === 2 ? ("done" as const) : i === 3 ? ("not_done" as const) : null }));

  it("lays the days out in weeks from Monday, with gaps before the first day and after the last", () => {
    const weeks = calendarWeeks(days, "2026-11-30");
    expect(weeks).toHaveLength(3);
    expect(weeks[0]!.days.map((d) => d?.date ?? null)).toEqual([null, null, null, "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29"]);
    expect(weeks[1]!.days.map((d) => d?.dayOfMonth)).toEqual([30, 1, 2, 3, 4, 5, 6]);
    expect(weeks[2]!.days.map((d) => d?.date ?? null)).toEqual(["2026-12-07", null, null, null, null, null, null]);
    // The month is named on the first day shown of each month.
    expect(weeks.flatMap((w) => w.days).filter((d) => d?.month).map((d) => [d!.date, d!.month])).toEqual([
      ["2026-11-26", "Nov"],
      ["2026-12-01", "Dec"],
    ]);
    const flat = weeks.flatMap((w) => w.days).filter((d) => d !== null);
    expect(flat.map((d) => d.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(flat.filter((d) => d.today).map((d) => d.date)).toEqual(["2026-11-30"]);
    expect(flat.filter((d) => d.started).map((d) => d.date)).toEqual(["2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30"]);
    // A plan that has not been locked has no today.
    expect(calendarWeeks(days, null).flatMap((w) => w.days).some((d) => d?.today || d?.started)).toBe(false);
  });

  it("says a day in words, so the letter and the state never rest on colour", () => {
    const flat = calendarWeeks(days, "2026-11-30").flatMap((w) => w.days).filter((d) => d !== null);
    const labels: [string, string] = ["Walk", "No walk"];
    expect(dayWords(flat[0]!, labels, { marks: true })).toBe("Thu 26 Nov, A · Walk, not marked");
    expect(dayWords(flat[1]!, labels, { marks: true })).toBe("Fri 27 Nov, B · No walk, left out of the comparison because it follows a switch, not marked");
    expect(dayWords(flat[2]!, labels, { marks: true })).toBe("Sat 28 Nov, B · No walk, marked done");
    expect(dayWords(flat[3]!, labels, { marks: true })).toBe("Sun 29 Nov, A · Walk, marked not done");
    expect(dayWords(flat[4]!, labels, { marks: true })).toBe("Mon 30 Nov, B · No walk, today");
    expect(dayWords(flat[6]!, labels)).toBe("Wed 2 Dec, A · Walk");
    expect(conditionWords(labels, "b")).toBe("B · No walk");
    expect(markedLine("2026-11-30", "not_done", labels, "b")).toBe("Marked not done: Mon 30 Nov, B · No walk.");
  });

  it("says how many days count from the core's own totals", () => {
    const s = { assignments: days, analysed: { a: 3, b: 6 } };
    expect(analysedWords(s, 1)).toBe("Counted in the comparison: 3 days with A and 6 with B, of 12 days in all. A day that follows a switch is left out.");
    expect(analysedWords(s, 2)).toBe("Counted in the comparison: 3 days with A and 6 with B, of 12 days in all. The 2 days that follow a switch are left out.");
    expect(analysedWords({ assignments: days, analysed: { a: 6, b: 6 } }, 0)).toBe("Every day counts in the comparison: 6 days with A and 6 with B.");
  });
});

describe("Experiments: the list of trials", () => {
  const t = (id: string, status: "scheduled" | "running" | "finished" | "stopped", start: string, end: string) => ({ id, question: `Question ${id}`, status, start, end });
  const list = [t("exp-1", "finished", "2026-08-03", "2026-09-13"), t("exp-2", "running", "2026-11-19", "2026-12-30"), t("exp-3", "stopped", "2026-10-01", "2026-10-28"), t("exp-4", "scheduled", "2026-12-03", "2026-12-30"), t("exp-5", "finished", "2026-10-05", "2026-11-15")];

  it("groups by status, running first, and leaves out a status with nothing in it", () => {
    expect(groupTrials(list).map((g) => [g.label, g.trials.map((x) => x.id)])).toEqual([
      ["Running now", ["exp-2"]],
      ["Not started yet", ["exp-4"]],
      ["Finished", ["exp-1", "exp-5"]],
      ["Stopped early", ["exp-3"]],
    ]);
    expect(groupTrials([])).toEqual([]);
    expect(groupTrials([list[0]!]).map((g) => g.status)).toEqual(["finished"]);
    expect((["scheduled", "running", "finished", "stopped"] as const).map(statusLabel)).toEqual(["Not started", "Running", "Finished", "Stopped"]);
  });

  it("says where each trial stands", () => {
    expect(progressWords(list[1]!, TODAY)).toBe("Day 12 of 42");
    expect(progressWords(list[3]!, TODAY)).toBe("Starts Thu 3 Dec");
    expect(progressWords(t("x", "scheduled", "2026-12-01", "2026-12-28"), TODAY)).toBe("Starts tomorrow");
    expect(progressWords(list[0]!, TODAY)).toBe("Ended Sun 13 Sep");
    expect(progressWords(list[2]!, TODAY)).toBe("Stopped early");
    expect(progressWords(list[2]!, TODAY, "2026-10-12")).toBe("Stopped Mon 12 Oct");
    expect(plain(plannedWords(list[2]!))).toMatch(/^Planned for .+ – Wed 28 Oct$/);
    expect(plannedWords(list[1]!)).toBe(spanWords(list[1]!.start, list[1]!.end));
  });
});

describe("Experiments: an estimate on an axis", () => {
  it("makes an axis that holds every bounded value, with round ticks and zero among them", () => {
    const axis = axisFor([0, 1, -1, 2.59, 1.92, 3.25, Infinity, NaN]);
    expect(axis.min).toBeLessThan(-1);
    expect(axis.max).toBeGreaterThan(3.25);
    expect(axis.ticks).toContain(0);
    expect(axis.ticks.every((v) => v >= axis.min && v <= axis.max)).toBe(true);
    for (let i = 1; i < axis.ticks.length; i++) expect(axis.ticks[i]! - axis.ticks[i - 1]!).toBeCloseTo(axis.ticks[1]! - axis.ticks[0]!, 9);
    // Nothing bounded at all still gives an axis to draw on.
    expect(axisFor([Infinity, -Infinity])).toMatchObject({ min: expect.any(Number), max: expect.any(Number) });
    expect(axisFor([2, 2]).max).toBeGreaterThan(axisFor([2, 2]).min);
  });

  it("puts an end that is not bounded at the edge and marks it open", () => {
    const axis = axisFor([0, 1, -1, 2.75]);
    expect(place(Infinity, axis)).toBe(1);
    expect(place(-Infinity, axis)).toBe(0);
    expect(place(axis.min, axis)).toBe(0);
    expect(place((axis.min + axis.max) / 2, axis)).toBeCloseTo(0.5, 9);
    expect(intervalMark({ difference: 2.75, low: -Infinity, high: Infinity }, axis)).toMatchObject({ from: 0, to: 1, openLow: true, openHigh: true });
    const closed = intervalMark({ difference: 0.5, low: -0.5, high: 1.5 }, axis);
    expect(closed).toMatchObject({ openLow: false, openHigh: false });
    expect(closed.from).toBeLessThan(closed.at);
    expect(closed.at).toBeLessThan(closed.to);
  });

  it("divides the axis at the locked thresholds, with better on the side the plan chose", () => {
    const axis = axisFor([0, 1, -1, 2.5, -2.5]);
    const up = zoneBands(axis, 1, "higher");
    expect(up.map((z) => z.kind)).toEqual(["worse", "small", "better"]);
    expect(up.map((z) => z.label)).toEqual(["Worse", "Too small to matter", "Better"]);
    expect(up[0]!.to).toBeCloseTo(place(-1, axis), 9);
    expect(up[2]!.from).toBeCloseTo(place(1, axis), 9);
    expect(zoneBands(axis, 1, "lower").map((z) => z.kind)).toEqual(["better", "small", "worse"]);
  });

  it("labels a tick with a sign and nothing longer than it needs", () => {
    expect(tickText(0, "score")).toBe("0");
    expect(tickText(0, "min")).toBe("0");
    expect(tickText(-0.5, "count/min")).toBe("−0.5");
    expect(tickText(0.25, "count/min")).toBe("+0.25");
    expect(tickText(1.5, "score")).toBe("+1.5");
    expect(tickText(-2, "score")).toBe("−2");
    expect(tickText(30, "min")).toBe("+30m");
    expect(tickText(-90, "min")).toBe("−1h 30m");
    expect(tickText(6, "score", false)).toBe("6");
  });

  it("says the verdict plainly, and as a reading so far while days remain", () => {
    const labels: [string, string] = ["Walk", "No walk"];
    expect(verdictWords("better", labels, false)).toEqual({ name: "Better", headline: "“Walk” was better.", glyph: "better" });
    expect(verdictWords("worse", labels, false)).toEqual({ name: "Worse", headline: "“Walk” was worse.", glyph: "worse" });
    expect(verdictWords("no_meaningful_difference", labels, false)).toEqual({ name: "No meaningful difference", headline: "No difference that matters.", glyph: "same" });
    expect(verdictWords("inconclusive", labels, false)).toEqual({ name: "Inconclusive", headline: "This trial could not tell.", glyph: "unclear" });
    expect(verdictWords("better", labels, true).headline).toBe("So far, “Walk” looks better.");
    expect(verdictWords("inconclusive", labels, true).headline).toBe("It is too early to tell.");
  });
});

describe("Experiments: the address of each part", () => {
  it("reads and writes the part after #experiments", () => {
    const a = "exp-0123456789ab";
    const b = "exp-ba9876543210";
    const views = [{ kind: "home" as const }, { kind: "design" as const }, { kind: "trial" as const, id: a }, { kind: "readout" as const, id: a }, { kind: "repeats" as const, ids: [a, b] }];
    expect(views.map(hashOfView)).toEqual(["#experiments", "#experiments/new", `#experiments/${a}`, `#experiments/${a}/readout`, `#experiments/repeats/${a}+${b}`]);
    for (const v of views) expect(viewFromHash(hashOfView(v))).toEqual(v);
    expect(viewFromHash("#week")).toBeNull();
    // Anything that is not one of the core's ids opens the list: an address is never trusted as text.
    expect(viewFromHash("#experiments/<img src=x>")).toEqual({ kind: "home" });
    expect(viewFromHash(`#experiments/repeats/${a}`)).toEqual({ kind: "home" });
    expect(viewFromHash(`#experiments/${a}/anything`)).toEqual({ kind: "trial", id: a });
  });
});

describe("Experiments: plain words", () => {
  it("glosses each term of the trade in a sentence a newcomer can read", () => {
    expect(GLOSS.interval).toMatch(/randomisation interval\)\.$/);
    for (const text of Object.values(GLOSS)) expect(text.endsWith(".")).toBe(true);
    for (const q of EXAMPLE_QUESTIONS) expect(q.endsWith("?")).toBe(true);
  });
});

// ───────────────────────────────────────────────────────────── flows

const realNow = trialClock.now;

async function onScreen(c: MeridianCore): Promise<MeridianCore> {
  expect(await switchCore(async () => c)).toBe(true);
  setDisplayZone(ZONE);
  trialClock.now = () => NOW;
  resetExperiments();
  return c;
}

const mock = () => createMockMeridian({ latencyMs: 0, timeScale: 0 });

/** A core that counts how often the plan is checked. */
function counting(c: MeridianCore): { core: MeridianCore; checks: ProtocolInput[] } {
  const checks: ProtocolInput[] = [];
  return { checks, core: { ...c, experiments: { ...c.experiments, check: (p) => (checks.push(p), c.experiments.check(p)) } } };
}

/** Lets promises that are already resolved run. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** Waits until the designer has heard back from the core about the plan and its previews. */
async function idle(): Promise<void> {
  for (let i = 0; i < 600; i++) {
    await new Promise((r) => setTimeout(r, 5));
    if (!checking.value && !precision.value?.loading && !schedule.value?.loading) return settle();
  }
  throw new Error("The designer did not come to rest.");
}

afterEach(async () => {
  vi.useRealTimers();
  trialClock.now = realNow;
  await switchCore(() => Promise.reject({ code: "cancelled", message: "end of test" }));
});

describe("Experiments: what the core says about a plan", () => {
  it("finds the step of each of the core's sentences, and shows one it does not know on the last step", async () => {
    const c = mock();
    const bad = await c.experiments.check({
      question: "",
      conditions: ["Walk", "walk "],
      outcome: { column: "no.such", measuredAt: "x".repeat(41) },
      better: "sideways" as never,
      meaningfulDifference: 0,
      design: { start: "2026-11-01", days: 7, blocking: "sometimes" as never, carryoverDays: 3 },
      exploratory: ["nope"],
      seed: "no spaces",
    });
    expect(bad.problems.map((p) => [problemStep(p), p])).toEqual([
      ["question", "The question must be text of 1 to 200 characters."],
      ["conditions", "The two conditions must differ."],
      ["outcome", '"no.such" is not a measure or rating Meridian knows.'],
      ["outcome", "When the outcome is measured must be text of 1 to 40 characters."],
      ["outcome", 'Say whether higher or lower is better for the outcome ("higher" or "lower").'],
      ["difference", "The difference that matters must be a number above 0, chosen before the first day."],
      ["schedule", "The first day must be today or later."],
      ["schedule", "A trial runs 14 to 84 days."],
      ["schedule", 'Blocking must be "weekday" or "none".'],
      ["schedule", "Carryover days must be 0, 1 or 2."],
      ["outcome", '"nope" is not a measure or rating Meridian knows.'],
      ["schedule", 'A seed is letters, digits, "-" and "_", at most 40 characters.'],
    ]);
    const more = await c.experiments.check({ ...protocolOf(walk), conditions: ["", ""], outcome: { column: "" }, design: { start: "soon", days: 28, blocking: "weekday", carryoverDays: 1 }, exploratory: ["log.focus", "a", "b", "c", "d", "e"] as string[] });
    expect(more.problems.map((p) => problemStep(p))).toEqual(["conditions", "outcome", "schedule", "outcome"]);
    expect(stepProblems(bad, "conditions")).toEqual(["The two conditions must differ."]);
    expect(stepProblems(bad, "precision")).toEqual([]);
    // The last step lists everything, including a sentence no step claims.
    const odd: ProtocolCheck = { ok: false, refused: null, problems: ["Something new the core checks."], outcome: null };
    expect(problemStep(odd.problems[0]!)).toBeNull();
    expect(stepProblems(odd, "question")).toEqual([]);
    expect(stepProblems(odd, "lock")).toEqual(odd.problems);
    expect(stepProblems(bad, "lock")).toEqual(bad.problems);
    expect(stepProblems(null, "lock")).toEqual([]);
  });

  it("shows the refusal on the question, the conditions and the last step, exactly as the core words it", async () => {
    const c = mock();
    const refused = await c.experiments.check({ ...protocolOf(walk), question: "Does 0.5 mg of melatonin help me fall asleep?" });
    expect(refused.refused).toBe(REFUSAL);
    expect(stepRefusal(refused, "question")).toBe(REFUSAL);
    expect(stepRefusal(refused, "conditions")).toBe(REFUSAL);
    expect(stepRefusal(refused, "lock")).toBe(REFUSAL);
    expect(stepRefusal(refused, "outcome")).toBeNull();
    expect(stepBlockers(refused, "question")).toEqual([REFUSAL]);
    expect(stepBlockers(await c.experiments.check(protocolOf(walk)), "lock")).toEqual([]);
  });

  it("offers the nine ratings first, then the vault's measures by family, and never a coverage column", async () => {
    const c = mock();
    const groups = outcomeGroups(await c.query.dayColumns());
    expect(groups[0]!.label).toBe("Ratings you give");
    expect(groups[0]!.choices.map((x) => x.column)).toEqual(["log.energy", "log.focus", "log.fog", "log.mood", "log.alertness", "log.soreness", "log.appetite", "log.effort", "log.sleep-quality"]);
    // A rating the vault already has takes the core's name; one never logged gets the Log's.
    expect(findOutcome(groups, "log.fog")).toEqual({ column: "log.fog", label: "Afternoon fog (0–10)", unit: "score" });
    expect(findOutcome(groups, "log.focus")).toEqual({ column: "log.focus", label: "Focus (0–10)", unit: "score" });
    const all = groups.flatMap((g) => g.choices.map((x) => x.column));
    expect(new Set(all).size).toBe(all.length);
    expect(all.some((id) => id.startsWith("cov.") || id.startsWith("mix."))).toBe(false);
    expect(all).toContain("sleep.asleep");
    expect(groups.find((g) => g.id === "sleep")!.label).toBe("Sleep");
    expect(filterOutcomes(groups, "resting heart").flatMap((g) => g.choices.map((x) => x.column))).toEqual(["hr.resting"]);
    expect(filterOutcomes(groups, "  ")).toBe(groups);
    expect(filterOutcomes(groups, "zzz")).toEqual([]);
    // Every choice is one the core accepts.
    for (const column of all) expect((await c.experiments.check({ ...protocolOf(walk), outcome: { column } })).outcome, column).not.toBeNull();
    const units = new Map((await c.query.dayColumns()).map((x) => [x.id, x]));
    expect(unitOfColumn("sleep.asleep", units)).toBe("min");
    expect(unitOfColumn("log.focus", units)).toBe("score");
    expect(unitOfColumn("made.up", units)).toBe("none");
    // A breathing rate is offered, watched and read in its own unit; a heart rate keeps the one they share.
    expect(findOutcome(groups, "resp.night")!.unit).toBe("breaths/min");
    expect(findOutcome(groups, "hr.resting")!.unit).toBe("count/min");
    expect(unitOfColumn("resp.night", units)).toBe("breaths/min");
    expect(unitOfColumn("hr.resting", units)).toBe("count/min");
    expect(readoutUnit({ outcome: { column: "resp.night", unit: "count/min" } }, units)).toBe("breaths/min");
    expect(readoutUnit({ outcome: { column: "hr.resting", unit: "count/min" } }, units)).toBe("count/min");
    expect(readoutUnit({ outcome: { column: "made.up", unit: "count/min" } }, units)).toBe("count/min");
    // The core's name for the outcome once it has checked the plan, the list's own until then; the same written unit either way.
    expect(namedOutcome(null, "resp.night", groups, units)).toEqual(findOutcome(groups, "resp.night"));
    expect(namedOutcome({ label: "Overnight respiratory rate", unit: "count/min" }, "resp.night", groups, units)).toEqual({ label: "Overnight respiratory rate", unit: "breaths/min" });
    expect(namedOutcome({ label: "Resting heart rate", unit: "count/min" }, "hr.resting", groups, units)).toEqual({ label: "Resting heart rate", unit: "count/min" });
    expect(namedOutcome(null, "", groups, units)).toBeNull();
  });
});

describe("Experiments: designing a trial on the mock core", () => {
  it("checks the plan a pause after the last keystroke, once, and not while typing", async () => {
    vi.useFakeTimers();
    const { core: c, checks } = counting(mock());
    await onScreen(c);
    startDesign();
    expect(exView.value).toEqual({ kind: "design" });
    for (const question of ["D", "Do", "Does a walk", walk.question]) {
      patchDraft({ question });
      await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS - 50);
    }
    expect(checks).toHaveLength(0);
    expect(checking.value).toBe(true);
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checks).toHaveLength(1);
    expect(checks[0]!.question).toBe(walk.question);
    expect(checking.value).toBe(false);
    // Nothing more is asked while nothing changes.
    await vi.advanceTimersByTimeAsync(10 * CHECK_DELAY_MS);
    expect(checks).toHaveLength(1);
    // The core has no complaint about the question itself; what it says about the empty steps waits for those steps.
    expect(stepBlockers(check.value, "question")).toEqual([]);
    expect(stepBlockers(check.value, "conditions")).toEqual(["There must be two conditions, each text of 1 to 80 characters."]);
    expect([...touched.value]).toEqual(["question"]);
  });

  it("drops an answer about a plan that has since changed", async () => {
    const base = mock();
    let release: (() => void) | null = null;
    const slow: MeridianCore = {
      ...base,
      experiments: {
        ...base.experiments,
        check: async (p) => {
          const res = await base.experiments.check(p);
          if (p.question.includes("melatonin")) await new Promise<void>((r) => (release = r));
          return res;
        },
      },
    };
    await onScreen(slow);
    patchDraft({ ...walk, question: "Does melatonin help?" }, { now: true });
    await settle();
    expect(release).not.toBeNull();
    patchDraft({ question: walk.question }, { now: true });
    await settle();
    expect(check.value).toMatchObject({ ok: true, refused: null });
    release!();
    await settle();
    // The late refusal was about the earlier question and is not shown.
    expect(check.value).toMatchObject({ ok: true, refused: null });
    expect(checking.value).toBe(false);
  });

  it("stays on the question when the core refuses it, and says why in the core's words", async () => {
    await onScreen(mock());
    startDesign();
    patchDraft({ question: "Does 0.5 mg of melatonin help me fall asleep?" });
    expect(await goNext()).toBe(false);
    expect(step.value).toBe("question");
    expect(check.value!.refused).toBe(REFUSAL);
    await settle();
    expect(announcement.value).toBe(REFUSAL);
    patchDraft({ question: walk.question });
    expect(await goNext()).toBe(true);
    expect(step.value).toBe("conditions");
    expect(furthest.value).toBe(1);
  });

  it("walks the whole flow: each step waits for the core, the previews follow the plan, and the lock keeps the schedule that was shown", async () => {
    const c = await onScreen(mock());
    startDesign(EXAMPLE_QUESTIONS[0]);
    expect(draft.value.question).toBe(EXAMPLE_QUESTIONS[0]);
    patchDraft({ question: walk.question });
    expect(await goNext()).toBe(true);

    // Conditions: the same routine twice is the core's problem to name.
    patchDraft({ a: "Walk", b: "walk " });
    expect(await goNext()).toBe(false);
    expect(stepBlockers(check.value, "conditions")).toEqual(["The two conditions must differ."]);
    patchDraft({ a: walk.a, b: walk.b });
    expect(await goNext()).toBe(true);
    expect(step.value).toBe("outcome");

    // Outcome: the measure and which way is better.
    patchDraft({ column: "log.focus", measuredAt: "3 pm" }, { now: true });
    expect(await goNext()).toBe(false);
    expect(stepBlockers(check.value, "outcome")).toEqual(['Say whether higher or lower is better for the outcome ("higher" or "lower").']);
    patchDraft({ better: "higher" }, { now: true });
    expect(await goNext()).toBe(true);
    expect(check.value!.outcome).toEqual({ label: "Focus (0–10)", unit: "score" });

    // Difference.
    expect(await goNext()).toBe(false);
    expect(stepBlockers(check.value, "difference")).toEqual(["The difference that matters must be a number above 0, chosen before the first day."]);
    patchDraft({ difference: "1" });
    expect(await goNext()).toBe(true);
    expect(step.value).toBe("precision");

    // Precision: focus has never been logged in this vault, and the core says so.
    await loadPrecision();
    expect(precision.value).toMatchObject({ loading: false, problem: null });
    expect(precision.value!.data!.fit).toBeNull();
    expect(precision.value!.data!.lines).toEqual(["There are fewer than 28 recorded days of this outcome in the last 180, so Meridian cannot yet say how precise a trial would be."]);
    expect(precisionPicture(precision.value!.data!, 1, "score", 28)).toBeNull();

    // Back to the outcome, to one with a history; nothing typed is lost.
    expect(goStep("outcome")).toBe(true);
    expect(draft.value).toMatchObject({ question: walk.question, a: walk.a, b: walk.b, difference: "1" });
    patchDraft({ column: "log.fog", better: "lower" }, { now: true });
    expect(goStep("precision")).toBe(true);
    const pre = (await loadPrecision())!;
    expect(pre.fit!.days).toBeGreaterThan(100);
    expect(pre.lengths.map((l) => l.days)).toEqual([14, 28, 42]);
    expect(pre.lines).toHaveLength(3);
    expect(pre.lines[0]).toMatch(/^With 2 weeks /);
    const picture = precisionPicture(pre, 1, "score", draft.value.days)!;
    expect(picture.rows.map((r) => r.label)).toEqual(["2 weeks", "4 weeks", "6 weeks"]);
    expect(picture.rows.map((r) => r.chosen)).toEqual([false, true, false]);
    expect(picture.matters).toBe("1 point");
    for (const [i, r] of picture.rows.entries()) {
      // Each bar is as wide as the core's width and centred on no difference; a longer trial gives a narrower one.
      expect(r.from + r.to).toBeCloseTo(1, 9);
      expect(r.width).toBe(amountText(pre.lengths[i]!.medianWidth, "score"));
      if (i > 0) expect(r.to - r.from).toBeLessThan(picture.rows[i - 1]!.to - picture.rows[i - 1]!.from);
    }
    expect(picture.bandFrom + picture.bandTo).toBeCloseTo(1, 9);
    expect(fitWords(pre, "Afternoon fog (0–10)")).toMatch(/^Worked out from \d+ recorded days of afternoon fog \(0–10\) in the last 180, with \d+% of days missing\.$/);
    // The same plan is not asked about twice.
    const again = counting(c);
    expect(await loadPrecision(again.core)).toBe(pre);

    // A longer trial adds its own length to the preview.
    patchDraft({ days: 56 }, { now: true });
    await idle();
    const longer = (await loadPrecision())!;
    expect(longer.lengths.map((l) => l.days)).toEqual([14, 28, 42, 56]);
    patchDraft({ days: 28 }, { now: true });
    await idle();

    // Schedule: the core draws the days and names the seed, which stays with the plan.
    expect(await goNext()).toBe(true);
    expect(step.value).toBe("schedule");
    const first = (await drawSchedule())!;
    expect(draft.value.seed).toBe(first.seed);
    expect(first.assignments).toHaveLength(28);
    expect(first.assignments[0]!.date).toBe("2026-12-01");
    for (const row of first.balance) expect(row).toMatchObject({ a: 2, b: 2 });
    expect(await drawSchedule()).toBe(first);
    // A change to the dates keeps the seed, and the picture follows.
    patchDraft({ carryoverDays: 0 }, { now: true });
    await idle();
    expect(schedule.value!.data!.seed).toBe(first.seed);
    expect(schedule.value!.data!.assignments.map((a) => a.condition)).toEqual(first.assignments.map((a) => a.condition));
    expect(schedule.value!.data!.assignments.every((a) => a.analysed)).toBe(true);
    expect(analysedWords(schedule.value!.data!, 0)).toBe("Every day counts in the comparison: 14 days with A and 14 with B.");
    // Drawing again takes a new seed from the core.
    const second = (await drawSchedule(core.peek(), true))!;
    expect(second.seed).not.toBe(first.seed);
    expect(draft.value.seed).toBe(second.seed);
    await idle();
    expect(announcement.value).toBe("A new schedule was drawn.");
    // A first day in the past is the core's problem to name, on this step.
    patchDraft({ start: "2026-11-01" }, { now: true });
    expect(await goNext()).toBe(false);
    expect(stepBlockers(check.value, "schedule")).toEqual(["The first day must be today or later."]);
    patchDraft({ start: TODAY }, { now: true });
    await idle();
    const shown = schedule.value!.data!;
    expect(shown.seed).toBe(second.seed);
    expect(shown.assignments[0]!.date).toBe(TODAY);

    // Lock: the trial has exactly the days that were on screen.
    expect(await goNext()).toBe(true);
    expect(step.value).toBe("lock");
    goBack();
    expect(step.value).toBe("schedule");
    expect(await goNext()).toBe(true);
    const e = (await lockTrial())!;
    expect(e.id).toMatch(/^exp-[0-9a-f]{12}$/);
    expect(e.status).toBe("running");
    expect(e.protocol).toMatchObject({ question: walk.question, conditions: [walk.a, walk.b], outcome: { column: "log.fog", measuredAt: "3 pm" }, better: "lower", meaningfulDifference: 1, seed: second.seed, design: { start: TODAY, days: 28, blocking: "weekday", carryoverDays: 0 } });
    expect(e.assignments.map(({ date, condition, analysed }) => ({ date, condition, analysed }))).toEqual(shown.assignments);
    expect(exView.value).toEqual({ kind: "trial", id: e.id });
    await idle();
    expect(announcement.value).toBe("Locked. The trial starts on Mon 30 Nov.");
    // The designer is empty again, ready for another plan.
    expect(draft.value).toEqual(emptyDraft(TODAY));
    expect(step.value).toBe("question");
    expect(check.value).toBeNull();
    expect(await c.experiments.list()).toEqual([{ id: e.id, question: walk.question, status: "running", start: TODAY, end: "2026-12-27" }]);
  });

  it("does not lock a plan the core refuses, and says why", async () => {
    const c = await onScreen(mock());
    startDesign();
    patchDraft({ ...walk, question: "Should I take my medication after dinner?", start: TODAY }, { now: true });
    expect(await lockTrial()).toBeNull();
    expect(check.value!.refused).toBe(REFUSAL);
    await settle();
    expect(announcement.value).toBe(REFUSAL);
    expect(await c.experiments.list()).toEqual([]);
    // Every step now shows its problems.
    expect(touched.value.size).toBe(STEPS.length);
    // A lock the core turns down at the last moment is said in its words.
    patchDraft({ question: walk.question }, { now: true });
    await runCheck();
    const refusing: MeridianCore = { ...c, experiments: { ...c.experiments, lock: () => Promise.reject({ code: "invalid_query", message: "The first day must be today or later." }) } };
    await onScreen(refusing);
    patchDraft({ ...walk, start: TODAY }, { now: true });
    expect(await lockTrial()).toBeNull();
    expect(designProblem.value).toBe("Not locked. The first day must be today or later.");
  });

  it("starts a repeat from an earlier trial's plan, on a later step, with nothing locked yet", async () => {
    const c = await onScreen(mock());
    const e = await c.experiments.lock({ ...protocolOf({ ...walk, start: TODAY }), seed: "first-run" });
    designAgain(e);
    expect(exView.value).toEqual({ kind: "design" });
    expect(draft.value).toMatchObject({ question: walk.question, a: walk.a, b: walk.b, column: "log.focus", better: "higher", difference: "1", days: 28, start: "2026-12-01", seed: null });
    expect(step.value).toBe("question");
    expect(goStep("schedule")).toBe(true);
    expect(goStep("lock")).toBe(false);
    expect((await drawSchedule())!.seed).not.toBe("first-run");
  });
});

describe("Experiments: a running trial on the mock core", () => {
  async function running(): Promise<{ c: MeridianCore; e: Experiment }> {
    const c = await onScreen(mock());
    const e = await c.experiments.lock({ ...protocolOf({ ...walk, start: TODAY }), seed: "run-1" });
    return { c, e };
  }

  it("records that today's routine was shown once, however often it is on screen", async () => {
    const { c, e } = await running();
    const [t] = await c.experiments.today();
    expect(t).toMatchObject({ id: e.id, date: TODAY, condition: e.assignments[0]!.condition, label: e.assignments[0]!.condition === "a" ? walk.a : walk.b });
    expect((await c.experiments.audit(e.id)).records).toBe(1);
    expect(await noteShown({ id: e.id, date: TODAY })).toBe(true);
    expect(await noteShown({ id: e.id, date: TODAY })).toBe(false);
    expect(await noteShown({ id: e.id, date: TODAY })).toBe(false);
    expect((await c.experiments.audit(e.id)).records).toBe(2);
    expect((await c.experiments.get(e.id)).assignments[0]!.shown).toBe(true);
    // The core turns down a day outside the trial; nothing is written, and the day is not remembered as shown.
    expect(await noteShown({ id: e.id, date: "2027-06-01" })).toBe(false);
    expect((await c.experiments.audit(e.id)).records).toBe(2);
  });

  it("marks a day done or not done, says so, and keeps the earlier mark in the record", async () => {
    const { c, e } = await running();
    const done = markDay({ id: e.id, date: TODAY, adherence: "done" });
    expect(marking.value).toBe(`${e.id}:${TODAY}`);
    // A second mark while the first is being written does nothing.
    expect(await markDay({ id: e.id, date: TODAY, adherence: "not_done" })).toBeNull();
    const after = (await done)!;
    expect(marking.value).toBeNull();
    expect(after.assignments[0]!.adherence).toBe("done");
    await settle();
    expect(announcement.value).toBe(`Marked done: Mon 30 Nov, ${conditionWords([walk.a, walk.b], e.assignments[0]!.condition)}.`);
    const changed = (await markDay({ id: e.id, date: TODAY, adherence: "not_done" }))!;
    expect(changed.assignments[0]!.adherence).toBe("not_done");
    // Locked, marked done, marked not done: three records, all holding.
    const audit = await c.experiments.audit(e.id);
    expect(audit).toMatchObject({ records: 3, intact: true });
    expect(auditWords(audit)).toEqual({ intact: true, title: "The record holds", line: "All 3 records of the audit trail hold: nothing has changed since the trial was locked." });
    expect(trialProblem.value).toBeNull();
  });

  it("says in the core's words why a day that has not started cannot be marked", async () => {
    const { e } = await running();
    expect(await markDay({ id: e.id, date: "2026-12-01", adherence: "done" })).toBeNull();
    expect(trialProblem.value).toBe("Not marked. A day can be marked once it has started, not before.");
    expect(marking.value).toBeNull();
    // The next mark that goes through clears the message.
    expect(await markDay({ id: e.id, date: TODAY, adherence: "done" })).not.toBeNull();
    expect(trialProblem.value).toBeNull();
  });

  it("has no readout on the first day, and passes on the core's sentence about it", async () => {
    const { c, e } = await running();
    await markDay({ id: e.id, date: TODAY, adherence: "done" });
    const why = await c.experiments.readout({ id: e.id }).then(
      () => null,
      (x) => toCoreError(x),
    );
    expect(why).toEqual({ code: "not_found", message: "There are not yet two analysed days of each condition with focus (0–10) recorded, so there is no readout." });
    // Nothing has passed yet, so the counts are all zero and there is no warning.
    const rows = adherenceRows((await c.experiments.get(e.id)).adherence, [walk.a, walk.b]);
    expect(rows.map((r) => [r.condition, r.label, r.assigned])).toEqual([
      ["a", walk.a, 0],
      ["b", walk.b, 0],
    ]);
  });

  it("stops a trial only after the confirming step, with the reason kept, and the trial stays on the list", async () => {
    const { c, e } = await running();
    // Nothing is open: nothing is stopped.
    expect(await confirmStop()).toBeNull();
    askStop(e.id);
    expect(stopping.value).toEqual({ id: e.id, reason: "", busy: false });
    cancelStop();
    expect(stopping.value).toBeNull();
    expect((await c.experiments.get(e.id)).status).toBe("running");
    askStop(e.id);
    patchStopReason("x".repeat(260));
    expect(stopping.value!.reason).toHaveLength(200);
    patchStopReason("  Exams moved  ");
    const stopped = (await confirmStop())!;
    expect(stopped).toMatchObject({ status: "stopped", stopped: { reason: "Exams moved" } });
    expect(stopping.value).toBeNull();
    await settle();
    expect(announcement.value).toBe("The trial is stopped. It stays on record, with its days so far.");
    expect(await c.experiments.list()).toEqual([{ id: e.id, question: walk.question, status: "stopped", start: TODAY, end: "2026-12-27" }]);
    expect(await c.experiments.today()).toEqual([]);
    expect(progressWords(summaryOf(stopped), TODAY)).toBe("Stopped early");
    // Stopping is itself a record, and the record still holds.
    expect(await c.experiments.audit(e.id)).toMatchObject({ records: 2, intact: true });
    // Without a reason, none is made up.
    const other = await c.experiments.lock({ ...protocolOf({ ...walk, start: TODAY }), seed: "run-2" });
    askStop(other.id);
    expect((await confirmStop())!.stopped).toMatchObject({ reason: null });
  });

  it("forgets the plan, the open part and the day picked when the vault changes", async () => {
    const { e } = await running();
    startDesign();
    patchDraft({ question: walk.question }, { now: true });
    chosenDay.value = TODAY;
    askStop(e.id);
    await onScreen(mock());
    expect(draft.value).toEqual(emptyDraft(TODAY));
    expect(exView.value).toEqual({ kind: "home" });
    expect(chosenDay.value).toBeNull();
    expect(stopping.value).toBeNull();
    expect(today()).toBe(TODAY);
  });
});

// ───────────────────────────────────────────────────────────── a trial that has been lived through

/** The invented person rates focus near 5, a little higher at weekends, with `effect` added on walk days. */
function lived(o: { seed: string; effect: number; noise: number; ago: number; days: number; carry: number; m?: number; exploratory?: string[] }) {
  const rng = createRng(`test|${o.seed}`);
  return {
    protocol: {
      question: walk.question,
      conditions: [walk.a, walk.b] as [string, string],
      outcome: { column: "log.focus", measuredAt: "3 pm" },
      better: "higher" as const,
      meaningfulDifference: o.m ?? 1,
      design: { days: o.days, blocking: "weekday" as const, carryoverDays: o.carry },
      seed: o.seed,
      ...(o.exploratory ? { exploratory: o.exploratory } : {}),
    },
    startedDaysAgo: o.ago,
    day: ({ index, condition }: { index: number; condition: "a" | "b" }) => ({
      rating: index % 13 === 7 ? null : Math.max(0, Math.min(10, Math.round(5 + (index % 7 >= 5 ? 0.5 : 0) + o.noise * rng.normal() + (condition === "a" ? o.effect : 0)))),
      adherence: index % 11 === 5 ? ("not_done" as const) : index % 9 === 8 ? null : ("done" as const),
    }),
  };
}

describe("Experiments: the readout of a finished trial", () => {
  let m: TimeMachine;
  let e: Experiment;
  let r: Readout;
  const labels: [string, string] = [walk.a, walk.b];

  async function finished(): Promise<void> {
    if (m) return void (await onScreen(m.core));
    m = mockWithMovableTrials();
    await onScreen(m.core);
    e = await liveThrough(m, lived({ seed: "walk-1", effect: 1.9, noise: 1.1, ago: 45, days: 42, carry: 0, exploratory: ["sleep.asleep", "hr.resting"] }));
    r = await m.core.experiments.readout({ id: e.id });
  }

  it("lives through six weeks: every past day shown, most marked, some ratings missing", async () => {
    await finished();
    expect(e.status).toBe("finished");
    // Asked again, the core gives the same reading of the same trial, so the screen can re-read it freely.
    expect(await m.core.experiments.readout({ id: e.id })).toEqual(r);
    expect(e.assignments).toHaveLength(42);
    expect(e.assignments.every((a) => a.shown)).toBe(true);
    expect(e.assignments.filter((a) => a.adherence === "not_done").length).toBeGreaterThan(0);
    expect(e.assignments.filter((a) => a.adherence === null).length).toBeGreaterThan(0);
    const rows = adherenceRows(e.adherence, labels);
    expect(rows.map((x) => x.assigned)).toEqual([21, 21]);
    for (const x of rows) expect(x.done + x.notDone + x.unknown).toBe(x.assigned);
    expect(rows[0]!.outcomeMissing + rows[1]!.outcomeMissing).toBe(e.assignments.filter((_, i) => i % 13 === 7).length);
    expect(progressWords(summaryOf(e), TODAY)).toBe(`Ended ${plain(spanWords(e.protocol.design.start, addDays(e.protocol.design.start, 41))).split(" – ")[1]}`);
  });

  it("reads better, and draws the estimate against the locked thresholds on one axis", async () => {
    await finished();
    expect(r.verdict).toBe("better");
    expect(r.interim).toBe(false);
    expect(verdictWords(r.verdict, labels, r.interim).headline).toBe("“10-minute walk after lunch” was better.");
    const axis = readoutAxis(r);
    const mark = intervalMark(r.primary, axis);
    const zones = zoneBands(axis, r.meaningfulDifference, r.better);
    expect(zones.map((z) => z.kind)).toEqual(["worse", "small", "better"]);
    // The whole interval lies in the stretch marked better, as the verdict says.
    expect(mark.from).toBeGreaterThanOrEqual(zones[2]!.from);
    expect(mark).toMatchObject({ openLow: false, openHigh: false });
    expect(mark.from).toBeLessThan(mark.at);
    expect(mark.at).toBeLessThan(mark.to);
    for (const v of [0, 1, -1, r.primary.low, r.primary.high]) expect(v > axis.min && v < axis.max, String(v)).toBe(true);
    const words = estimateWords(r.primary, r.outcome.unit);
    expect(words.difference).toBe(differenceText(r.primary.difference, "score"));
    expect(words.interval).toMatch(/^\+\d\.\d to \+\d\.\d points$/);
    expect(words.days).toBe(`${r.primary.n.a} with A, ${r.primary.n.b} with B`);
    // The core counts the calendar weeks that had both routines: a six-week trial that starts on a Friday touches seven.
    expect(words.blocks).toBe(`${r.primary.blocks} weeks`);
    expect(r.lines.join(" ")).toContain(`across ${r.primary.blocks} weeks with both`);
    expect(bootstrapWords(r.primary, "score")).toMatch(/^\+\d\.\d to \+\d\.\d points$/);
    // The numbers written beside the picture are the ones in the core's own sentence.
    expect(r.lines[0]).toContain(`the whole 95% interval, ${words.interval.replace(" points", "")},`);
    expect(r.lines[0]).toContain(`was ${words.difference.replace(/^\+| points$/g, "")} higher`);
  });

  it("plots every day by routine, and a day with no value keeps its place", async () => {
    await finished();
    const axis = valueAxis(r.observations, r.outcome.unit);
    expect(axis).toEqual({ min: 0, max: 10, ticks: [0, 2, 4, 6, 8, 10] });
    const dots = observationDots(r, labels, axis, TODAY);
    expect(dots).toHaveLength(42);
    expect(dots.map((d) => d.x)).toEqual(dots.map((_, i) => i / 41));
    const missing = dots.filter((d) => d.kind === "missing");
    expect(missing.map((d) => d.index)).toEqual([7, 20, 33]);
    expect(missing.every((d) => d.y === null && d.value === "No value")).toBe(true);
    expect(dots.filter((d) => d.kind === "to_come")).toEqual([]);
    for (const d of dots.filter((x) => x.y !== null)) {
      expect(d.y).toBeCloseTo(r.observations[d.index]!.value! / 10, 9);
      expect(d.kind).toBe("counted");
    }
    expect(dots.filter((d) => d.notDone).map((d) => d.index)).toEqual([5, 16, 27, 38]);
    expect(dots[5]!.words).toMatch(/^\w{3} \d+ \w{3}, [AB] · .+, \d+, counted, marked not done$/);
    expect(missing[0]!.words).toMatch(/no value recorded$/);
    const table = observationTable(dots, labels, r.outcome.label);
    expect(table.columns.map((c) => c.label)).toEqual(["Day", "Routine", "Focus (0–10)", "In the comparison", "Marked"]);
    expect(table.rows).toHaveLength(42);
    expect(table.rows[7]!.slice(2)).toEqual(["No value", "No value recorded", ""]);
    expect(table.rows[5]![4]).toBe("Not done");
  });

  it("gives the same estimate with 0, 1 and 2 days left out, and marks the rule that was locked", async () => {
    await finished();
    const rows = carryoverRows(r, e.protocol.design.carryoverDays);
    expect(rows.map((x) => [x.days, x.label, x.locked])).toEqual([
      [0, "No days left out", true],
      [1, "1 day left out", false],
      [2, "2 days left out", false],
    ]);
    expect(rows[0]!.estimate).toEqual(r.primary);
    expect(rows[0]!.difference).toBe(differenceText(r.primary.difference, "score"));
    for (const x of rows) {
      if (x.estimate) expect(x.counted).toBe(`${x.estimate.n.a} with A, ${x.estimate.n.b} with B`);
      else expect([x.difference, x.interval, x.counted]).toEqual(["Too few days", "", ""]);
    }
  });

  it("keeps exploratory outcomes apart, each in its own unit and on its own axis", async () => {
    await finished();
    const units = new Map((await m.core.query.dayColumns()).map((c) => [c.id, c]));
    const rows = exploratoryRows(r, units);
    expect(rows.map((x) => [x.column, x.label, x.unit])).toEqual([
      ["sleep.asleep", "Time asleep", "min"],
      ["hr.resting", "Resting heart rate", "count/min"],
    ]);
    expect(plain(rows[0]!.difference)).toMatch(/^([+−]\d+ (h|min)( \d+ min)?|0 min)$/);
    expect(plain(rows[1]!.difference)).toMatch(/^([+−][\d.]+ bpm|0 bpm)$/);
    for (const x of rows) {
      expect(x.axis!.ticks).toContain(0);
      expect(place(x.estimate!.difference, x.axis!)).toBeGreaterThan(0);
    }
    expect(r.lines.at(-1)).toBe("Exploratory outcomes (time asleep, resting heart rate) are reported separately and get no verdict.");
  });

  it("finds a record that was changed behind the core's back", async () => {
    await finished();
    expect(auditWords(await m.core.experiments.audit(e.id)).intact).toBe(true);
    const bytes = (await m.fs.readFile(`stores/experiments/${e.id}/audit.jsonl`))!;
    expect(await tamperWithRecord(m, e.id)).toBe(true);
    const broken = auditWords(await m.core.experiments.audit(e.id));
    expect(broken).toMatchObject({ intact: false, title: "The record was changed" });
    expect(broken.line).toMatch(/^The audit trail does not hold from record \d+ of 81: the protocol or a record was changed after it was written\.$/);
    await m.fs.writeFile(`stores/experiments/${e.id}/audit.jsonl`, bytes);
    expect((await m.core.experiments.audit(e.id)).intact).toBe(true);
  });
});

describe("Experiments: a readout while days remain", () => {
  it("is marked interim, and an interval the trial has not bounded runs off the axis as words", async () => {
    const m = mockWithMovableTrials();
    await onScreen(m.core);
    const e = await liveThrough(m, lived({ seed: "walk-6", effect: 1.5, noise: 1.2, ago: 6, days: 28, carry: 0 }));
    expect(e.status).toBe("running");
    expect(progressWords(summaryOf(e), TODAY)).toBe("Day 7 of 28");
    // Today is shown but still open: neither rated nor marked.
    expect(e.assignments[6]).toMatchObject({ date: TODAY, shown: true, adherence: null });
    const [t] = await m.core.experiments.today();
    expect(t).toMatchObject({ id: e.id, date: TODAY });
    const r = await m.core.experiments.readout({ id: e.id });
    expect(r.interim).toBe(true);
    expect(r.verdict).toBe("inconclusive");
    expect(r.primary.low).toBe(-Infinity);
    expect(r.primary.high).toBe(Infinity);
    expect(verdictWords(r.verdict, [walk.a, walk.b], r.interim).headline).toBe("It is too early to tell.");
    const words = estimateWords(r.primary, r.outcome.unit);
    expect(words.interval).toBe("not bounded in either direction");
    expect(bootstrapWords(r.primary, r.outcome.unit)).toBe("Not available with fewer than 2 weeks.");
    const axis = readoutAxis(r);
    expect(Number.isFinite(axis.min) && Number.isFinite(axis.max)).toBe(true);
    expect(intervalMark(r.primary, axis)).toMatchObject({ from: 0, to: 1, openLow: true, openHigh: true });
    const rows = carryoverRows(r, 0);
    expect(rows.map((x) => x.difference)).toEqual([words.difference, "Too few days", "Too few days"]);
    for (const text of [words.difference, words.interval, ...rows.map((x) => x.interval)]) expect(text).not.toMatch(/Infinity|∞|NaN/);
    // Days that have not come are on the plot as days to come, not as missing values.
    const dots = observationDots(r, [walk.a, walk.b], valueAxis(r.observations, "score"), TODAY);
    // Today has no value yet and is still open, so it counts with the days to come.
    expect(dots.filter((d) => d.kind === "to_come")).toHaveLength(22);
    expect(dots[6]!.words).toMatch(/today, no value yet$/);
    expect(dots[7]!.words).toMatch(/still to come$/);
    expect(dots.filter((d) => d.kind === "missing")).toEqual([]);
    expect(r.lines).toContain("The trial has 21 days to go, so this is an interim reading.");
  });
});

describe("Experiments: the original, the repeat and the two combined", () => {
  it("finds finished trials with the same outcome and draws them on one axis with the combined estimate", async () => {
    const m = mockWithMovableTrials();
    await onScreen(m.core);
    const original = await liveThrough(m, lived({ seed: "walk-1", effect: 1.9, noise: 1.1, ago: 120, days: 42, carry: 0 }));
    const repeat = await liveThrough(m, lived({ seed: "walk-8", effect: 1.4, noise: 1.3, ago: 60, days: 42, carry: 0 }));
    const still = await liveThrough(m, lived({ seed: "walk-9", effect: 1, noise: 1, ago: 3, days: 28, carry: 0 }));
    const sleep = await m.core.experiments.lock({ ...protocolOf({ ...walk, column: "sleep.asleep", difference: "30", start: TODAY }), seed: "other" });
    const all = [repeat, sleep, original, still];
    expect(repeatGroups(all)).toEqual([{ column: "log.focus", ids: [original.id, repeat.id] }]);
    expect(repeatsOf(repeat.id, all)).toEqual([original.id, repeat.id]);
    expect(repeatsOf(still.id, all)).toEqual([]);
    expect(repeatGroups([original, sleep])).toEqual([]);

    const rep = await m.core.experiments.replication({ ids: [repeat.id, original.id] });
    const rows = replicationRows(rep, "score");
    expect(rows.map((x) => [x.role, x.id, x.combined])).toEqual([
      ["Original", original.id, false],
      ["Repeat", repeat.id, false],
      ["Combined", null, true],
    ]);
    expect(rows[0]!.when).toBe(`From ${plain(spanWords(original.protocol.design.start, original.protocol.design.start)).split(" – ")[0]} 2026`);
    expect(rows[2]!.when).toBe("2 trials together");
    expect(rows[2]!.difference).toBe(differenceText(rep.combined.difference, "score"));
    expect(rows[2]!.interval).toBe(intervalText(rep.combined.low, rep.combined.high, "score"));
    // The heavier trial is drawn heavier; the heaviest is the measure.
    expect(Math.max(rows[0]!.heft, rows[1]!.heft)).toBe(1);
    expect(Math.min(rows[0]!.heft, rows[1]!.heft)).toBeGreaterThan(0);
    // The combined interval is narrower than either trial's, and the axis holds all three.
    const axis = replicationAxis(rep, 1);
    for (const x of rows) {
      const mark = intervalMark(x.estimate, axis);
      expect(mark.from).toBeGreaterThan(0);
      expect(mark.to).toBeLessThan(1);
    }
    expect(rep.combined.high - rep.combined.low).toBeLessThan(Math.min(...rep.trials.map((t) => t.high - t.low)));
    expect(rep.lines).toHaveLength(3);
    const readouts = [await m.core.experiments.readout({ id: original.id }), await m.core.experiments.readout({ id: repeat.id })];
    expect(sharedThreshold(readouts)).toEqual({ meaningful: 1, better: "higher" });
    expect(sharedThreshold([readouts[0]!, { ...readouts[1]!, meaningfulDifference: 2 }])).toBeNull();
    expect(sharedThreshold([])).toBeNull();
    expect(replicationRows({ ...rep, trials: [...rep.trials, { ...rep.trials[0]!, id: "exp-000000000003", start: "2027-01-04" }] }, "score").map((x) => x.role)).toEqual(["Original", "Repeat 1", "Repeat 2", "Combined"]);
  });
});
