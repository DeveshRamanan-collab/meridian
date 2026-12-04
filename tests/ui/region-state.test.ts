import { describe, expect, it } from "vitest";
import type { MetricState } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { formatValue } from "@/ui/format";
import { catalogue } from "@/derive/catalog";
import { changeWords, directionOf, hasSummary, matchesHint, metricsForHints, readRegion, weekValueWords } from "@/app/views/body/region-state";
import { regionById, regions, wholeBody } from "@/ui/atlas/regions";

const state = (metric: string, more: Partial<MetricState> = {}): MetricState => ({
  metric,
  week: "2026-W48",
  value: 56,
  baseline: 58,
  deviation: -2,
  z: -1.5,
  coverage: 0.94,
  label: "Resting heart rate 56 bpm, 2 bpm below your normal",
  factId: `f:${metric}.week.median:2026-W48`,
  ...more,
});

const NBSP = "\u00a0";
const formatted = (v: number, unit: Parameters<typeof formatValue>[1]) => formatValue(v, unit);

const none = (metric: string): MetricState => ({ metric, week: "2026-W48", value: null, baseline: null, deviation: null, z: null, coverage: 0, label: "not enough data this week", factId: null });

describe("matching metrics to a region's hints", () => {
  it("covers a metric and its parts, not a longer name that starts the same way", () => {
    expect(matchesHint("hr.resting", "hr")).toBe(true);
    expect(matchesHint("hr", "hr")).toBe(true);
    expect(matchesHint("hrv.sdnn", "hr")).toBe(false);
    expect(metricsForHints(["hr.resting", "hrv.sdnn", "steps", "sleep.onset"], ["hr", "hrv"])).toEqual(["hr.resting", "hrv.sdnn"]);
  });
});

describe("the regions against the core's own metric ids (PLAN.md 10.3)", () => {
  const ids = [...catalogue().map((m) => m.id as string), "sleep.asleep", "sleep.onset", "log.energy", "log.fog", "log.focus", "log.mood"];
  const of = (region: keyof typeof regionById) => metricsForHints(ids, regionById[region].metricHints);

  it("a hint with a leading = covers that metric alone", () => {
    expect(matchesHint("water", "=water")).toBe(true);
    expect(matchesHint("water.temp", "=water")).toBe(false);
    expect(matchesHint("water.temp", "water")).toBe(true);
  });

  it("the head has sleep, mindfulness and your own ratings, and not the energy you burned", () => {
    expect(of("head")).toEqual(expect.arrayContaining(["sleep", "sleep.asleep", "mindful.min", "log.energy", "log.fog", "log.focus"]));
    expect(of("head").filter((id) => id.startsWith("energy."))).toEqual([]);
    expect(of("head")).not.toContain("log.mood");
  });

  it("the heart has VO2 max and blood pressure", () => {
    expect(of("heart")).toEqual(expect.arrayContaining(["hr.resting", "hrv.sdnn", "vo2max", "bp.systolic", "afib.burden"]));
  });

  it("the abdomen has what was eaten and drunk, and not the temperature of the water swum in", () => {
    expect(of("abdomen")).toEqual(expect.arrayContaining(["water", "glucose", "energy.dietary", "caffeine", "alcohol"]));
    expect(of("abdomen")).not.toContain("water.temp");
  });

  it("the legs have stairs and flights, and the hips have steadiness", () => {
    expect(of("leftThigh")).toEqual(expect.arrayContaining(["steps", "walk.speed", "run.power", "stair.up", "stair.down", "flights"]));
    expect(of("leftHip")).toEqual(expect.arrayContaining(["walk.asymmetry", "walk.double_support", "walk.steadiness"]));
  });

  it("the whole body has weight, body composition and body temperature, and no region repeats them", () => {
    const whole = metricsForHints(ids, wholeBody.metricHints);
    expect(whole).toEqual(expect.arrayContaining(["weight", "bodyfat", "lean", "bmi", "temp.body"]));
    expect(whole).not.toContain("temp.wrist");
    for (const r of regions) expect(metricsForHints(whole, r.metricHints), r.id).toEqual([]);
  });
});

describe("a metric's value and change in its row", () => {
  it("keeps one decimal of a percentage, as the core's words do", () => {
    expect(weekValueWords(96.14, "%")).toBe("96.1%");
    expect(weekValueWords(18, "%")).toBe("18.0%");
    expect(weekValueWords(56, "count/min")).toBe(formatted(56, "count/min"));
  });

  it("gives a small change the decimals it needs, so no arrow sits beside a zero", () => {
    expect(changeWords(0.2, "%")).toBe("+0.2%");
    expect(changeWords(0.04, "%")).toBe("+0.04%");
    expect(changeWords(-1.26, "%")).toBe("\u22121.3%");
    expect(changeWords(0.04, "kg")).toBe(`+0.04${NBSP}kg`);
    expect(changeWords(0.2, "kg")).toBe(`+0.2${NBSP}kg`);
    expect(changeWords(-0.4, "ms")).toBe(`\u22120.4${NBSP}ms`);
    expect(changeWords(12, "ms")).toBe(`+12${NBSP}ms`);
  });

  it("says nothing when the change rounds to nothing however it is written", () => {
    expect(changeWords(0.001, "%")).toBeNull();
    expect(changeWords(0.2, "min")).toBeNull();
    expect(changeWords(38, "min")).not.toBeNull();
  });
});

describe("a metric's state for the week", () => {
  it("has a summary only when the week has a value", () => {
    expect(hasSummary(state("hr.resting"))).toBe(true);
    expect(hasSummary(none("hrv.sdnn"))).toBe(false);
    expect(hasSummary(undefined)).toBe(false);
  });

  it("points the arrow the way the week sits from normal", () => {
    expect(directionOf(state("hr.resting"))).toBe("down");
    expect(directionOf(state("steps", { deviation: 420 }))).toBe("up");
    expect(directionOf(state("steps", { deviation: 0 }))).toBe("flat");
    expect(directionOf(none("steps"))).toBeUndefined();
  });
});

describe("what a region shows", () => {
  const states = new Map<string, MetricState>([
    ["hr.resting", state("hr.resting")],
    ["hrv.sdnn", state("hrv.sdnn", { z: 2.4, deviation: 9, coverage: 0.8, verdict: "better", label: "Heart rate variability 51 ms, 9 ms above your normal" })],
    ["resp", none("resp")],
  ]);
  const coverage90 = (m: string) => (m === "resp" ? 0.6 : m === "spo2" ? 0.2 : undefined);

  it("is not measured when no metric maps to it", () => {
    expect(readRegion([], states, coverage90)).toEqual({ deviation: null, coverage: 0 });
  });

  it("takes the metric furthest from normal, with the core's words and verdict", () => {
    const r = readRegion(["hr.resting", "hrv.sdnn"], states, coverage90);
    expect(r.key).toBe("hrv.sdnn");
    expect(r.deviation).toBeCloseTo(0.8);
    expect(r.coverage).toBe(0.8);
    expect(r.verdict).toBe("better");
    expect(r.label).toBe("Heart rate variability 51 ms, 9 ms above your normal");
  });

  it("gives no verdict when the core gives none", () => {
    expect(readRegion(["hr.resting"], states, coverage90).verdict).toBeUndefined();
  });

  it("clamps the colour scale at full strength", () => {
    const far = new Map([["steps", state("steps", { z: -7 })]]);
    expect(readRegion(["steps"], far, coverage90).deviation).toBe(-1);
  });

  it("reads as measured with no summary when the week has no value, using long-run coverage", () => {
    expect(readRegion(["resp", "spo2"], states, coverage90)).toEqual({ deviation: 0, coverage: 0.6, label: "measured, no summary for this week" });
  });
});

describe("on the mock core", () => {
  it("answers one state per metric asked, in order, and a region reads from them", async () => {
    const core = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    const week = (await core.briefing.weeks()).reduce((a, b) => (b > a ? b : a));
    const asked = ["hr.resting", "sleep.onset", "steps"];
    const got = await core.evidence.metricStates({ week, metrics: asked });
    expect(got.map((s) => s.metric)).toEqual(asked);
    const r = readRegion(asked, new Map(got.map((s) => [s.metric, s])), () => undefined);
    expect(r.key).toBeDefined();
    expect(Math.abs(r.deviation!)).toBeLessThanOrEqual(1);
    expect(r.label).toBe(got.find((s) => s.metric === r.key)!.label);
  });
});
