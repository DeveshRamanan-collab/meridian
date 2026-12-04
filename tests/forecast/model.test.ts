/**
 * The night forecast's pure model (PLAN.md 19.9, A20 and A57): the gate that decides whether a
 * forecast is shown, the weekly gates behind retirement, and the fan that stops at the first
 * horizon without skill. Series are made by hand with a seeded generator.
 */
import { describe, expect, it } from "vitest";
import type { RollingDay } from "@/engine/stats/rolling";
import { FAN_HORIZONS, FORECAST_OUTCOMES, forecastFan, gateAt, GATE_DAYS, HISTORY_WEEKS, outcomeForecast, weeklyGates } from "@/forecast/model";
import { parseIsoDate, weekdayOf } from "@/util/tz";
import { random } from "../planner/fixture";

const ASLEEP = FORECAST_OUTCOMES.find((o) => o.id === "sleep.asleep")!;
const ONSET = FORECAST_OUTCOMES.find((o) => o.id === "sleep.onset")!;
const END = parseIsoDate("2027-03-14");
const FIRST = END - 399;

/** A series held in an array from FIRST to END; NaN outside it. */
function series(f: (day: number) => number) {
  const v = new Map<number, number>();
  for (let d = FIRST; d <= END; d++) v.set(d, f(d));
  return (day: number) => v.get(day) ?? NaN;
}

/** Time asleep that drifts slowly (each night 90% of the last plus noise): yesterday says more than the same weekday a month ago. */
function drifting(seed = 3) {
  const r = random(seed);
  let x = 0;
  const v = new Map<number, number>();
  for (let d = FIRST; d <= END; d++) {
    x = 0.9 * x + (r() - 0.5) * 40;
    v.set(d, 420 + x);
  }
  return (day: number) => v.get(day) ?? NaN;
}

/** Onset set by the weekday (late on Fridays and Saturdays) give or take 4 minutes: the weekday median is already as good as it gets. */
function weekdayBound(seed = 5) {
  const r = random(seed);
  return series((d) => {
    const wd = weekdayOf(d);
    return 1380 + (wd === 5 || wd === 6 ? 90 : 0) + (r() - 0.5) * 8;
  });
}

/**
 * Hand-made rolling forecasts against a flat series of 100, week by week: in a "good" week the
 * model is exact and the weekday median 10 out; in a "bad" week the other way round. Week 1 is
 * the first of the 23 weeks the last 16 weekly gates read.
 */
function weeks(good: (week: number) => boolean) {
  const start = END - (HISTORY_WEEKS - 1) * 7 - GATE_DAYS + 1;
  const days: RollingDay[] = [];
  for (let d = start; d <= END; d++) {
    const w = Math.floor((d - start) / 7) + 1;
    const g = good(w);
    days.push({ day: d, model: g ? 100 : 110, base: g ? 110 : 100, low: 95, high: 105, actual: 100 });
  }
  return { days, s: (day: number) => (day <= END ? 100 : NaN) };
}

describe("the forecast gate", () => {
  it("shows a forecast that beats the weekday median by at least 10%, with its next night and range", () => {
    const s = drifting();
    const { forecast } = outcomeForecast(ASLEEP, { s, firstDay: FIRST, end: END });
    expect(forecast.status).toBe("shown");
    expect(forecast.gate).toMatchObject({ passed: true, reason: "passed", testDays: GATE_DAYS, recentDays: 28 });
    expect(forecast.gate.skill!).toBeGreaterThanOrEqual(0.1);
    expect(forecast.gate.mae!).toBeLessThan(forecast.gate.baselineMae!);
    const next = forecast.next!;
    expect(next.date).toBe("2027-03-15");
    expect(next.horizonDays).toBe(1);
    expect(next.low!).toBeLessThan(next.estimate!);
    expect(next.high!).toBeGreaterThan(next.estimate!);
    expect(next.text).toMatch(/^Time asleep, the night to Mon 15 Mar: about .+, 80% range .+ to .+ \(the weekday median is .+\)\.$/);
    expect(forecast.text).toContain("it beats it by");
    expect(forecast.history).toHaveLength(HISTORY_WEEKS);
    expect(forecast.history.at(-1)!.through).toBe("2027-03-14");
    expect(forecast.retired).toBeNull();
    // the advertised 80% ranges held on roughly 80% of the held-out days
    expect(forecast.gate.coverage!).toBeGreaterThan(0.6);
    expect(forecast.gate.coverage!).toBeLessThan(0.95);
  });

  it("hides a forecast that does not beat the weekday median, gives no estimate and says why", () => {
    const { forecast } = outcomeForecast(ONSET, { s: weekdayBound(), firstDay: FIRST, end: END });
    expect(forecast.status).toBe("hidden");
    expect(forecast.gate.reason).toBe("no_skill");
    expect(forecast.gate.skill!).toBeLessThan(0.1);
    expect(forecast.next).toMatchObject({ estimate: null, low: null, high: null });
    expect(forecast.next!.baseline).toBeGreaterThan(1300);
    expect(forecast.next!.text).toMatch(/^Sleep onset, the night to Mon 15 Mar: no forecast; the weekday median is /);
    expect(forecast.text).toMatch(/^Sleep onset: no forecast\. Over 56 held-out days the next-night forecast was off by .+ on average, against .+ for the weekday median: it did not beat it by the 10% a forecast needs\.$/);
  });

  it("needs 20 held-out days with a forecast and a recorded value", () => {
    const s = drifting();
    const short = (day: number) => (day > END - 45 ? s(day) : NaN);
    const { forecast } = outcomeForecast(ASLEEP, { s: short, firstDay: END - 44, end: END });
    expect(forecast.status).toBe("hidden");
    expect(forecast.gate.reason).toBe("too_few_days");
    expect(forecast.gate.testDays).toBeLessThan(20);
    expect(forecast.text).toContain("the check needs 20");
  });

  it("needs the outcome recorded on at least 10 of the last 28 days", () => {
    const s = drifting();
    const thin = (day: number) => (day > END - 28 && day % 4 !== 0 ? NaN : s(day));
    const { forecast } = outcomeForecast(ASLEEP, { s: thin, firstDay: FIRST, end: END });
    expect(forecast.gate.reason).toBe("thin_recent");
    expect(forecast.gate.recentDays).toBeLessThan(10);
    expect(forecast.status).toBe("hidden");
    expect(forecast.gate.text).toBe(`Recorded on only ${forecast.gate.recentDays} of the last 28 days; a forecast needs at least 10.`);
  });

  it("scores only the 8 weeks to the day it reads, never a day after", () => {
    const { days, s } = weeks(() => true);
    const g = gateAt(days, s, END - 7, { id: "sleep.asleep", unit: "min", h: 1 });
    expect(g.testDays).toBe(GATE_DAYS);
    const late = gateAt(days, (d) => (d > END - 7 ? 0 : s(d)), END - 7, { id: "sleep.asleep", unit: "min", h: 1 });
    expect(late).toEqual(g);
  });
});

describe("retirement", () => {
  it("retires a forecast that passed and then failed four weekly gates running", () => {
    // good for 8 weeks, then bad: the 8-week gate first fails with 4 bad weeks in it
    const { days, s } = weeks((w) => w <= 8);
    const { history, retired } = weeklyGates(days, s, END, ASLEEP);
    expect(history).toHaveLength(HISTORY_WEEKS);
    expect(history.map((w) => w.passed)).toEqual([true, true, true, true, ...Array(12).fill(false)]);
    expect(retired).not.toBeNull();
    // the fourth failing week
    expect(retired!.since).toBe(history[7]!.day);
    expect(retired!.passesNeeded).toBe(4);
  });

  it("brings it back only after four passing weeks in a row", () => {
    const { days, s } = weeks((w) => w <= 8 || w >= 15);
    const { history, retired } = weeklyGates(days, s, END, ASLEEP);
    const passed = history.map((w) => w.passed);
    expect(passed).toEqual([true, true, true, true, false, false, false, false, false, false, false, true, true, true, true, true]);
    expect(retired).toBeNull();
    // three passing weeks are not enough
    const three = weeklyGates(days, s, END - 14, ASLEEP);
    expect(three.retired).toMatchObject({ passesNeeded: 1 });
  });

  it("never retires a forecast that never passed: it stays hidden", () => {
    const { days, s } = weeks(() => false);
    expect(weeklyGates(days, s, END, ASLEEP).retired).toBeNull();
  });

  it("does not count the weeks before the data could be tested as failures", () => {
    const { days, s } = weeks(() => true);
    const late = days.filter((x) => x.day > END - 70);
    const { history, retired } = weeklyGates(late, s, END, ASLEEP);
    expect(history.length).toBeLessThan(HISTORY_WEEKS);
    expect(history.every((w) => w.testDays > 0)).toBe(true);
    expect(retired).toBeNull();
  });

  it("says a retired forecast is retired and how it returns, and draws no fan", () => {
    // drifting for most of the year, then the weekday decides everything for the last 14 weeks
    const drift = drifting(9);
    const wd = weekdayBound(4);
    const switchDay = END - 14 * 7;
    const s = (day: number) => (day > switchDay ? wd(day) - 1380 + 420 : drift(day));
    const input = { s, firstDay: FIRST, end: END };
    const run = outcomeForecast(ASLEEP, input);
    expect(run.forecast.status).toBe("retired");
    expect(run.forecast.retired).not.toBeNull();
    expect(run.forecast.next!.estimate).toBeNull();
    expect(run.forecast.text).toMatch(/^Time asleep: the forecast was retired on \w{3} \d+ \w+, after four weeks running in which it did not beat the weekday median by 10%\. It returns after /);
    const fan = forecastFan(ASLEEP, input, run);
    expect(fan.status).toBe("retired");
    expect(fan.reachDays).toBeNull();
    expect(fan.horizons.every((p) => p.estimate === null)).toBe(true);
    expect(fan.text).toBe("No fan: the time asleep forecast is retired.");
  });
});

describe("the uncertainty fan", () => {
  it("reaches as far as the forecast keeps its skill and stops at the first horizon without it", () => {
    const s = drifting();
    const input = { s, firstDay: FIRST, end: END };
    const run = outcomeForecast(ASLEEP, input);
    const fan = forecastFan(ASLEEP, input, run);
    expect(fan.horizons.map((p) => p.horizonDays)).toEqual([...FAN_HORIZONS]);
    expect(fan.horizons.map((p) => p.date)).toEqual(["2027-03-15", "2027-03-21", "2027-03-28", "2027-04-11"]);
    // the next night is the forecast's own
    expect(fan.horizons[0]).toMatchObject({ estimate: run.forecast.next!.estimate, low: run.forecast.next!.low, gate: run.forecast.gate });
    const cut = fan.horizons.findIndex((p) => !p.gate.passed);
    expect(cut).toBeGreaterThan(0);
    for (const [i, p] of fan.horizons.entries()) expect(p.estimate === null).toBe(i >= cut);
    expect(fan.reachDays).toBe(FAN_HORIZONS[cut - 1]);
    expect(fan.text).toMatch(/^The time asleep forecast keeps its skill to .+; at .+ it no longer beats the weekday median by 10%, so the fan stops\.$/);
    // ranges widen with the horizon
    const shown = fan.horizons.filter((p) => p.estimate !== null);
    for (let i = 1; i < shown.length; i++) expect(shown[i]!.high! - shown[i]!.low!).toBeGreaterThanOrEqual(shown[i - 1]!.high! - shown[i - 1]!.low!);
  });

  it("draws nothing while the next-night forecast is hidden", () => {
    const input = { s: weekdayBound(), firstDay: FIRST, end: END };
    const fan = forecastFan(ONSET, input, outcomeForecast(ONSET, input));
    expect(fan.status).toBe("hidden");
    expect(fan.reachDays).toBeNull();
    expect(fan.horizons.every((p) => p.estimate === null && Number.isFinite(p.baseline))).toBe(true);
    expect(fan.text).toBe("No fan: the sleep onset forecast does not beat the weekday median by 10% even for the next night.");
  });
});
