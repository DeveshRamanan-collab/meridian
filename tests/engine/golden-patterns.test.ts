/**
 * Golden tests on the "patterns" preset: the engine must find what the generator planted.
 * The world is rendered at density 0.3 (see preset-frame.ts and NOTES.md N7); the planted
 * values are read from the preset itself, not repeated here.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { runEngine } from "@/engine/run";
import type { DayFrame } from "@/engine/frame";
import type { ChangepointsResultWithIntervals } from "@/engine/methods/changepoints";
import { CHANGE_FLOORS } from "@/engine/data";
import { isoDate, parseIsoDate } from "@/util/tz";
import { preset } from "../../tools/generate/index";
import { presetFrame } from "./preset-frame";

const planted = preset("patterns", 1).options.patterns!;
const start = parseIsoDate(preset("patterns", 1).options.startDate!);

let frame: DayFrame;
let from: string;

beforeAll(async () => {
  ({ frame } = await presetFrame("patterns", { density: 0.3 }));
  from = isoDate(frame.firstDay);
}, 120_000);

describe("golden: patterns preset", () => {
  it("changepoints finds the resting heart rate step, with the true date inside its interval", () => {
    const change = planted.rhrChange!;
    const trueDate = isoDate(start + change.day);
    const r = runEngine(frame, "changepoints", { metric: "hr.resting", from });
    const res = r.result as ChangepointsResultWithIntervals;
    expect(res.changepoints.length).toBeGreaterThanOrEqual(1);
    const near = res.changepoints.filter((c) => Math.abs(parseIsoDate(c.date) - parseIsoDate(trueDate)) <= 14);
    expect(near.length, JSON.stringify(res.changepoints)).toBe(1);
    const c = near[0];
    expect(c.probability).toBeGreaterThanOrEqual(0.9);
    expect(c.interval.from <= trueDate && trueDate <= c.interval.to, `${trueDate} in ${JSON.stringify(c.interval)}`).toBe(true);
    expect(Math.abs(c.delta - change.delta)).toBeLessThanOrEqual(1.5);
    // nothing else of meaningful size
    for (const o of res.changepoints) if (o !== c) expect(Math.abs(o.delta)).toBeLessThan(CHANGE_FLOORS["hr.resting"]);
    expect(r.summary).toMatch(/resting heart rate/i);
  });

  it("matched_days recovers the sign and rough size of the alcohol effect on night HRV", () => {
    const effect = planted.alcoholHrv!.effect;
    const r = runEngine(frame, "matched_days", { exposure: "alcohol", outcome: "hrv.night" });
    const e = r.result.effect;
    expect(r.result.pairs.length).toBeGreaterThanOrEqual(20);
    expect(e.high).toBeLessThan(0);
    expect(e.estimate).toBeGreaterThan(effect * 1.6);
    expect(e.estimate).toBeLessThan(effect * 0.4);
    expect(e.low).toBeLessThan(e.estimate);
    expect(r.result.maturity).toBe("association");
  });

  it("robustness calls the alcohol and short-sleep claims robust", () => {
    for (const claim of ["alcohol_hrv", "short_sleep_fog"] as const) {
      const r = runEngine(frame, "robustness", { claim });
      expect(r.result.verdict, `${claim}: ${r.summary}`).toBe("robust");
      expect(r.result.agreeShare).toBeGreaterThanOrEqual(0.8);
    }
  });

  it("lag_scan from daylight to deep sleep picks lag 2", () => {
    const r = runEngine(frame, "lag_scan", { x: "daylight.min", y: "sleep.deep", maxLag: 7 });
    expect(r.result.best, r.summary).not.toBeNull();
    expect(r.result.best!.lag).toBe(2);
    expect(r.result.best!.rho).toBeGreaterThan(0.2);
    expect(r.result.best!.q).toBeLessThan(0.05);
    expect(r.result.lags.map((l) => l.lag)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it("within_between shows the reversal for steps and walking heart rate", () => {
    const r = runEngine(frame, "within_between", { x: "steps", y: "hr.walking", from });
    const { within, between } = r.result;
    expect(within.estimate).toBeLessThan(0);
    expect(within.high).toBeLessThan(0);
    expect(between.estimate).toBeGreaterThan(0);
    expect(between.low).toBeGreaterThan(0);
    // planted within slope is −3 bpm per 1000 steps
    expect(within.estimate * 1000).toBeGreaterThan(planted.reversal!.withinSlope * 2);
    expect(within.estimate * 1000).toBeLessThan(planted.reversal!.withinSlope / 3);
    expect(r.summary).toMatch(/revers|opposite/i);
  });

  it("baseline gives a sane resting heart rate normal", () => {
    const r = runEngine(frame, "baseline", { metric: "hr.resting" });
    const b = r.result;
    expect(b.days).toBeGreaterThanOrEqual(50);
    expect(b.median).toBeGreaterThan(45);
    expect(b.median).toBeLessThan(75);
    expect(b.spread).toBeGreaterThan(0);
    expect(b.spread).toBeLessThan(6);
    expect(b.low).toBeCloseTo(b.median - b.spread, 6);
    expect(b.threshold).toBeGreaterThanOrEqual(CHANGE_FLOORS["hr.resting"]);
  });

  it("trend over the whole record shows resting heart rate rising (the planted step)", () => {
    const r = runEngine(frame, "trend", { metric: "hr.resting", from });
    const t = r.result.slopePerWeek;
    expect(t.estimate).toBeGreaterThan(0);
    expect(t.estimate).toBeLessThan(0.5);
    expect(t.low).toBeLessThanOrEqual(t.estimate);
    expect(t.high).toBeGreaterThanOrEqual(t.estimate);
    expect(r.result.mannKendall.p).toBeLessThan(0.05);
  });
});
