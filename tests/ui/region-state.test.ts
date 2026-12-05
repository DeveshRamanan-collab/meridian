import { describe, expect, it } from "vitest";
import type { DayColumnInfo, MetricInfo, MetricState } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { formatValue } from "@/ui/format";
import { catalogue } from "@/derive/catalog";
import { UNSUMMARISED_IN_LINE, bodyMeasures, changeWords, directionOf, hasSummary, matchesHint, metricsForHints, panelRows, readRegion, weekValueWords } from "@/app/views/body/region-state";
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

describe("what the Body lists, from the day table's columns and the recorded metrics", () => {
  const column = (id: string, more: Partial<DayColumnInfo> = {}): DayColumnInfo => ({ id, label: id, unit: "min", family: "sleep", maturity: "device_estimate", ...more });
  const metric = (id: string, more: Partial<MetricInfo> = {}): MetricInfo => ({ id, label: id, family: "sleep", kind: "interval", unit: "min", displayUnits: ["min"], maturity: "device_estimate", appleTypes: [], first: null, last: null, sources: [], coverage90: 0, resolutions: [], ...more }) as MetricInfo;
  // The shape of the real core's two lists: raw sleep is a recorded metric with no day column, and the sleep columns are worked out from it.
  const columns = [
    column("sleep.asleep", { label: "Time asleep" }),
    column("sleep.efficiency", { label: "Sleep efficiency", unit: "none", maturity: "calculated" }),
    column("hr", { family: "heart", unit: "count/min" }),
    column("hr.resting", { label: "Resting heart rate", family: "heart", unit: "count/min" }),
    column("hr.sleep", { family: "heart", unit: "count/min" }),
    column("hrv.night", { family: "heart", unit: "ms" }),
    column("hrv.night_count", { family: "heart", unit: "count" }),
    column("workout.count", { family: "workouts", unit: "count" }),
    column("log.fog", { family: "logs", unit: "score" }),
    column("cov.sleep", { unit: "none" }),
    column("cov.heart", { family: "heart", unit: "none" }),
    column("mix.watch_steps", { family: "activity", unit: "none" }),
  ];
  const metrics = [
    metric("sleep", { sources: ["watch", "sleep-app"], coverage90: 0.9 }),
    metric("hr", { family: "heart", sources: ["watch"], coverage90: 0.95 }),
    metric("hr.resting", { label: "Resting HR as recorded", family: "heart", sources: ["watch"], coverage90: 0.8 }),
    metric("hrv.sdnn", { family: "heart", sources: ["watch"], coverage90: 0.7 }),
  ];
  const measures = bodyMeasures(columns, metrics);
  const of = (id: string) => measures.find((m) => m.id === id);

  it("lists the columns the core works out, which the recorded metrics leave out", () => {
    expect(of("sleep.asleep")).toMatchObject({ label: "Time asleep", unit: "min", family: "sleep" });
    expect(of("sleep.efficiency")).toMatchObject({ unit: "none", maturity: "calculated" });
    expect(metricsForHints(measures.map((m) => m.id), regionById.head.metricHints)).toEqual(["sleep.asleep", "sleep.efficiency", "log.fog"]);
  });

  it("leaves out a recorded metric with no day column, so nothing asks the day table for it", () => {
    expect(of("sleep")).toBeUndefined();
    expect(measures.every((m) => columns.some((c) => c.id === m.id))).toBe(true);
  });

  it("leaves out the columns about the recording itself", () => {
    expect(measures.map((m) => m.id).filter((id) => id.startsWith("cov.") || id.startsWith("mix.") || id.endsWith("_count"))).toEqual([]);
    expect(of("workout.count")).toBeDefined();
  });

  it("takes who supplied a column from the metric of its name, or else the one it is worked out from", () => {
    expect(of("hr.resting")).toMatchObject({ label: "Resting heart rate", sources: ["watch"], coverage90: 0.8 });
    expect(of("sleep.asleep")).toMatchObject({ sources: ["watch", "sleep-app"], coverage90: 0.9 });
    expect(of("hr.sleep")).toMatchObject({ sources: ["watch"], coverage90: 0.95 });
    expect(of("hrv.night")).toMatchObject({ sources: ["watch"], coverage90: 0.7 });
  });

  it("knows which columns the Timeline can draw: the ones the core also lists as metrics", () => {
    expect(of("hr.resting")!.lane).toBe(true);
    expect(of("hr")!.lane).toBe(true);
    expect(of("sleep.asleep")!.lane).toBe(false);
    expect(of("workout.count")!.lane).toBe(false);
    // Once the core lists a column as a metric of its own, it is a lane.
    expect(bodyMeasures(columns, [...metrics, metric("sleep.asleep", { sources: ["watch"], coverage90: 0.9 })]).find((m) => m.id === "sleep.asleep")).toMatchObject({ lane: true, sources: ["watch"] });
  });

  it("claims no source where the core names none", () => {
    expect(of("workout.count")).toMatchObject({ sources: [] });
    expect(of("workout.count")!.coverage90).toBeUndefined();
    expect(of("log.fog")).toMatchObject({ sources: [] });
  });

  it("holds for the preview's lists too: every listed id is a day column", async () => {
    const core = createMockMeridian({ latencyMs: 0 });
    const [cols, mets] = await Promise.all([core.query.dayColumns(), core.query.metrics()]);
    const listed = bodyMeasures(cols, mets);
    expect(listed.map((m) => m.id)).toEqual(expect.arrayContaining(["sleep.asleep", "sleep.onset", "hr.resting", "hrv.night", "weight"]));
    expect(listed.map((m) => m.id)).not.toContain("sleep");
    const head = metricsForHints(listed.map((m) => m.id), regionById.head.metricHints);
    await expect(core.query.days({ from: "2026-11-01", to: "2026-11-07", columns: head })).resolves.toBeDefined();
  });
});

describe("the order of a panel's rows", () => {
  const states = (withSummary: string[], without: string[]) => new Map<string, MetricState>([...withSummary.map((m) => [m, state(m)] as const), ...without.map((m) => [m, none(m)] as const)]);

  it("puts the rows with a week summary first, in the core's order", () => {
    const rows = panelRows(["sleep.inbed", "sleep.asleep", "sleep.core", "sleep.onset"], states(["sleep.asleep", "sleep.onset"], ["sleep.inbed", "sleep.core"]));
    expect(rows).toEqual({ shown: ["sleep.asleep", "sleep.onset", "sleep.inbed", "sleep.core"], folded: [] });
  });

  it("folds the rows without a summary when there are many", () => {
    const without = ["hr", "hr.min", "hr.max", "hr.sleep"];
    expect(without.length).toBeGreaterThan(UNSUMMARISED_IN_LINE);
    const rows = panelRows(["hr", "hr.min", "hr.resting", "hr.max", "hr.sleep"], states(["hr.resting"], without));
    expect(rows).toEqual({ shown: ["hr.resting"], folded: without });
  });

  it("shows every row of a panel that has no summary at all", () => {
    const all = ["audio.env", "audio.event", "audio.reduction", "audio.headphone"];
    expect(panelRows(all, states([], all))).toEqual({ shown: all, folded: [] });
    expect(panelRows(all, new Map())).toEqual({ shown: all, folded: [] });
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

  it("writes a change to the decimals of the value beside it when it has no usual value to take", () => {
    // A weekly median of 76.5 bpm is written "77 bpm"; a change of 7.5 beside it is written whole, not as "−7.5 bpm".
    expect(weekValueWords(76.5, "count/min")).toBe(`77${NBSP}bpm`);
    expect(changeWords(-7.5, "count/min", { value: 76.5 })).toBe(`\u22128${NBSP}bpm`);
    expect(changeWords(2.5, "count/min", { value: 102 })).toBe(`+3${NBSP}bpm`);
    expect(changeWords(-2.4, "kcal", { value: 480 })).toBe(`\u22122${NBSP}kcal`);
    // One too small to show at that precision gets one decimal more, and no more than one.
    expect(changeWords(-0.4, "count/min", { value: 57 })).toBe(`\u22120.4${NBSP}bpm`);
    expect(changeWords(0.03, "count/min", { value: 57 })).toBeNull();
    // A small value that is not whole is written with a decimal, and so is its change.
    expect(weekValueWords(6.5, "score")).toBe("6.5");
    expect(changeWords(1.25, "score", { value: 6.5 })).toBe("+1.3");
    expect(changeWords(0.04, "score", { value: 6.5 })).toBe("+0.04");
    // Units with decimals of their own, durations and distances keep their rules.
    expect(changeWords(0.2, "kg", { value: 71.4 })).toBe(`+0.2${NBSP}kg`);
    expect(changeWords(-1.26, "%", { value: 96.1 })).toBe("\u22121.3%");
    expect(changeWords(38, "min", { value: 432 })).toBe(changeWords(38, "min"));
    expect(changeWords(350, "m", { value: 5230 })).toBe(changeWords(350, "m"));
  });

  it("writes the change as the written value minus the written usual, as the core does", () => {
    // 76.5 against a usual 84 is written "77 bpm" and "84 bpm": the change is the "−7" a reader gets from those two, not "−7.5" or "−8".
    expect(changeWords(-7.5, "count/min", { value: 76.5, baseline: 84 })).toBe(`\u22127${NBSP}bpm`);
    expect(changeWords(2.6, "count/min", { value: 61.4, baseline: 58.8 })).toBe(`+2${NBSP}bpm`);
    expect(changeWords(0.24, "%", { value: 96.14, baseline: 95.9 })).toBe("+0.2%");
    expect(changeWords(-0.26, "kg", { value: 71.44, baseline: 71.7 })).toBe(`\u22120.3${NBSP}kg`);
    expect(changeWords(37.6, "min", { value: 432, baseline: 394.4 })).toBe(changeWords(38, "min"));
    expect(changeWords(0.012, "none", { value: 0.919, baseline: 0.907 })).toBe("+1 point");
    expect(changeWords(0.44, "count/min", { value: 14.52, baseline: 14.08, family: "breathing" })).toBe(`+0.4${NBSP}breaths/min`);
    // A value below zero rounds away from zero, as it is written.
    expect(weekValueWords(-0.125, "degC")).toBe(`\u22120.13${NBSP}°C`);
    expect(changeWords(-0.5, "degC", { value: -0.125, baseline: 0.375 })).toBe(`\u22120.51${NBSP}°C`);
  });

  it("gives two numbers written alike a decimal more, never a whole step they do not show", () => {
    // 57.3 against a usual 56.7: both are written "57 bpm". The change is "+0.6 bpm", not the "+1 bpm" the unrounded change rounds to.
    expect(changeWords(0.6, "count/min", { value: 57.3, baseline: 56.7 })).toBe(`+0.6${NBSP}bpm`);
    expect(changeWords(0.04, "count/min", { value: 57.02, baseline: 56.98 })).toBeNull();
    expect(changeWords(0.004, "none", { value: 0.912, baseline: 0.908 })).toBeNull();
    expect(changeWords(0.04, "count/min", { value: 14.52, baseline: 14.48, family: "breathing" })).toBeNull();
    expect(changeWords(0.04, "%", { value: 96.14, baseline: 96.1 })).toBe("+0.04%");
  });

  it("keeps the core's own change where it was not counted as value minus usual", () => {
    // Sleep onset at 00:10 against a usual 23:50 is 20 minutes later, not 1,420 minutes earlier.
    expect(changeWords(20, "clock", { value: 10, baseline: 1430 })).toBe(changeWords(20, "clock"));
    expect(changeWords(20, "clock", { value: 1450, baseline: 1430 })).toBe(changeWords(20, "clock"));
  });

  it("gives a change one decimal more than its value has, and no more", () => {
    // Overnight HRV is written "49 ms": a change of three hundredths of a millisecond is about your normal, not "−0.03 ms".
    expect(changeWords(-0.03, "ms")).toBeNull();
    expect(changeWords(0.03, "count/min")).toBeNull();
    expect(changeWords(0.3, "count/min")).toBe(`+0.3${NBSP}bpm`);
    expect(changeWords(0.004, "kg")).toBeNull();
  });

  it("writes a share of a whole as a percentage and its change in points", () => {
    expect(weekValueWords(0.919, "none")).toBe("92%");
    expect(changeWords(0.012, "none", { value: 0.919 })).toBe("+1 point");
    expect(changeWords(-0.034, "none", { value: 0.9 })).toBe("\u22123 points");
    expect(changeWords(0.002, "none", { value: 0.9 })).toBeNull();
    // A plain number without a unit is left as a number.
    expect(weekValueWords(3.2, "none")).toBe(formatted(3.2, "none"));
  });

  it("writes a breathing rate with its decimal and its own unit, not as a pulse", () => {
    expect(weekValueWords(14.5, "count/min", "breathing")).toBe(`14.5${NBSP}breaths/min`);
    expect(weekValueWords(15, "count/min", "breathing")).toBe(`15.0${NBSP}breaths/min`);
    expect(changeWords(0.5, "count/min", { value: 14.5, family: "breathing" })).toBe(`+0.5${NBSP}breaths/min`);
    expect(changeWords(-0.02, "count/min", { value: 14.5, family: "breathing" })).toBeNull();
    expect(weekValueWords(56, "count/min", "heart")).toBe(formatted(56, "count/min"));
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
