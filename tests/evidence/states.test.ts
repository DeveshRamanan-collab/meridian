import { describe, expect, it } from "vitest";
import type { Fact, IsoWeek, MetricId } from "@/contracts/types";
import { metricStates, planAnswer, type StatesSource } from "@/evidence/states";

const WEEK = "2026-W48" as IsoWeek;

function fact(column: string, label: string, value: string, raw: number, baseline: string, baselineRaw: number, delta: string, meaningful: boolean): Fact {
  return {
    id: `f:${column}.week.median:${WEEK}`,
    label,
    value,
    raw,
    unit: "count/min",
    kind: "device_estimate",
    comparison: { baseline, baselineRaw, per: "day", window: "28 days", rule: "median", delta, z: meaningful ? -2 : 0 },
    n: { days: 7, of: 7 },
    coverage: 1,
    sources: [],
    exclusions: [],
    snapshot: "s1",
    versions: { importer: "t", derive: "t" },
    receipt: "r1",
    scope: { week: WEEK },
    metric: column as MetricId,
    meaningful,
    direction: meaningful ? (raw > baselineRaw ? "up" : "down") : "flat",
  } as Fact;
}

const facts: Fact[] = [
  fact("hr.resting", "Resting heart rate, weekly median", "77", 77, "85", 85, "−8", true),
  fact("spo2", "Blood oxygen, weekly median", "99.0", 99, "98.6", 98.6, "+0.4", false),
  fact("log.fog", "Afternoon fog, weekly median", "6", 6, "4", 4, "+2", true),
  fact("sleep.asleep", "Time asleep, weekly median", "6 h 23 min", 383, "5 h 53 min", 353, "+30 min", false),
];
const source: StatesSource = { weekFacts: () => ({ facts }), weekMonday: () => 20_415, labelOf: (m) => String(m) };

describe("metric states say the unit with every number", () => {
  it("names the unit after the value and after the change", () => {
    const [rhr, spo2, fog, sleep] = metricStates(source, WEEK, ["hr.resting", "spo2", "log.fog", "sleep.asleep"] as MetricId[]);
    expect(rhr!.label).toBe("Resting heart rate, weekly median 77 bpm, 8 bpm below your normal");
    expect(spo2!.label).toBe("Blood oxygen, weekly median 99.0%, about your normal");
    // A 0 to 10 rating changes by points, not by "out of ten".
    expect(fog!.label).toBe("Afternoon fog, weekly median 6 out of ten, 2 points above your normal");
    // A duration already carries its unit.
    expect(sleep!.label).toBe("Time asleep, weekly median 6 h 23 min, about your normal");
  });

  it("says later or earlier for a clock time, not above or below (NOTES V15)", () => {
    const wake = { ...fact("sleep.wake", "Wake time, weekly median", "11:23\u2009am", 683, "9:50\u2009am", 590, "+1 h 33 min", true) };
    const [s] = metricStates({ ...source, weekFacts: () => ({ facts: [wake] }) }, WEEK, ["sleep.wake"] as MetricId[]);
    expect(s!.label).toBe("Wake time, weekly median 11:23\u2009am, 1 h 33 min later than your normal");
  });

  it("puts the unit on both numbers of an offline answer", () => {
    const plan = planAnswer(source, { question: "How was my resting heart rate?", mode: "offline" } as never, WEEK, { answer: "a1", conversation: "c1" }, 0, { model: "m", baselineDays: 28 });
    expect(plan.answer.body).toBe(`Resting heart rate, weekly median was 77 bpm this week [f:hr.resting.week.median:${WEEK}], lower than your normal of 85 bpm.`);
    // The button names the week as the top bar does, not by its ISO code.
    expect(plan.answer.goTo[0]!.label).toBe("Open week 48 (23–29 Nov)");
  });
});
