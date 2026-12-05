import { describe, expect, it } from "vitest";
import type { MetricInfo, SourceInfo } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { EVIDENCE_TABS, busiest, byPriority, cellAt, coverageFrom, daySpanWords, daysOf, groupByFamily, hasDatedRecords, isEvidenceTab, matchMetric, nameParts, ordinal, overlapping, promote, recordedMetrics, sampleCountWords, shade, snapshotWords, tabFromHash, totalsCountSamples, viewable } from "@/app/views/evidence/evidence-rules";

const metric = (over: Partial<MetricInfo>): MetricInfo => ({ id: "hr", label: "Heart rate", family: "heart", kind: "discrete", unit: "count/min", displayUnits: ["bpm"], maturity: "recorded_event", appleTypes: ["HKQuantityTypeIdentifierHeartRate"], first: 0, last: 1, sources: ["a"], coverage90: 1, resolutions: [60], ...over });
const source = (id: string, priority: number, label = id): SourceInfo => ({ id, label, category: "other", name: label, priority, first: 0, last: 1, recordCount: 1 });

describe("Evidence: sections and the address", () => {
  it("has seven sections and reads the open one from the address", () => {
    expect(EVIDENCE_TABS.map((t) => t.id)).toEqual(["inventory", "coverage", "sources", "duplicates", "snapshots", "imports", "claude"]);
    expect(tabFromHash("#evidence/coverage")).toBe("coverage");
    expect(tabFromHash("#evidence/claude")).toBe("claude");
    expect(tabFromHash("#evidence/coverage?x=1")).toBe("coverage");
    expect(tabFromHash("#evidence")).toBeNull();
    expect(tabFromHash("#evidence/nonsense")).toBeNull();
    expect(isEvidenceTab("imports")).toBe(true);
    expect(isEvidenceTab(undefined)).toBe(false);
  });
});

describe("Evidence: the inventory", () => {
  const list = [metric({}), metric({ id: "steps", label: "Steps", family: "activity", unit: "count", appleTypes: ["HKQuantityTypeIdentifierStepCount"] }), metric({ id: "sleep.asleep", label: "Time asleep", family: "sleep", unit: "min", appleTypes: ["HKCategoryTypeIdentifierSleepAnalysis"] })];

  it("finds a metric by name, family, id or Apple's record type, with every word required", () => {
    const find = (q: string) => list.filter((m) => matchMetric(m, q)).map((m) => m.id);
    expect(find("")).toEqual(["hr", "steps", "sleep.asleep"]);
    expect(find("heart")).toEqual(["hr"]);
    expect(find("STEPCOUNT")).toEqual(["steps"]);
    expect(find("sleep")).toEqual(["sleep.asleep"]);
    expect(find("time asleep")).toEqual(["sleep.asleep"]);
    expect(find("heart steps")).toEqual([]);
    expect(find("activity")).toEqual(["steps"]);
  });

  it("groups by family in a fixed order and keeps the core's order inside a family", () => {
    const groups = groupByFamily([...list, metric({ id: "hr.resting", label: "Resting heart rate" })]);
    expect(groups.map((g) => g.label)).toEqual(["Activity", "Heart", "Sleep"]);
    expect(groups[1]!.metrics.map((m) => m.id)).toEqual(["hr", "hr.resting"]);
    expect(groupByFamily([])).toEqual([]);
  });
});

describe("Evidence: the coverage map", () => {
  it("lists the map's days and ends a span on the day asked for", () => {
    expect(daysOf({ from: "2026-12-30", days: 4 })).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
    expect(coverageFrom("2026-11-29", 28)).toBe("2026-11-02");
    expect(coverageFrom("2026-11-29", 1)).toBe("2026-11-29");
  });

  it("reads one hour of one day and treats anything outside the map as empty", () => {
    const hours = new Uint16Array(48);
    hours[24 + 7] = 5;
    expect(cellAt(hours, 1, 7)).toBe(5);
    expect(cellAt(hours, 0, 7)).toBe(0);
    expect(cellAt(hours, 2, 0)).toBe(0);
    expect(cellAt(hours, -1, 0)).toBe(0);
    expect(cellAt(hours, 0, 24)).toBe(0);
    expect(busiest(hours)).toBe(5);
    expect(busiest(new Uint16Array(24))).toBe(0);
  });

  it("shades an empty hour at exactly nothing, and any sample clearly more than nothing", () => {
    expect(shade(0, 300)).toBe(0);
    expect(shade(5, 0)).toBe(0);
    expect(shade(1, 300)).toBeGreaterThan(0.25);
    expect(shade(300, 300)).toBe(1);
    expect(shade(12, 300)).toBeGreaterThan(shade(5, 300));
    expect(shade(900, 300)).toBe(1);
  });
});

describe("Evidence: sources, duplicates and snapshots", () => {
  it("writes one day once", () => {
    expect(daySpanWords("8 Jan 2026", "8 Jan 2026")).toBe("8 Jan 2026");
    expect(daySpanWords("23 May 2025", "30 Nov 2026")).toBe("23 May 2025 to 30 Nov 2026");
  });

  it("lets a dotted name break after its dots, and leaves the text as it was", () => {
    // An app that names itself by an identifier is one long word; a narrow card cut it in the middle of "treadmill".
    expect(nameParts("com.example.fitness.treadmill")).toEqual(["com.", "example.", "fitness.", "treadmill"]);
    expect(nameParts("lab_results/2026.csv")).toEqual(["lab_", "results/", "2026.", "csv"]);
    // A name in words has nowhere new to break, and nothing is ever dropped or added.
    expect(nameParts("Sleep Cycle")).toEqual(["Sleep Cycle"]);
    for (const name of ["", "Sleep Cycle", ".hidden", "a..b", "com.example.app", "Dr. Example's Watch", "trailing."]) expect(nameParts(name).join("")).toBe(name);
  });

  it("orders sources by who wins and replays a day with another source first", () => {
    const sources = [source("phone", 1), source("watch", 0), source("scale", 2)];
    expect(byPriority(sources).map((s) => s.id)).toEqual(["watch", "phone", "scale"]);
    expect(promote(["watch", "phone", "scale"], "phone")).toEqual(["phone", "watch", "scale"]);
    expect(promote(["watch", "phone"], "watch")).toEqual(["watch", "phone"]);
  });

  it("names a place in the order in words up to tenth, then with a number", () => {
    expect(ordinal(0)).toBe("first");
    expect(ordinal(6)).toBe("seventh");
    expect(ordinal(9)).toBe("tenth");
    expect([10, 11, 12, 20, 21, 22, 100, 110].map(ordinal)).toEqual(["11th", "12th", "13th", "21st", "22nd", "23rd", "101st", "111th"]);
  });

  it("does not date a source that has no records", () => {
    // The core gives a source named only on workouts the dates 0 and 0, which is not 1 January 1970.
    expect(hasDatedRecords({ recordCount: 0, first: 0, last: 0 })).toBe(false);
    expect(hasDatedRecords({ recordCount: 220, first: 1767657600, last: 1786147200 })).toBe(true);
  });

  it("reads what was recorded, not what the core works out once a day", () => {
    // The shape of the real core's list: recorded metrics have levels finer than a day, worked-out ones have day and week only.
    const list = [
      metric({ id: "sleep", kind: "interval", unit: "min", sources: ["a", "b"], resolutions: [300, 3600, 86400, 604800] }),
      metric({ id: "sleep.asleep", kind: "interval", unit: "min", sources: ["a", "b"], resolutions: [86400, 604800] }),
      metric({ id: "hrv.night", kind: "derived", unit: "ms", resolutions: [86400, 604800] }),
      metric({ id: "steps", kind: "cumulative", unit: "count", sources: ["a", "b"], resolutions: [60, 300, 3600, 86400, 604800] }),
      metric({ id: "workout.count", kind: "cumulative", unit: "count", sources: [], resolutions: [86400, 604800] }),
    ];
    expect(recordedMetrics(list).map((m) => m.id)).toEqual(["sleep", "steps"]);
    // Time asleep has the two sources of the sleep records, and still no duplicates of its own to replay.
    expect(overlapping(list).map((m) => m.id)).toEqual(["sleep", "steps"]);
  });

  it("writes a day's totals as samples for a metric that does not add up over a day", () => {
    expect(totalsCountSamples(metric({ id: "steps", kind: "cumulative" }))).toBe(false);
    expect(totalsCountSamples(metric({ id: "sleep", kind: "interval" }))).toBe(true);
    expect(totalsCountSamples(metric({ id: "hr", kind: "discrete" }))).toBe(true);
    expect(sampleCountWords(29)).toBe("29 samples");
    expect(sampleCountWords(1)).toBe("1 sample");
    expect(sampleCountWords(1412)).toBe("1,412 samples");
  });

  it("offers the duplicates replay only for metrics with more than one source", () => {
    expect(overlapping([metric({}), metric({ id: "steps", sources: ["a", "b"] })]).map((m) => m.id)).toEqual(["steps"]);
  });

  it("lets you step into snapshots that were published at some point, and no others", () => {
    expect(viewable({ status: "published" })).toBe(true);
    expect(viewable({ status: "superseded" })).toBe(true);
    expect(viewable({ status: "ambiguous" })).toBe(false);
    expect(viewable({ status: "incomplete" })).toBe(false);
    for (const k of Object.keys(snapshotWords)) expect(snapshotWords[k as keyof typeof snapshotWords].label.length).toBeGreaterThan(0);
  });
});

describe("Evidence: against the mock core", () => {
  it("gets a coverage map whose per-source hours fit the same grid, and a replay that changes the total", async () => {
    const core = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    const metrics = await core.query.metrics();
    const sources = await core.query.sources();
    const steps = overlapping(metrics).find((m) => m.id === "steps")!;
    const map = await core.query.coverage({ metric: steps.id, from: coverageFrom("2026-11-29", 28), to: "2026-11-29", bySource: true });
    expect(map.days).toBe(28);
    expect(map.hours.length).toBe(28 * 24);
    expect(daysOf(map).at(-1)).toBe("2026-11-29");
    for (const id of steps.sources) expect(map.bySource?.[id]?.length).toBe(28 * 24);

    const order = byPriority(sources).map((s) => s.id);
    const second = byPriority(sources.filter((s) => steps.sources.includes(s.id)))[1]!.id;
    const saved = await core.query.resolution({ metric: steps.id, date: "2026-11-25" });
    const replay = await core.query.resolution({ metric: steps.id, date: "2026-11-25", priority: promote(order, second) });
    expect(saved.rule.length).toBeGreaterThan(0);
    expect(replay.resolvedTotal).not.toBe(saved.resolvedTotal);
    // The replay did not change what is saved.
    expect((await core.query.resolution({ metric: steps.id, date: "2026-11-25" })).resolvedTotal).toBe(saved.resolvedTotal);
  });

  it("offers coverage and duplicates only for metrics the core can answer them for", async () => {
    const core = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    const metrics = await core.query.metrics();
    const recorded = recordedMetrics(metrics);
    expect(recorded.length).toBeGreaterThan(0);
    expect(recorded.length).toBeLessThan(metrics.length);
    expect(recorded.map((m) => m.id)).toEqual(expect.arrayContaining(["steps", "hr", "sleep"]));
    expect(recorded.map((m) => m.id)).not.toContain("sleep.onset");
    for (const m of overlapping(metrics)) await expect(core.query.resolution({ metric: m.id, date: "2026-11-25" }), m.id).resolves.toBeDefined();
  });
});
