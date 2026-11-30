import { describe, expect, it } from "vitest";
import type { MetricState } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { directionOf, hasSummary, matchesHint, metricsForHints, readRegion } from "@/app/views/body/region-state";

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

const none = (metric: string): MetricState => ({ metric, week: "2026-W48", value: null, baseline: null, deviation: null, z: null, coverage: 0, label: "not enough data this week", factId: null });

describe("matching metrics to a region's hints", () => {
  it("covers a metric and its parts, not a longer name that starts the same way", () => {
    expect(matchesHint("hr.resting", "hr")).toBe(true);
    expect(matchesHint("hr", "hr")).toBe(true);
    expect(matchesHint("hrv.sdnn", "hr")).toBe(false);
    expect(metricsForHints(["hr.resting", "hrv.sdnn", "steps", "sleep.onset"], ["hr", "hrv"])).toEqual(["hr.resting", "hrv.sdnn"]);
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
