import { describe, expect, it } from "vitest";
import type { Fact } from "@/contracts";
import { matchesHint, metricsForHints, readRegion, stateSentence, statesFromFacts } from "@/app/views/body/region-state";

const fact = (id: string, metric: string | undefined, more: Partial<Fact> = {}): Fact => ({
  id,
  label: "Resting heart rate",
  value: "56 bpm",
  raw: 56,
  unit: "count/min",
  kind: "device_estimate",
  n: { days: 7, of: 7 },
  coverage: 0.94,
  sources: [],
  exclusions: [],
  snapshot: "s_test",
  versions: { importer: "t", derive: "t" },
  receipt: "r:" + id.slice(2),
  scope: { week: "2026-W48" },
  metric,
  ...more,
});

describe("matching metrics to a region's hints", () => {
  it("covers a metric and its parts, not a longer name that starts the same way", () => {
    expect(matchesHint("hr.resting", "hr")).toBe(true);
    expect(matchesHint("hr", "hr")).toBe(true);
    expect(matchesHint("hrv.sdnn", "hr")).toBe(false);
    expect(metricsForHints(["hr.resting", "hrv.sdnn", "steps", "sleep.onset"], ["hr", "hrv"])).toEqual(["hr.resting", "hrv.sdnn"]);
  });
});

describe("a metric's state for the week, read off its facts", () => {
  it("takes only facts about this week's value of a metric", () => {
    const states = statesFromFacts(
      [
        fact("f:a", "hr.resting", { comparison: { baseline: "58 bpm", baselineRaw: 58, window: "previous 28 days", rule: "mean", delta: "2 bpm lower", z: -1.4 }, direction: "down" }),
        fact("f:b", "hr.resting", { scope: { week: "2026-W47" } }),
        fact("f:c", "sleep.onset", { kind: "association" }),
        fact("f:d", undefined),
      ],
      "2026-W48",
    );
    expect([...states.keys()]).toEqual(["hr.resting"]);
    expect(states.get("hr.resting")).toMatchObject({ value: "56 bpm", delta: "2 bpm lower", standardised: -1.4, coverage: 0.94, factId: "f:a", direction: "down" });
  });

  it("prefers the fact that carries a standardised comparison", () => {
    const states = statesFromFacts([fact("f:plain", "steps"), fact("f:z", "steps", { comparison: { baseline: "9,310", baselineRaw: 9310, window: "w", rule: "r", z: 0.2 } })], "2026-W48");
    expect(states.get("steps")!.factId).toBe("f:z");
  });

  it("words the state as the hover label", () => {
    const [s] = [...statesFromFacts([fact("f:a", "hr.resting", { comparison: { baseline: "58 bpm", baselineRaw: 58, window: "w", rule: "r", delta: "2 bpm lower", z: -1.4 } })], "2026-W48").values()];
    expect(stateSentence(s!)).toBe("resting heart rate 56 bpm, 2 bpm lower than usual");
  });
});

describe("what a region shows", () => {
  const states = statesFromFacts(
    [
      fact("f:hr", "hr.resting", { comparison: { baseline: "58 bpm", baselineRaw: 58, window: "w", rule: "r", delta: "2 bpm lower", z: -1.5 } }),
      fact("f:hrv", "hrv.sdnn", { label: "Heart rate variability", value: "47 ms", coverage: null, comparison: { baseline: "46 ms", baselineRaw: 46, window: "w", rule: "r", z: 0.3 } }),
      fact("f:big", "vo2", { comparison: { baseline: "b", baselineRaw: 1, window: "w", rule: "r", z: 9 } }),
    ],
    "2026-W48",
  );
  const cov = (m: string) => (m === "hrv.sdnn" ? 0.8 : undefined);

  it("is coloured by the metric furthest from usual, on a scale where three standard deviations is full strength", () => {
    const r = readRegion(["hr.resting", "hrv.sdnn"], states, cov);
    expect(r.key).toBe("hr.resting");
    expect(r.deviation).toBeCloseTo(-0.5);
    expect(r.coverage).toBe(0.94);
    expect(r.label).toBe("resting heart rate 56 bpm, 2 bpm lower than usual");
    expect(r.verdict).toBeUndefined();
    expect(readRegion(["vo2"], states, cov).deviation).toBe(1);
  });

  it("falls back to the metric's ninety-day coverage when the fact has none", () => {
    expect(readRegion(["hrv.sdnn"], states, cov).coverage).toBe(0.8);
  });

  it("reads as measured without a summary when its metrics have no fact this week", () => {
    expect(readRegion(["resp.rate"], states, () => 0.9)).toEqual({ deviation: 0, coverage: 0.9, label: "measured, no summary for this week" });
  });

  it("reads as not measured when it has no metrics", () => {
    expect(readRegion([], states, cov)).toEqual({ deviation: null, coverage: 0 });
  });
});
