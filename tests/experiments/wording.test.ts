/**
 * Release wording of the experiments core (NOTES T13): differences that are floating-point residue
 * read as zero with no sign and never in exponent form, "so far" only while a trial runs, readable
 * dates, a schedule that leaves fewer than half its days counting says so, and a trial length that
 * would rarely record enough days says that instead of a 0% chance.
 */
import { describe, expect, it } from "vitest";
import { formatDelta, formatValue } from "@/engine/format";
import { scheduleWarning } from "@/experiments/client";
import { precisionPreview, simulateLength, type Ar1Fit } from "@/experiments/precision";
import type { AdherenceSummary } from "@/contracts/experiments";
import { adherenceLine, type ReadoutWords } from "@/experiments/readout";
import { dayMonthYear } from "@/util/format";
import { parseIsoDate } from "@/util/tz";

describe("near-zero differences", () => {
  it("shows a residue of arithmetic as zero, unsigned, never as 5e-9", () => {
    expect(formatDelta("log.fog", "score", 5.000000081618253e-9)).toBe("0.0");
    expect(formatDelta("log.fog", "score", -4.785714546644512e-9)).toBe("0.0");
    expect(formatDelta("hr.resting", "count/min", 3e-12)).toBe("0.0 bpm");
    expect(formatDelta("sleep.asleep", "min", -1e-9)).toBe("0 min");
    expect(formatDelta("temp.wrist", "degC", 2e-10)).toBe("0.00 °C");
    for (const v of [1e-7, -3e-9, 4.2e-15]) expect(formatValue("weight", "kg", v)).not.toMatch(/e/);
  });

  it("keeps a small real difference and the sign of everything that is not zero", () => {
    expect(formatDelta("weight", "kg", 0.004)).toBe("+0.004 kg");
    expect(formatDelta("weight", "kg", -0.04)).toBe("−0.04 kg");
    expect(formatDelta("log.fog", "score", 0.81)).toBe("+0.8");
    expect(formatDelta("log.fog", "score", -0.03)).toBe("−0.03");
    expect(formatDelta("sleep.asleep", "min", 12)).toBe("+12 min");
    expect(formatDelta("hr.resting", "count/min", -3)).toBe("−3.0 bpm");
    expect(formatDelta("steps", "count", 1250)).toBe("+1,250");
  });
});

describe("experiment sentences", () => {
  const words: ReadoutWords = { labels: ["Walk after lunch", "No walk"], outcome: { column: "log.fog", label: "Afternoon fog (0–10)", unit: "score" }, m: 1, better: "lower" };
  const summary: AdherenceSummary = {
    perCondition: {
      a: { assigned: 21, done: 20, notDone: 1, unknown: 0, outcomeMissing: 0 },
      b: { assigned: 21, done: 21, notDone: 0, unknown: 0, outcomeMissing: 2 },
    },
    warning: null,
  };

  it('says "so far" only while the trial runs', () => {
    expect(adherenceLine(summary, words, true)).toBe('"Walk after lunch" was not followed on 1 of its 21 days so far and "No walk" on 0 of 21; afternoon fog (0–10) is missing on 0 and 2 of them.');
    expect(adherenceLine(summary, words, false)).toBe('"Walk after lunch" was not followed on 1 of its 21 days and "No walk" on 0 of 21; afternoon fog (0–10) is missing on 0 and 2 of them.');
  });

  it("writes dates as people read them", () => {
    expect(dayMonthYear(parseIsoDate("2026-08-02"))).toBe("2 Aug 2026");
    expect(dayMonthYear(parseIsoDate("2027-01-31"))).toBe("31 Jan 2027");
  });

  it("warns when fewer than half the days count after the days following each switch are left out", () => {
    expect(scheduleWarning(28, { a: 6, b: 7 }, 1)).toBe(
      "Only 13 of the 28 days count once the day after each switch is left out, so the readout will be less precise than the trial's length suggests. A longer trial, or leaving out fewer days after a switch, counts more of them.",
    );
    expect(scheduleWarning(42, { a: 5, b: 6 }, 2)).toMatch(/^Only 11 of the 42 days count once the 2 days after each switch are left out, /);
    expect(scheduleWarning(28, { a: 7, b: 7 }, 1)).toBeNull();
    expect(scheduleWarning(28, { a: 14, b: 14 }, 0)).toBeNull();
  });
});

describe("precision for an outcome that is rarely recorded", () => {
  const sparse: Ar1Fit = { profile: [5, 5, 5, 5, 5, 4, 4], phi: 0.3, sd: 1, marginalSd: 1.05, missingShare: 0.97, days: 30 };
  const design = { start: parseIsoDate("2026-12-07"), blocking: "weekday" as const, carryoverDays: 1, seed: "sparse", m: 1, column: "log.fog", unit: "score" as const };

  it("gives no width when no simulated trial had enough days, and says so in words", () => {
    const l = simulateLength(sparse, 14, design, 40);
    expect(Number.isNaN(l.medianWidth)).toBe(true);
    const p = precisionPreview(sparse, 14, design);
    const first = p.lengths.findIndex((x) => Number.isNaN(x.medianWidth));
    expect(first).toBeGreaterThanOrEqual(0);
    expect(p.lines[first]).toBe(`With ${p.lengths[first]!.days / 7} weeks you would usually have too few counted days to pin the difference down at all.`);
    for (const line of p.lines) expect(line).not.toMatch(/\(0% of simulated trials could\)/);
  });
});
