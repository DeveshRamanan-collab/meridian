/**
 * The experiments engine's pure parts (PLAN.md 22, A61 to A69; NOTES T1 to T6), on invented
 * values: refusals and checks, the seeded schedule and its balance, carryover days, the audit
 * chain, the readout's interval and verdicts, adherence, the precision preview and replication.
 */
import { describe, expect, it } from "vitest";
import type { ProtocolInput } from "@/contracts/experiments";
import { checkTrail, encodeRecord, nextRecord, parseTrail } from "@/experiments/audit";
import { fitAr1, precisionPreview, simulateLength } from "@/experiments/precision";
import { checkProtocol, lockedProtocol, protocolHash, REFUSAL } from "@/experiments/protocol";
import { adherenceSummary, combine, estimateDifference, verdictOf, type AdherenceDay, type Obs } from "@/experiments/readout";
import { allocate, drawSchedule, markCarryover, weekdayBalance } from "@/experiments/schedule";
import { createRng } from "@/util/random";
import { parseIsoDate } from "@/util/tz";

const MONDAY = parseIsoDate("2026-12-07");
const ctx = {
  today: MONDAY,
  column: (id: string) => (id === "log.fog" ? { label: "Brain fog (0–10)", unit: "score" as const } : id === "sleep.asleep" ? { label: "Time asleep", unit: "min" as const } : null),
};
const base: ProtocolInput = {
  question: "Does a walk after lunch clear afternoon fog?",
  conditions: ["10-minute walk after lunch", "No walk"],
  outcome: { column: "log.fog", measuredAt: "3 pm" },
  better: "lower",
  meaningfulDifference: 1,
  design: { start: "2026-12-07", days: 42, blocking: "weekday", carryoverDays: 0 },
};

describe("protocol", () => {
  it("refuses medicines, supplements, doses and alcohol with one sentence, and runs routines", () => {
    for (const q of ["Does 0.5 mg melatonin help me sleep?", "Should I take my medication at night?", "Is a magnesium supplement better than none?", "Do two beers change my HRV?"]) {
      const c = checkProtocol({ ...base, question: q }, ctx);
      expect(c.ok, q).toBe(false);
      expect(c.refused, q).toBe(REFUSAL);
    }
    expect(checkProtocol({ ...base, conditions: ["Ibuprofen before bed", "Nothing"] }, ctx).refused).toBe(REFUSAL);
    const ok = checkProtocol(base, ctx);
    expect(ok).toMatchObject({ ok: true, refused: null, problems: [], outcome: { label: "Brain fog (0–10)", unit: "score" } });
    // caffeine timing, screens and light are routines
    expect(checkProtocol({ ...base, question: "Does no coffee after 2 pm help?", conditions: ["Last coffee by 2 pm", "Coffee as usual"] }, ctx).ok).toBe(true);
    expect(checkProtocol({ ...base, question: "Does bright light therapy at 7 am wake me up?", conditions: ["Light box at 7 am", "No light box"] }, ctx).ok).toBe(true);
    expect(checkProtocol({ ...base, question: "Do I sleep sooner with no tablet after 9 pm?", conditions: ["No tablet after 9 pm", "Tablet as usual"] }, ctx).ok).toBe(true);
  });

  it("says what is wrong with each field", () => {
    const c = checkProtocol({ ...base, conditions: ["Walk", "walk "], meaningfulDifference: 0, outcome: { column: "nope" }, design: { start: "2026-12-01", days: 7, blocking: "weekday", carryoverDays: 3 }, seed: "no spaces" }, ctx);
    expect(c.ok).toBe(false);
    expect(c.problems).toEqual([
      "The two conditions must differ.",
      '"nope" is not a measure or rating Meridian knows.',
      "The difference that matters must be a number above 0, chosen before the first day.",
      "The first day must be today or later.",
      "A trial runs 14 to 84 days.",
      "Carryover days must be 0, 1 or 2.",
      'A seed is letters, digits, "-" and "_", at most 40 characters.',
    ]);
  });

  it("hashes the locked protocol canonically, so key order does not matter and any change does", () => {
    const p = lockedProtocol(base, "seed1");
    const shuffled = Object.fromEntries(Object.entries(p).reverse());
    expect(protocolHash(shuffled)).toBe(protocolHash(p));
    expect(protocolHash({ ...p, meaningfulDifference: 2 })).not.toBe(protocolHash(p));
    expect(protocolHash(p)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("schedule", () => {
  it("gives the same schedule from the same seed, and a different one from another", () => {
    const a = drawSchedule(MONDAY, 42, "weekday", 1, "abc");
    expect(drawSchedule(MONDAY, 42, "weekday", 1, "abc")).toEqual(a);
    expect(drawSchedule(MONDAY, 42, "weekday", 1, "abd").map((x) => x.condition)).not.toEqual(a.map((x) => x.condition));
  });

  it("balances every weekday with weekday blocking, early and late weeks alike, and the whole trial without", () => {
    for (const seed of ["s1", "s2", "s3", "s4"]) {
      const s = drawSchedule(MONDAY, 42, "weekday", 0, seed);
      for (const row of weekdayBalance(s)) expect(row).toMatchObject({ a: 3, b: 3 });
      // each pair of weeks holds one of each per weekday
      for (let w = 0; w < 6; w += 2) for (let d = 0; d < 7; d++) expect(new Set([s[w * 7 + d]!.condition, s[(w + 1) * 7 + d]!.condition]).size).toBe(2);
      const odd = drawSchedule(MONDAY + 2, 23, "weekday", 0, seed);
      for (const row of weekdayBalance(odd)) expect(Math.abs(row.a - row.b)).toBeLessThanOrEqual(1);
      const none = allocate(MONDAY, 30, "none", seed);
      expect(none.filter((c) => c === "a")).toHaveLength(15);
    }
  });

  it("leaves out the days after a switch for the carryover rule", () => {
    expect(markCarryover(["a", "a", "b", "b", "b", "a", "b"], 0)).toEqual([true, true, true, true, true, true, true]);
    expect(markCarryover(["a", "a", "b", "b", "b", "a", "b"], 1)).toEqual([true, true, false, true, true, false, false]);
    expect(markCarryover(["a", "a", "b", "b", "b", "a", "b"], 2)).toEqual([true, true, false, false, true, false, false]);
  });
});

describe("audit trail", () => {
  const hash = protocolHash(lockedProtocol(base, "seed1"));
  const trail = () => {
    const r0 = nextRecord(null, hash, 1000, "locked", { id: "exp-000000000001" });
    const r1 = nextRecord(r0, hash, 2000, "assignment_shown", { date: "2026-12-07" });
    const r2 = nextRecord(r1, hash, 3000, "adherence", { date: "2026-12-07", adherence: "done" });
    const r3 = nextRecord(r2, hash, 4000, "adherence", { date: "2026-12-08", adherence: "not_done" });
    return [r0, r1, r2, r3].map(encodeRecord).join("");
  };

  it("holds when nothing was touched", () => {
    expect(checkTrail(parseTrail(trail()), hash)).toEqual({ intact: true, brokenAt: null });
  });

  it("detects an edited line, a removed line, swapped lines, a broken line and a changed protocol", () => {
    const lines = trail().trimEnd().split("\n");
    const edited = [...lines];
    edited[2] = edited[2]!.replace('"done"', '"not_done"');
    expect(checkTrail(parseTrail(edited.join("\n")), hash)).toEqual({ intact: false, brokenAt: 2 });
    expect(checkTrail(parseTrail([lines[0], lines[1], lines[3]].join("\n")), hash)).toEqual({ intact: false, brokenAt: 2 });
    expect(checkTrail(parseTrail([lines[0], lines[2], lines[1], lines[3]].join("\n")), hash)).toEqual({ intact: false, brokenAt: 1 });
    expect(checkTrail(parseTrail([lines[0], "{not json", lines[2]].join("\n")), hash)).toEqual({ intact: false, brokenAt: 1 });
    expect(checkTrail(parseTrail(trail()), protocolHash(lockedProtocol({ ...base, meaningfulDifference: 2 }, "seed1")))).toEqual({ intact: false, brokenAt: 0 });
  });
});

/** A trial's analysed observations: weekday profile, AR(1) noise and a true effect on condition a. */
function trial(seed: string, days: number, effect: number, phi = 0.3, carry = 0): Obs[] {
  const plan = drawSchedule(MONDAY, days, "weekday", carry, seed);
  const rng = createRng(`trial|${seed}`);
  let e = 0;
  const out: Obs[] = [];
  for (const p of plan) {
    e = phi * e + rng.normal();
    if (p.analysed) out.push({ day: p.day, condition: p.condition, value: 5 + (p.day % 7 >= 5 ? -1 : 0) + e + (p.condition === "a" ? effect : 0) });
  }
  return out;
}

describe("readout", () => {
  it("gives the difference with an interval from randomisation inference, and a week bootstrap beside it", () => {
    const obs = trial("r1", 42, 0);
    const e = estimateDifference(obs, "weekday", createRng(1))!;
    const a = obs.filter((o) => o.condition === "a").map((o) => o.value);
    const b = obs.filter((o) => o.condition === "b").map((o) => o.value);
    const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
    expect(e.difference).toBeCloseTo(mean(a) - mean(b), 10);
    expect(e.n).toEqual({ a: a.length, b: b.length });
    expect(e.blocks).toBe(6);
    expect(e).toMatchObject({ low: e.randomisation.low, high: e.randomisation.high });
    expect(e.bootstrap.low).toBeLessThan(e.difference);
    expect(e.bootstrap.high).toBeGreaterThan(e.difference);
    expect(e.randomisation.low).toBeLessThan(e.difference);
    expect(e.randomisation.high).toBeGreaterThan(e.difference);
    // an added effect moves the randomisation interval by exactly that much
    const moved = estimateDifference(obs.map((o) => ({ ...o, value: o.value + (o.condition === "a" ? 2 : 0) })), "weekday", createRng(1))!;
    expect(moved.difference).toBeCloseTo(e.difference + 2, 9);
    expect(moved.randomisation.low).toBeCloseTo(e.randomisation.low + 2, 4);
    expect(moved.randomisation.high).toBeCloseTo(e.randomisation.high + 2, 4);
  });

  it("covers a zero effect about 95% of the time", () => {
    let inside = 0;
    const runs = 120;
    for (let s = 0; s < runs; s++) {
      const e = estimateDifference(trial(`cov${s}`, 28, 0), "weekday", createRng(s), { K: 199, B: 199 })!;
      if (e.low <= 0 && e.high >= 0) inside++;
    }
    expect(inside / runs).toBeGreaterThan(0.88);
  });

  it("reads a trial with no effect as inconclusive or no meaningful difference, and a large one as better", () => {
    for (let s = 0; s < 10; s++) {
      const e = estimateDifference(trial(`null${s}`, 42, 0), "weekday", createRng(s), { K: 499, B: 499 })!;
      expect(["inconclusive", "no_meaningful_difference"]).toContain(verdictOf(e, 1, "lower"));
    }
    const big = estimateDifference(trial("big", 42, -3, 0.2), "weekday", createRng(9))!;
    expect(verdictOf(big, 1, "lower")).toBe("better");
    expect(verdictOf(big, 1, "higher")).toBe("worse");
  });

  it("uses the threshold chosen in advance", () => {
    expect(verdictOf({ low: 1.2, high: 2.5 }, 1, "higher")).toBe("better");
    expect(verdictOf({ low: 0.8, high: 2.5 }, 1, "higher")).toBe("inconclusive");
    expect(verdictOf({ low: -0.4, high: 0.6 }, 1, "higher")).toBe("no_meaningful_difference");
    expect(verdictOf({ low: -0.4, high: 0.6 }, 0.5, "higher")).toBe("inconclusive");
    expect(verdictOf({ low: -2.5, high: -1.2 }, 1, "higher")).toBe("worse");
    expect(verdictOf({ low: -2.5, high: -1.2 }, 1, "lower")).toBe("better");
  });

  it("warns when one condition keeps losing its busiest days", () => {
    const days: AdherenceDay[] = Array.from({ length: 42 }, (_, i) => {
      const condition = i % 2 ? "a" : "b";
      const steps = 4000 + ((i * 7919) % 9000);
      // condition a's ratings go missing on busy days
      const recorded = !(condition === "a" && steps > 9500);
      return { day: MONDAY + i, condition, adherence: null, recorded, steps, past: true } as AdherenceDay;
    });
    const s = adherenceSummary(days, ["Walk after lunch", "No walk"], "Brain fog (0–10)");
    expect(s.warning).toMatch(/^"Walk after lunch" keeps losing its busiest days: on \d+ of its \d+ busiest days brain fog \(0–10\) was not recorded or the condition was not followed, against 0 of \d+ for "No walk", so the comparison may be biased\.$/);
    expect(s.perCondition.a.assigned + s.perCondition.b.assigned).toBe(42);
    const fair = adherenceSummary(days.map((d) => ({ ...d, recorded: true })), ["Walk after lunch", "No walk"], "Brain fog (0–10)");
    expect(fair.warning).toBeNull();
  });

  it("combines replications by inverse variance, as by hand", () => {
    const z = 1.959963984540054;
    const rows = [
      { difference: -1.2, low: -2.2, high: -0.2 },
      { difference: -0.6, low: -2.1, high: 0.9 },
    ];
    const se = rows.map((r) => (r.high - r.low) / (2 * z));
    const w = se.map((x) => 1 / (x * x));
    const d = (w[0]! * -1.2 + w[1]! * -0.6) / (w[0]! + w[1]!);
    const c = combine(rows);
    expect(c.difference).toBeCloseTo(d, 12);
    expect(c.high - c.low).toBeCloseTo(2 * z / Math.sqrt(w[0]! + w[1]!), 12);
    expect(c.weights[0]).toBeCloseTo(w[0]!, 9);
  });
});

describe("precision preview", () => {
  it("fits the weekday profile and day-to-day carry from past values", () => {
    const rng = createRng(3);
    const vals = new Map<number, number>();
    let e = 0;
    for (let d = MONDAY - 180; d < MONDAY; d++) {
      e = 0.5 * e + rng.normal();
      if (rng.next() > 0.2) vals.set(d, (d % 7 === 3 ? 2 : 0) + e);
    }
    const fit = fitAr1((d) => vals.get(d) ?? NaN, MONDAY - 180, MONDAY - 1)!;
    expect(fit.phi).toBeGreaterThan(0.35);
    expect(fit.phi).toBeLessThan(0.65);
    expect(fit.missingShare).toBeGreaterThan(0.12);
    expect(fit.missingShare).toBeLessThan(0.28);
    expect(fit.profile[weekdayIndexOf(3)]! - fit.profile[weekdayIndexOf(4)]!).toBeGreaterThan(1.2);
    expect(fitAr1(() => NaN, MONDAY - 180, MONDAY - 1)).toBeNull();
  });

  it("matches the width worked out on paper for independent days, and is narrower for longer trials", () => {
    const fit = { profile: [5, 5, 5, 5, 5, 4, 4], phi: 0, sd: 1, marginalSd: 1, missingShare: 0, days: 180 };
    const d = { start: MONDAY, blocking: "weekday" as const, carryoverDays: 0, seed: "p", m: 1, column: "log.fog", unit: "score" as const };
    const six = simulateLength(fit, 42, d, 120);
    expect(six.medianWidth / six.analyticWidth).toBeGreaterThan(0.85);
    expect(six.medianWidth / six.analyticWidth).toBeLessThan(1.2);
    const two = simulateLength(fit, 14, d, 120);
    expect(two.medianWidth).toBeGreaterThan(six.medianWidth);
    expect(six.detect).toBeGreaterThan(two.detect);
  });

  it("gives a chance of telling the difference that rises with length and barely moves with the seed (T14)", () => {
    // sleep-like minutes: a wide spread, some carry, one day in seven missing, a 30-minute difference that matters
    const fit = { profile: [400, 400, 400, 400, 400, 430, 430], phi: 0.2, sd: 100, marginalSd: 102, missingShare: 0.14, days: 154 };
    const at = (L: number, seed: string, m: number) => simulateLength(fit, L, { start: MONDAY, blocking: "weekday", carryoverDays: 1, seed, m, column: "sleep.asleep", unit: "min" }).detect;
    for (const m of [30, 60]) {
      const rows = ["a", "b", "c"].map((seed) => [14, 28, 42].map((L) => at(L, seed, m)));
      for (const r of rows) {
        expect(r[1]!).toBeGreaterThan(r[0]!);
        expect(r[2]!).toBeGreaterThan(r[1]!);
      }
      for (const j of [1, 2]) {
        const col = rows.map((r) => r[j]!);
        expect(Math.max(...col) - Math.min(...col)).toBeLessThan(0.04);
      }
    }
  });

  it("says in plain words how often each length could tell the difference that matters", () => {
    const fit = { profile: [5, 5, 5, 5, 5, 4, 4], phi: 0.3, sd: 1.4, marginalSd: 1.47, missingShare: 0.1, days: 160 };
    const p = precisionPreview(fit, 42, { start: MONDAY, blocking: "weekday", carryoverDays: 0, seed: "w", m: 1, column: "log.fog", unit: "score" });
    expect(p.lengths.map((l) => l.days)).toEqual([14, 28, 42]);
    expect(p.lines[0]).toMatch(/^With 2 weeks you would usually be unable to tell a 1(\.0)?-point difference \(\d+% of simulated trials could\)\.$/);
    expect(p.lines).toHaveLength(3);
    // two weeks in weekday pairs with the day after each switch left out: too few re-draws of the days for a 95% interval
    const left = precisionPreview(fit, 42, { start: MONDAY, blocking: "weekday", carryoverDays: 1, seed: "w", m: 1, column: "log.fog", unit: "score" });
    expect(Number.isNaN(left.lengths[0]!.medianWidth)).toBe(true);
    expect(left.lengths[0]!.detect).toBeLessThan(0.05);
    expect(left.lines[0]).toBe("With 2 weeks you would usually have too few counted days to pin the difference down at all.");
    expect(precisionPreview(null, 42, { start: MONDAY, blocking: "weekday", carryoverDays: 1, seed: "w", m: 1, column: "log.fog", unit: "score" }).lines[0]).toMatch(/^There are fewer than 28 recorded days/);
  });
});

/** The weekday index (0 Monday) of day numbers with `d % 7 === mod`. */
function weekdayIndexOf(mod: number): number {
  return (mod + 3) % 7;
}
