/**
 * The forecast panel (PLAN.md 21.4 and 19.9) on hand-made history: a forecast with an 80%
 * interval only for outcomes whose model beat the weekday median by 10% in the backtest; for the
 * rest, what to log and for how long, or why the model did not earn a place; and no estimate for
 * a night outside your experience (F3 tests 1 and 5).
 */
import { describe, expect, it } from "vitest";
import { fitOutcome, FORECAST_BASELINE, planForecast } from "@/planner/forecast";
import { planHistory } from "@/planner/history";
import { weekdayOf } from "@/util/tz";
import { block, fixtureData, LAST_DAY, night, random, WEEK, ZONE, type FixtureNight } from "./fixture";

/**
 * 200 nights with lights-out anywhere from 22:00 to 00:30, so time in bed swings from night to
 * night. Time asleep is 90% of time in bed (give or take 5 minutes): the plan predicts it far
 * better than the weekday median can. Fog depends only on the weekday (6 on Mondays, else 2,
 * give or take 1): the weekday median is already as good as it gets. Energy was rated on the
 * last 8 days only.
 */
function history(o: { ratings?: boolean } = {}) {
  const r = random(11);
  const nights = new Map<number, FixtureNight>();
  for (let d = LAST_DAY - 199; d <= LAST_DAY; d++) {
    const bed = 22 * 60 + Math.round(r() * 150);
    const wake = 7 * 60 + Math.round(r() * 20 - 10);
    const outcomes: Record<string, number> = { "sleep.asleep": Math.round(0.9 * (wake + 1440 - bed) + r() * 10 - 5) };
    if (o.ratings !== false) {
      outcomes["log.fog"] = (weekdayOf(d) === 0 ? 6 : 2) + Math.floor(r() * 3) - 1;
      if (d > LAST_DAY - 8) outcomes["log.energy"] = 5;
    }
    nights.set(d, { bed, wake, outcomes });
  }
  return fixtureData(nights);
}

const usual = () => [0, 1, 2, 3, 4, 5, 6].map((i) => night(i, 24 * 60, 7 * 60));

describe("the forecast gate", () => {
  it("passes time asleep, which the planned time in bed predicts, and reports its backtest in your units", () => {
    const data = history();
    const m = fitOutcome(data, data.outcomes.find((o) => o.id === "sleep.asleep")!);
    expect(m.gate).toMatchObject({ passed: true, reason: "passed", testWeeks: 8 });
    expect(m.gate.testDays).toBe(56);
    expect(m.gate.skill!).toBeGreaterThan(0.5);
    expect(m.gate.mae!).toBeLessThan(6);
    expect(m.gate.coverage80!).toBeGreaterThan(0.6);
    expect(m.planSensitive).toBe(true);
  });

  it("fails fog, which only the weekday explains: the model does no better than the weekday median", () => {
    const data = history();
    const m = fitOutcome(data, data.outcomes.find((o) => o.id === "log.fog")!);
    expect(m.gate).toMatchObject({ passed: false, reason: "no_skill", testDays: 56 });
    expect(m.gate.skill!).toBeLessThan(0.1);
    expect(m.model).toBeNull();
  });
});

describe("the forecast panel", () => {
  it("gives each planned night an 80% interval for time asleep, and the plan it is compared with its own estimate", () => {
    const data = history();
    const base = usual();
    const plan = base.map((b, i) => (i >= 1 && i <= 4 ? night(i, 22 * 60 + 15, 7 * 60) : b));
    const q = { week: WEEK, blocks: plan, base, zone: ZONE };
    const f = planForecast(data, q, planHistory(data, q));
    expect(f).toMatchObject({ week: WEEK, level: 0.8, baselineModel: FORECAST_BASELINE });
    const asleep = f.outcomes.find((o) => o.outcome === "sleep.asleep")!;
    expect(asleep.gate.passed).toBe(true);
    expect(asleep.days).toHaveLength(7);
    for (const d of asleep.days) {
      expect(d.withheld).toBeNull();
      expect(d.low!).toBeLessThanOrEqual(d.estimate!);
      expect(d.estimate!).toBeLessThanOrEqual(d.high!);
    }
    // 8 h 45 min in bed against 7 h: about 90% of each
    for (const i of [1, 2, 3, 4]) {
      expect(Math.abs(asleep.days[i]!.estimate! - 0.9 * 525)).toBeLessThan(12);
      expect(Math.abs(asleep.days[i]!.baseEstimate! - 0.9 * 420)).toBeLessThan(12);
    }
    expect(asleep.days[0]!.baseEstimate).toBeNull(); // an unchanged night
    expect(asleep.text).toMatch(/^Time asleep: on the 4 changed nights, 7 h \d\d min on average against 6 h \d\d min for the plan it is compared with \(80% intervals on each night\)\. Over 56 test days the forecast was off by \d+ min on average, against \d+ min for your usual weekday value\.$/);

    const fog = f.outcomes.find((o) => o.outcome === "log.fog")!;
    expect(fog).toMatchObject({ days: [], whatToLog: null, planSensitive: null });
    expect(fog.text).toMatch(/^No forecast for afternoon fog: over 56 test days the forecast was off by [\d.]+ on average, against [\d.]+ for your usual weekday value, so it did not beat that simple baseline by the 10% a forecast must\.$/);

    const energy = f.outcomes.find((o) => o.outcome === "log.energy")!;
    expect(energy.gate).toMatchObject({ passed: false, reason: "not_enough_data" });
    expect(energy.whatToLog).toMatch(/^Rate energy in the app on at least 5 days a week for about \d+ weeks \(\d+ more recorded days\); the forecast is then tested again\.$/);
    expect(f.lines).toEqual(f.outcomes.map((o) => o.text));
  });

  it("gives no estimate for a night outside your experience, and says what to log for ratings never recorded", () => {
    const data = history({ ratings: false });
    const plan = usual().map((b) => (b.id === "n3" ? night(3, 18 * 60, 12 * 60) : b));
    const q = { week: WEEK, blocks: plan, base: usual(), zone: ZONE };
    const h = planHistory(data, q);
    expect(h.nights[3]!.outsideExperience).toBe(true);
    const f = planForecast(data, q, h);
    const asleep = f.outcomes.find((o) => o.outcome === "sleep.asleep")!;
    expect(asleep.days[3]).toEqual({ date: h.nights[3]!.date, estimate: null, low: null, high: null, baseEstimate: null, withheld: "outside your experience" });
    expect(asleep.days.filter((d) => d.estimate !== null)).toHaveLength(6);
    expect(asleep.text).toContain("No estimate for 1 night outside your experience.");
    expect(f.outcomes.filter((o) => o.gate.reason === "not_recorded").map((o) => [o.outcome, o.whatToLog])).toEqual([
      ["log.fog", "Rate afternoon fog in the app on at least 5 days a week for about 10 weeks; the forecast is then tested again."],
      ["log.energy", "Rate energy in the app on at least 5 days a week for about 10 weeks; the forecast is then tested again."],
    ]);
  });

  it("keeps a rating's interval on its 0 to 10 scale and leaves out nights with no sleep planned", () => {
    const r = random(5);
    const nights = new Map<number, FixtureNight>();
    for (let d = LAST_DAY - 199; d <= LAST_DAY; d++) {
      const bed = 22 * 60 + Math.round(r() * 180);
      // fog is high after short nights and close to the floor otherwise
      nights.set(d, { bed, wake: 7 * 60, outcomes: { "log.fog": bed > 24 * 60 + 30 ? 8 + Math.round(r() * 2) : Math.round(r()) } });
    }
    const data = fixtureData(nights);
    const plan = [night(0, 22 * 60, 7 * 60), night(1, 25 * 60, 7 * 60), block("w", "workout", 600, 660)];
    const q = { week: WEEK, blocks: plan, zone: ZONE };
    const fog = planForecast(data, q, planHistory(data, q)).outcomes.find((o) => o.outcome === "log.fog")!;
    expect(fog.gate.passed).toBe(true);
    expect(fog.days[0]!.estimate!).toBeLessThan(fog.days[1]!.estimate!);
    for (const d of fog.days.slice(0, 2)) {
      expect(d.low!).toBeGreaterThanOrEqual(0);
      expect(d.high!).toBeLessThanOrEqual(10);
    }
    expect(fog.days.slice(2).every((d) => d.withheld === "no sleep planned" && d.estimate === null)).toBe(true);
  });
});
