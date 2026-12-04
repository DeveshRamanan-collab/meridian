/**
 * The relationship map (A10) and the promotion gate (A49).
 *
 * - The association statistic keeps its false-positive rate on unrelated series, including
 *   series that share a weekday rhythm and series that are strongly autocorrelated, and finds a
 *   planted lag.
 * - The gate applies Benjamini–Hochberg within each family and promotes a finding only when it
 *   reproduces on later weeks; on noise, looking every week for a year promotes under 2.5%.
 * - The map finds the planted daylight → deep sleep link at lag 2 (and the alcohol → HRV link) on
 *   the patterns preset, with the weeks that confirm it after the weeks that found it, and draws
 *   no deep-sleep links on the null preset. Synthetic data only.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { DayFrame } from "@/engine/frame";
import { DISCOVERY_METRICS, groupOf, timingWords } from "@/engine/methods/relationships";
import { lookLevel, oneSidedP, promotionGate, PROMOTION_RULES, type HoldoutLook, type PromotionCandidate } from "@/engine/promotion";
import { runEngine } from "@/engine/run";
import { bartlettN, lagAssociation, prepareSeries } from "@/engine/stats/association";
import { normCdf } from "@/util/num";
import { createRng, type Rng } from "@/util/random";
import { isoDate, parseIsoDate, weekdayOf } from "@/util/tz";
import { presetFrame } from "./preset-frame";

const FIRST = parseIsoDate("2026-01-05");

/** Two series of n days: AR(1) noise with coefficient phi, plus a shared weekend rhythm, with a share of days missing. */
function pair(rng: Rng, n: number, opts: { phi?: number; weekend?: number; missing?: number; lag?: number; slope?: number } = {}): [Float64Array, Float64Array] {
  const { phi = 0, weekend = 0, missing = 0, lag = 0, slope = 0 } = opts;
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  let ex = 0;
  let ey = 0;
  for (let i = 0; i < n; i++) {
    ex = phi * ex + Math.sqrt(1 - phi * phi) * rng.normal();
    ey = phi * ey + Math.sqrt(1 - phi * phi) * rng.normal();
    const we = weekdayOf(FIRST + i) >= 4 ? weekend : 0;
    x[i] = ex + we;
    y[i] = ey + we;
  }
  if (slope) for (let i = n - 1; i >= lag; i--) y[i] += slope * x[i - lag];
  for (let i = 0; i < n; i++) {
    if (rng.next() < missing) x[i] = NaN;
    if (rng.next() < missing) y[i] = NaN;
  }
  return [x, y];
}

function rejectionRate(seed: number, reps: number, opts: Parameters<typeof pair>[2], lag: number): number {
  const rng = createRng(seed);
  let hits = 0;
  for (let r = 0; r < reps; r++) {
    const [x, y] = pair(rng, 180, opts);
    const a = lagAssociation(prepareSeries(x, FIRST), prepareSeries(y, FIRST), lag);
    if (a.p <= 0.05) hits++;
  }
  return hits / reps;
}

describe("weekday-adjusted rank association", () => {
  it("rejects about 5% of the time on unrelated series that share a weekend rhythm", () => {
    // a 1.5 SD weekend rise in both would make a plain rank correlation strongly positive
    const rate = rejectionRate(11, 600, { weekend: 1.5, missing: 0.1 }, 0);
    expect(rate).toBeGreaterThan(0.02);
    expect(rate).toBeLessThan(0.085);
  });

  it("stays near 5% on strongly autocorrelated series (Bartlett's effective sample size)", () => {
    // with φ = 0.8 in both, a test that treated days as independent would reject about a third of the time
    for (const lag of [0, 2]) {
      const rate = rejectionRate(12 + lag, 600, { phi: 0.8, weekend: 0.5, missing: 0.1 }, lag);
      expect(rate, `lag ${lag}`).toBeLessThan(0.095);
    }
  });

  it("finds a planted lag-2 link at lag 2 and not at lag 0", () => {
    const [x, y] = pair(createRng(5), 180, { lag: 2, slope: 0.6 });
    const px = prepareSeries(x, FIRST);
    const py = prepareSeries(y, FIRST);
    const at2 = lagAssociation(px, py, 2);
    const at0 = lagAssociation(px, py, 0);
    expect(at2.rho).toBeGreaterThan(0.3);
    expect(at2.p).toBeLessThan(1e-4);
    expect(at2.low).toBeGreaterThan(0);
    expect(at2.n).toBe(178);
    expect(at0.p).toBeGreaterThan(at2.p * 1e3);
  });

  it("Bartlett's effective size shrinks for shared positive autocorrelation and never exceeds n", () => {
    expect(bartlettN(100, [0.5], [0.5])).toBeCloseTo(100 / 1.5, 9);
    expect(bartlettN(100, [0.5, 0.25], [-0.5, -0.25])).toBe(100);
    expect(bartlettN(100, [], [])).toBe(100);
  });

  it("gives p = 1 and no estimate when too few pairs overlap", () => {
    const x = new Float64Array(40).map((_, i) => (i < 20 ? i : NaN));
    const y = new Float64Array(40).map((_, i) => (i >= 15 ? i : NaN));
    const a = lagAssociation(prepareSeries(x, FIRST), prepareSeries(y, FIRST), 0);
    expect(a.n).toBe(5);
    expect(a.p).toBe(1);
    expect(Number.isNaN(a.rho)).toBe(true);
  });
});

function look(weeks: number, estimate: number, p: number): HoldoutLook {
  const from = parseIsoDate("2026-05-04");
  return { from: isoDate(from), to: isoDate(from + 7 * weeks - 1), weeks, days: 7 * weeks, estimate, low: estimate - 0.3, high: estimate + 0.3, p };
}

function candidate(over: Partial<PromotionCandidate> = {}): PromotionCandidate {
  return {
    key: "daylight.min>sleep.deep@2",
    family: "map:sleep.deep",
    familySize: 1,
    estimate: 0.4,
    low: 0.25,
    high: 0.55,
    p: 1e-6,
    found: { from: "2026-01-05", to: "2026-05-03", weeks: 17 },
    holdout: [],
    ...over,
  };
}

describe("promotion gate", () => {
  it("look levels shrink as 1/k² and add up to at most the 2.5% budget", () => {
    expect(PROMOTION_RULES).toEqual({ fdr: 0.05, level: 0.025, minHoldoutWeeks: 4 });
    expect(lookLevel(1)).toBeCloseTo(0.025 * 6 / Math.PI ** 2, 12);
    expect(lookLevel(2)).toBeCloseTo(lookLevel(1) / 4, 12);
    expect(lookLevel(0)).toBe(0);
    let s = 0;
    for (let k = 1; k <= 100_000; k++) s += lookLevel(k);
    expect(s).toBeLessThanOrEqual(0.025);
    expect(s).toBeGreaterThan(0.0249);
  });

  it("turns a two-sided p into a one-sided one in the finding's direction", () => {
    expect(oneSidedP(0.04, 0.3, 1)).toBeCloseTo(0.02, 12);
    expect(oneSidedP(0.04, -0.3, 1)).toBeCloseTo(0.98, 12);
    expect(oneSidedP(0.04, -0.3, -1)).toBeCloseTo(0.02, 12);
    expect(oneSidedP(NaN, 0.3, 1)).toBe(1);
  });

  it("applies Benjamini–Hochberg within the family, counting the tests not passed in", () => {
    const [lone, crowded] = promotionGate([candidate({ p: 0.004, family: "a", familySize: 1 }), candidate({ p: 0.004, family: "b", familySize: 255 })]);
    expect(lone.found).toBe(true);
    expect(lone.q).toBeCloseTo(0.004, 12);
    expect(crowded.found).toBe(false);
    expect(crowded.status).toBe("not_found");
    expect(crowded.reason).toBe("not_significant");
    expect(crowded.q).toBeCloseTo(Math.min(1, 0.004 * 255), 12);
    // two candidates in one family of 100: the smaller p gets q = 100 p / 1, the other 100 p / 2
    const two = promotionGate([candidate({ key: "a", p: 1e-4, familySize: 100 }), candidate({ key: "b", p: 4e-4, familySize: 100 })]);
    expect(two[0].q).toBeCloseTo(0.01, 12);
    expect(two[1].q).toBeCloseTo(0.02, 12);
    // a q the caller worked out over the full family wins
    expect(promotionGate([candidate({ p: 0.5, q: 0.01 })])[0].found).toBe(true);
  });

  it("keeps a finding unfound without support or below the size that matters", () => {
    expect(promotionGate([candidate({ supported: false })])[0]).toMatchObject({ found: false, reason: "not_supported", status: "not_found" });
    expect(promotionGate([candidate({ threshold: 0.5 })])[0]).toMatchObject({ found: false, reason: "too_small" });
  });

  it("keeps a found finding exploratory until the holdout has 4 weeks", () => {
    const d = promotionGate([candidate({ holdout: [look(1, 0.5, 1e-9), look(3, 0.5, 1e-9)] })])[0];
    expect(d).toMatchObject({ found: true, promoted: false, status: "exploratory", reason: "holdout_short", look: null, holdoutWeeks: 3 });
  });

  it("promotes on the first look that reproduces, and stays promoted", () => {
    const pass = look(4, 0.45, 0.02); // one-sided 0.01 ≤ 1.52%
    const d = promotionGate([candidate({ holdout: [pass] })])[0];
    expect(d).toMatchObject({ promoted: true, status: "replicated", reason: "replicated" });
    expect(d.look).toMatchObject({ number: 1, weeks: 4 });
    expect(d.look!.level).toBeCloseTo(lookLevel(1), 12);
    expect(d.words).toMatch(/^Replicated: on the 4 weeks after it was found .*which were not used to find it.*\.$/);
    // a later, weaker look does not take it back
    const later = promotionGate([candidate({ holdout: [look(5, 0.1, 0.6), pass] })])[0];
    expect(later.promoted).toBe(true);
    expect(later.look!.number).toBe(1);
    expect(later.holdoutWeeks).toBe(5);
  });

  it("holds later looks to stricter levels, and says when the holdout went the other way", () => {
    const unclear = promotionGate([candidate({ holdout: [look(6, 0.3, 0.02)] })])[0];
    expect(unclear).toMatchObject({ promoted: false, status: "exploratory", reason: "holdout_unclear" });
    expect(unclear.look).toMatchObject({ number: 3 });
    expect(unclear.look!.pOneSided).toBeCloseTo(0.01, 12);
    const against = promotionGate([candidate({ holdout: [look(4, -0.2, 0.3)] })])[0];
    expect(against).toMatchObject({ promoted: false, reason: "holdout_against" });
    expect(against.look!.pOneSided).toBeCloseTo(0.85, 12);
  });

  it("speaks in full sentences with no stray values", () => {
    const ds = promotionGate([
      candidate({ key: "1" }),
      candidate({ key: "2", holdout: [look(4, 0.5, 1e-6)] }),
      candidate({ key: "3", holdout: [look(9, 0.1, 0.4)] }),
      candidate({ key: "4", holdout: [look(9, -0.1, 0.4)] }),
      candidate({ key: "5", p: 0.9, familySize: 30 }),
      candidate({ key: "6", supported: false }),
    ]);
    for (const d of ds) {
      expect(d.words, d.key).toMatch(/^[A-Z].*\.$/);
      expect(d.words, d.key).not.toMatch(/NaN|undefined|Infinity/);
    }
  });

  it("on pure noise, looking every week for a year promotes under 2.5% of findings", () => {
    // a found direction, then a holdout that grows by a week of independent noise each week
    const rng = createRng(77);
    const sims = 4000;
    let promoted = 0;
    for (let s = 0; s < sims; s++) {
      const sign = rng.next() < 0.5 ? -1 : 1;
      let sum = 0;
      const looks: HoldoutLook[] = [];
      for (let w = 1; w <= 56; w++) {
        for (let k = 0; k < 7; k++) sum += rng.normal();
        const z = sum / Math.sqrt(7 * w);
        looks.push(look(w, z, 2 * (1 - normCdf(Math.abs(z)))));
      }
      if (promotionGate([candidate({ estimate: 0.4 * sign, holdout: looks })])[0].promoted) promoted++;
    }
    expect(promoted / sims).toBeLessThan(0.025);
  });
});

describe("relationship map helpers", () => {
  it("keeps parts of one measurement out of each other's maps", () => {
    expect(groupOf("sleep.deep")).toBe(groupOf("sleep.asleep"));
    expect(groupOf("steps")).toBe(groupOf("energy.active"));
    expect(groupOf("hrv.night")).toBe(groupOf("hr.resting"));
    expect(groupOf("daylight.min")).not.toBe(groupOf("sleep.deep"));
    expect(groupOf("log.fog")).not.toBe(groupOf("log.mood"));
  });

  it("says when the later variable falls, for days and nights", () => {
    expect(timingWords(false, false, 0)).toBe("the same day");
    expect(timingWords(false, false, 1)).toBe("the next day");
    expect(timingWords(false, true, 1)).toBe("that night");
    expect(timingWords(false, true, 2)).toBe("the night ending 2 mornings later");
    expect(timingWords(true, false, 0)).toBe("the day that followed");
    expect(timingWords(true, true, 3)).toBe("3 nights later");
  });
});

describe("relationship map on the patterns and null presets", () => {
  let patterns: DayFrame;
  let nullFrame: DayFrame;
  beforeAll(async () => {
    patterns = (await presetFrame("patterns")).frame;
    nullFrame = (await presetFrame("null")).frame;
  }, 120_000);

  it("finds the planted daylight → deep sleep link at lag 2, backed by matched days, and replicated on later weeks", () => {
    const r = runEngine(patterns, "relationship_map", { metric: "sleep.deep" });
    const m = r.result;
    expect(m.family).toBe("map:sleep.deep");
    expect(m.tests).toBeGreaterThan(100);
    const e = m.edges.find((x) => x.key === "daylight.min>sleep.deep@2");
    expect(e, JSON.stringify(m.edges.map((x) => x.key))).toBeDefined();
    expect(e!.rho).toBeGreaterThan(0.25);
    expect(e!.low).toBeGreaterThan(0);
    expect(e!.q).toBeLessThanOrEqual(0.05);
    expect(e!.matched.supports).toBe(true);
    expect(e!.matched.difference.low).toBeGreaterThan(0);
    expect(e!.matched.matchedDays).toBeGreaterThanOrEqual(8);
    expect(e!.matched.pairs.length).toBe(e!.matched.of);
    expect(e!.status).toBe("replicated");
    // the weeks that confirm it start after the week it was found, and the week it was found had 56 days or more
    expect(e!.holdout).not.toBeNull();
    expect(e!.holdout!.from > e!.found.to).toBe(true);
    expect(parseIsoDate(e!.found.to) - parseIsoDate(e!.found.from) + 1).toBeGreaterThanOrEqual(56);
    expect(e!.holdout!.pOneSided).toBeLessThanOrEqual(e!.holdout!.level);
    expect(e!.words).toMatch(/the night ending 2 mornings later/);
    expect(e!.words).toMatch(/an association, not a proven cause\.$/);
    expect(m.nodes.find((n) => n.variable === "daylight.min")!.edge).toBe("replicated");
    // no other lag of daylight is an edge on its own strength alone: lag 2 is the strongest
    const dl = m.nodes.find((n) => n.variable === "daylight.min")!.strongest!;
    expect(dl).toMatchObject({ x: "daylight.min", y: "sleep.deep", lag: 2 });
    // sleep stages are not compared with deep sleep
    expect(m.nodes.some((n) => n.group === "sleep")).toBe(false);
    expect(r.summary).toMatch(/not proven causes\.$/);
  });

  it("finds the planted alcohol → night HRV link the next night, lower, and replicated", () => {
    const m = runEngine(patterns, "relationship_map", { metric: "hrv.night" }).result;
    const e = m.edges.find((x) => x.key === "log.alcohol>hrv.night@1");
    expect(e, JSON.stringify(m.edges.map((x) => x.key))).toBeDefined();
    expect(e!.rho).toBeLessThan(0);
    expect(e!.matched.exposure).toMatch(/logged/);
    expect(e!.matched.difference.high).toBeLessThan(0);
    expect(e!.status).toBe("replicated");
    expect(e!.matched.counterexample === null || e!.matched.counterexample.yTreated > e!.matched.counterexample.yControl).toBe(true);
  });

  it("draws no deep-sleep links on the null preset, and promotes nothing in any map it searches", () => {
    const deep = runEngine(nullFrame, "relationship_map", { metric: "sleep.deep" });
    expect(deep.result.edges).toEqual([]);
    expect(deep.summary).toMatch(/^None of the \d+ comparisons .* so the map has no links\.$/);
    for (const metric of DISCOVERY_METRICS) {
      if (!nullFrame.columns[metric]) continue;
      const m = runEngine(nullFrame, "relationship_map", { metric }).result;
      expect(m.edges.filter((e) => e.status === "replicated"), metric).toEqual([]);
    }
  });

  it("asks for 56 days before drawing anything", () => {
    const to = isoDate(nullFrame.firstDay + 40);
    const r = runEngine(nullFrame, "relationship_map", { metric: "sleep.deep", from: isoDate(nullFrame.firstDay), to });
    expect(r.result.edges).toEqual([]);
    expect(r.result.tests).toBe(0);
    expect(r.summary).toMatch(/needs at least 56 days/);
  });

  it("reports variables of the same group as skipped when they are asked for by name", () => {
    const r = runEngine(patterns, "relationship_map", { metric: "sleep.deep", variables: ["sleep.rem", "daylight.min"], maxLag: 3 });
    expect(r.result.skipped.map((s) => s.variable)).toContain("sleep.rem");
    expect(r.result.nodes.map((n) => n.variable)).toEqual(["daylight.min"]);
    expect(r.result.maxLag).toBe(3);
  });
});
