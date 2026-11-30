/**
 * Golden tests on the "null" preset: the same world as "patterns" with every planted pattern
 * switched off, rendered at the same density (0.3). The engine must not find what is not there.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { CHANGE_FLOORS } from "@/engine/data";
import type { DayFrame } from "@/engine/frame";
import { runEngine } from "@/engine/run";
import { isoDate } from "@/util/tz";
import { presetFrame } from "./preset-frame";

let frame: DayFrame;
let from: string;

beforeAll(async () => {
  ({ frame } = await presetFrame("null", { density: 0.3 }));
  from = isoDate(frame.firstDay);
}, 120_000);

const PAIRS: [string, string][] = [
  ["daylight.min", "sleep.deep"],
  ["sleep.asleep", "log.fog"],
  ["steps", "hr.resting"],
  ["exercise.min", "hrv.night"],
  ["log.alcohol", "hrv.night"],
];

describe("golden: null preset", () => {
  it("no lag survives Benjamini–Hochberg", () => {
    for (const [x, y] of PAIRS) {
      const r = runEngine(frame, "lag_scan", { x, y, maxLag: 7, from });
      expect(r.result.best, `${x} → ${y}: ${r.summary}`).toBeNull();
      for (const l of r.result.lags) expect(l.q).toBeGreaterThanOrEqual(0.05);
    }
  });

  it("no meaningful change point in the main metrics", () => {
    for (const metric of ["hr.resting", "hr.walking", "sleep.asleep", "sleep.onset", "steps", "hrv.night", "resp.night"]) {
      const r = runEngine(frame, "changepoints", { metric, from });
      const meaningful = r.result.changepoints.filter((c) => c.probability >= 0.5 && Math.abs(c.delta) >= CHANGE_FLOORS[metric]);
      expect(meaningful, `${metric}: ${r.summary}`).toEqual([]);
    }
    const rhr = runEngine(frame, "changepoints", { metric: "hr.resting", from });
    expect(rhr.result.changepoints).toEqual([]);
  });

  it("robustness does not call a claim robust when nothing was planted", () => {
    for (const claim of ["alcohol_hrv", "short_sleep_fog"] as const) {
      const r = runEngine(frame, "robustness", { claim });
      expect(r.result.verdict, `${claim}: ${r.summary}`).not.toBe("robust");
      expect(r.result.agreeShare).toBeLessThan(0.5);
    }
  });

  it("matched_days finds no alcohol effect: the interval covers zero", () => {
    const r = runEngine(frame, "matched_days", { exposure: "alcohol", outcome: "hrv.night" });
    const e = r.result.effect;
    expect(e.low).toBeLessThan(0);
    expect(e.high).toBeGreaterThan(0);
    expect(Math.abs(e.estimate)).toBeLessThan(3);
  });

  it("within_between finds no reversal for steps and walking heart rate", () => {
    const r = runEngine(frame, "within_between", { x: "steps", y: "hr.walking", from });
    const { within, between } = r.result;
    const reversal = within.high < 0 && between.low > 0;
    expect(reversal, r.summary).toBe(false);
  });
});
