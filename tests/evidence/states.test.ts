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

describe("offline answers read as plain sentences (NOTES V16)", () => {
  const ask = (question: string, src: StatesSource = source) => planAnswer(src, { question, mode: "offline" } as never, WEEK, { answer: "a1", conversation: "c1" }, 0, { model: "m", baselineDays: 28 }).answer;

  it("keeps an acronym's capitals mid-sentence and names a column the vault lacks", () => {
    const src: StatesSource = { ...source, labelOf: (m) => (m === "hrv.night" ? "Overnight HRV" : String(m)) };
    const a = ask("How was my HRV and my fog?", src);
    // No HRV fact this week; fog's label comes from the week-fact table, not the column id.
    expect(a.body).toContain("There is not enough overnight HRV data this week");
    expect(a.queries[0]!.plain).toBe("Compare this week's overnight HRV and afternoon fog with your normal");
    expect(a.queries[0]!.plain).not.toContain("log.fog");
  });

  it("says later or earlier for a clock time", () => {
    const wake = fact("sleep.wake", "Wake time, weekly median", "8:40 am", 520, "7:10 am", 430, "+1 h 30 min", true);
    const a = ask("When did I wake up?", { ...source, weekFacts: () => ({ facts: [wake] }) });
    expect(a.body).toBe(`Wake time, weekly median was 8:40 am this week [f:sleep.wake.week.median:${WEEK}], later than your normal of 7:10 am.`);
  });

  it("says when it did not understand, and shows the week's largest changes", () => {
    const big = { ...fact("log.fog", "Afternoon fog, weekly median", "6", 6, "4", 4, "+2", true) };
    big.comparison = { ...big.comparison!, z: 3.1 };
    const a = ask("What should I focus on?", { ...source, weekFacts: () => ({ facts: [facts[0]!, big] }) });
    expect(a.body).toMatch(/^Offline, Meridian could not tell which measurement the question is about, so here are this week's two largest changes from your normal instead\. It understands questions that name sleep/);
    // Ordered by distance from normal: fog (3.1) before resting heart rate (2).
    expect(a.body.indexOf("Afternoon fog")).toBeLessThan(a.body.indexOf("Resting heart rate"));
  });

  it("refuses advice on medicines and supplements, and still reports what was asked about", () => {
    const alone = ask("Should I take melatonin?");
    expect(alone.body).toBe("Meridian does not give advice on medicines, supplements, doses, alcohol or other drugs; those are for you and your doctor or pharmacist.");
    expect(alone.queries).toEqual([]);
    expect(alone.goTo).toEqual([]);
    expect(alone.charts).toEqual([]);
    const withSleep = ask("Would 3 mg of melatonin help my sleep?");
    expect(withSleep.body).toMatch(/^Meridian does not give advice on medicines.*pharmacist\. Time asleep, weekly median was 6 h 23 min this week/);
  });

  it("matches 'weigh' to weight and bedtime words to sleep onset", () => {
    expect(ask("How much did I weigh?").queries[0]!.plain).toBe("Compare this week's weight with your normal");
    expect(ask("What time did I go to bed?").queries[0]!.plain).toBe("Compare this week's sleep onset with your normal");
  });
});
