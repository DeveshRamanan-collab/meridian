/**
 * Unit tests of the engine's statistical primitives against hand-computed or closed-form values,
 * and seeded randomized property tests (no external property-testing library; `createRng`).
 */
import { describe, expect, it } from "vitest";
import { createRng, type Rng } from "@/util/random";
import { blockReplicates, fewBlocksFactor, weekBlockBootstrap, weekBlocks, widenedInterval } from "@/engine/stats/bootstrap";
import { parseIsoDate } from "@/util/tz";
import { changePosterior, extractChanges } from "@/engine/stats/changepoint";
import { conformalOffsets, conformalQuantile } from "@/engine/stats/conformal";
import { correlationP, effectiveN, spearman } from "@/engine/stats/correlation";
import { kitagawa } from "@/engine/stats/decompose";
import { gowerDistance, gowerOverlap } from "@/engine/stats/gower";
import { benjaminiHochberg } from "@/engine/stats/multiplicity";
import { fitRidge, isotonicIncreasing, olsSlope, predictRidge } from "@/engine/stats/regression";
import { diffNoise, lag1, robustSummary } from "@/engine/stats/robust";
import { dtwBand, fillGaps, rmsDistance, zNormalize } from "@/engine/stats/shape";
import { betaIncReg, chiSquareSf, gammaIncRegP, logGamma, normTwoSided, tQuantile, tTwoSided } from "@/engine/stats/special";
import { hamedRaoFactor, mannKendall, mannKendallS, senInterval, theilSen } from "@/engine/stats/trend";

function normals(rng: Rng, n: number): Float64Array {
  return Float64Array.from({ length: n }, () => rng.normal());
}

function ar1(rng: Rng, n: number, phi: number): Float64Array {
  const out = new Float64Array(n);
  let prev = rng.normal() / Math.sqrt(1 - phi * phi);
  for (let i = 0; i < n; i++) {
    prev = phi * prev + rng.normal();
    out[i] = prev;
  }
  return out;
}

const idx = (n: number) => Float64Array.from({ length: n }, (_, i) => i);

describe("special functions", () => {
  it("match closed forms and tables", () => {
    expect(logGamma(5)).toBeCloseTo(Math.log(24), 12);
    expect(logGamma(0.5)).toBeCloseTo(0.5 * Math.log(Math.PI), 12);
    // I_0.4(2, 3) = P(Binomial(4, 0.4) ≥ 2) = 1 − 0.6⁴ − 4·0.4·0.6³
    expect(betaIncReg(2, 3, 0.4)).toBeCloseTo(0.5248, 12);
    expect(tTwoSided(2.228138851986, 10)).toBeCloseTo(0.05, 9);
    expect(tTwoSided(0, 5)).toBeCloseTo(1, 12);
    expect(tQuantile(0.975, 10)).toBeCloseTo(2.228138851986, 8);
    expect(tQuantile(0.025, 30)).toBeCloseTo(-2.042272456301, 8);
    expect(chiSquareSf(3.841458820694, 1)).toBeCloseTo(0.05, 9);
    expect(chiSquareSf(11.070497693516, 5)).toBeCloseTo(0.05, 9);
    expect(gammaIncRegP(1, 2)).toBeCloseTo(1 - Math.exp(-2), 12);
    expect(normTwoSided(1.959963984540054)).toBeCloseTo(0.05, 10);
    // far tail stays accurate in relative terms: 2·P(Z > 10) = 1.5239706e-23
    expect(normTwoSided(10) / 1.5239706408e-23).toBeCloseTo(1, 6);
  });
});

describe("robust scale", () => {
  it("median and 1.4826 × MAD, with the mean-deviation fallback when the MAD is 0", () => {
    const a = robustSummary([1, 2, NaN, 3, 4, 100]);
    expect(a).toMatchObject({ n: 5, median: 3, spreadRule: "mad" });
    expect(a.spread).toBeCloseTo(1.4826, 10);
    const b = robustSummary([5, 5, 5, 5, 6, 7]);
    expect(b.spreadRule).toBe("mean_abs");
    expect(b.spread).toBeCloseTo((1.2533 * 3) / 6, 10);
  });
  it("noise from differences ignores a level shift", () => {
    const rng = createRng("diffNoise");
    const y = normals(rng, 400).map((v, i) => 2 * v + (i >= 200 ? 30 : 0));
    expect(diffNoise(y)).toBeGreaterThan(1.8);
    expect(diffNoise(y)).toBeLessThan(2.2);
  });
  it("lag-1 autocorrelation of an AR(1) series", () => {
    const y = ar1(createRng("lag1"), 4000, 0.6);
    expect(lag1(y)).toBeCloseTo(0.6, 1);
  });
});

describe("Theil–Sen and Mann–Kendall", () => {
  it("Theil–Sen on a small hand example and an exact line with outliers", () => {
    expect(theilSen([0, 1, 2, 3], [0, 1, 4, 3]).slope).toBe(1);
    const t = idx(50);
    const y = t.map((v) => 3 + 0.5 * v);
    y[7] = 400;
    y[31] = -200;
    const fit = theilSen(t, y);
    expect(fit.slope).toBeCloseTo(0.5, 12);
    expect(fit.intercept).toBeCloseTo(3, 12);
  });
  it("Mann–Kendall S and variance by hand, with ties", () => {
    expect(mannKendallS([1, 2, 3, 4, 5])).toEqual({ s: 10, varS: (5 * 4 * 15) / 18 });
    expect(mannKendallS([1, 1, 2])).toEqual({ s: 2, varS: (66 - 18) / 18 });
    const mk = mannKendall([0, 1, 2, 3, 4], [1, 2, 3, 4, 5], { hamedRao: false });
    expect(mk.tau).toBe(1);
    expect(mk.z).toBeCloseTo(9 / Math.sqrt(50 / 3), 12);
    expect(mk.p).toBeCloseTo(0.027486, 5);
  });
  it("rejects i.i.d. noise at about the nominal 5% rate, with and without the correction", () => {
    const rng = createRng("mk-null");
    let plain = 0;
    let hr = 0;
    const runs = 600;
    for (let r = 0; r < runs; r++) {
      const y = normals(rng, 60);
      if (mannKendall(idx(60), y, { hamedRao: false }).p < 0.05) plain++;
      if (mannKendall(idx(60), y).p < 0.05) hr++;
    }
    expect(plain / runs).toBeGreaterThan(0.025);
    expect(plain / runs).toBeLessThan(0.075);
    expect(hr / runs).toBeLessThan(0.075);
  });
  it("Hamed–Rao's factor matches theory for AR(1) ranks and cuts false alarms on autocorrelated noise", () => {
    // For AR(1) with φ = 0.6 the rank autocorrelations are (6/π)·asin(φ^k / 2) = 0.58, 0.35,
    // 0.21, 0.12, …, so n/n* ≈ 1 + 2·Σ ≈ 3.8 in the limit; sample autocorrelations are biased
    // low, so a few hundred values land nearer 3. Independent noise stays near 1.
    const rngF = createRng("hr-factor");
    let f = 0;
    let f0 = 0;
    for (let r = 0; r < 20; r++) {
      f += hamedRaoFactor(idx(400), ar1(rngF, 400, 0.6), 0) / 20;
      f0 += hamedRaoFactor(idx(400), normals(rngF, 400), 0) / 20;
    }
    expect(f).toBeGreaterThan(2.5);
    expect(f).toBeLessThan(4.3);
    expect(f0).toBeLessThan(1.3);
    const rng = createRng("mk-ar1");
    let plain = 0;
    let hr = 0;
    const runs = 300;
    for (let r = 0; r < runs; r++) {
      const y = ar1(rng, 200, 0.6);
      if (mannKendall(idx(200), y, { hamedRao: false }).p < 0.05) plain++;
      if (mannKendall(idx(200), y).p < 0.05) hr++;
    }
    expect(plain / runs).toBeGreaterThan(0.25); // independence is badly wrong here
    expect(hr / runs).toBeLessThan(0.6 * (plain / runs));
  });
  it("Sen's interval covers the true slope at about its level", () => {
    const rng = createRng("sen-cover");
    let cover = 0;
    const runs = 300;
    for (let r = 0; r < runs; r++) {
      const t = idx(40);
      const y = t.map((v) => 0.1 * v + rng.normal());
      const fit = theilSen(t, y);
      const mk = mannKendall(t, y, { hamedRao: false, slope: fit.slope });
      const ci = senInterval(fit.slopes, mk.varS, 0.95);
      if (ci.low <= 0.1 && 0.1 <= ci.high) cover++;
    }
    expect(cover / runs).toBeGreaterThan(0.91);
    expect(cover / runs).toBeLessThan(0.99);
  });
});

describe("Spearman and effective sample size", () => {
  it("matches the textbook formula without ties and handles ties", () => {
    expect(spearman([1, 2, 3, 4, 5], [2, 1, 4, 3, 5])).toBeCloseTo(0.8, 12);
    expect(spearman([1, 2, 3, 4], [10, 10, 20, 30])).toBeCloseTo(0.9486832981, 9);
    expect(spearman([1, 2, 3], [5, 5, 5])).toBeNaN();
  });
  it("is invariant to monotone transforms of either variable", () => {
    const rng = createRng("spearman-inv");
    for (let r = 0; r < 50; r++) {
      const x = normals(rng, 30);
      const y = x.map((v) => v + rng.normal());
      const base = spearman(x, y);
      expect(spearman(x.map(Math.exp), y.map((v) => v * v * v))).toBeCloseTo(base, 12);
      expect(spearman(x.map((v) => -v), y)).toBeCloseTo(-base, 12);
    }
  });
  it("its p-value is calibrated on independent pairs", () => {
    const rng = createRng("spearman-null");
    let rej = 0;
    const runs = 1000;
    for (let r = 0; r < runs; r++) {
      const x = normals(rng, 40);
      const y = normals(rng, 40);
      if (correlationP(spearman(x, y), 40) < 0.05) rej++;
    }
    expect(rej / runs).toBeGreaterThan(0.03);
    expect(rej / runs).toBeLessThan(0.07);
  });
  it("effective n shrinks for two autocorrelated series", () => {
    expect(effectiveN(100, 0.5, 0.5)).toBeCloseTo(60, 12);
    expect(effectiveN(100, 0.5, -0.5)).toBe(100);
    expect(effectiveN(100, 0, 0.9)).toBe(100);
  });
});

describe("Benjamini–Hochberg", () => {
  it("matches a hand example", () => {
    expect(Array.from(benjaminiHochberg([0.01, 0.04, 0.03, 0.005]))).toEqual([0.02, 0.04, 0.04, 0.02]);
    expect(Array.from(benjaminiHochberg([NaN, 0.5]))).toEqual([1, 1]);
  });
  it("q-values are at least p and monotone in p", () => {
    const rng = createRng("bh");
    for (let r = 0; r < 100; r++) {
      const m = 1 + rng.int(30);
      const p = Float64Array.from({ length: m }, () => (rng.next() < 0.3 ? rng.next() * 0.01 : rng.next()));
      const q = benjaminiHochberg(p);
      for (let i = 0; i < m; i++) {
        expect(q[i]).toBeGreaterThanOrEqual(p[i]);
        expect(q[i]).toBeLessThanOrEqual(1);
        for (let j = 0; j < m; j++) if (p[i] <= p[j]) expect(q[i]).toBeLessThanOrEqual(q[j] + 1e-15);
      }
    }
  });
});

describe("week-block bootstrap", () => {
  it("groups by Monday-start weeks and reproduces from its seed", () => {
    const mon = parseIsoDate("2026-01-05"); // a Monday
    expect(weekBlocks([mon, mon + 1, mon + 7, mon + 6, mon + 8])).toEqual([[0, 1, 3], [2, 4]]);
    const days = Array.from({ length: 70 }, (_, i) => mon + i);
    const vals = days.map((_, i) => Math.sin(i));
    const mean = (items: number[]) => items.reduce((s, i) => s + vals[i], 0) / items.length;
    const a = weekBlockBootstrap(days, mean, createRng(7), { B: 200 });
    const b = weekBlockBootstrap(days, mean, createRng(7), { B: 200 });
    expect(a).toEqual(b);
    expect(a.low).toBeLessThan(a.estimate);
    expect(a.high).toBeGreaterThan(a.estimate);
  });
  it("covers the mean of i.i.d. and of autocorrelated data at about its level with 12 weeks", () => {
    expect(fewBlocksFactor(26)).toBeCloseTo(Math.sqrt(26 / 25) * (2.059538552753 / 1.959963984540054), 6);
    const rng = createRng("boot-cover");
    const days = Array.from({ length: 84 }, (_, i) => parseIsoDate("2026-01-05") + i);
    const blocks = weekBlocks(days);
    for (const phi of [0, 0.5]) {
      let cover = 0;
      const runs = 300;
      for (let r = 0; r < runs; r++) {
        const v = phi ? ar1(rng, 84, phi) : normals(rng, 84);
        const st = (items: number[]) => items.reduce((s, i) => s + v[i], 0) / items.length;
        const reps = blockReplicates(blocks, st, 300, rng);
        const ci = widenedInterval(st(days.map((_, i) => i)), reps, blocks.length, 0.95);
        if (ci.low <= 0 && 0 <= ci.high) cover++;
      }
      expect(cover / runs, `phi ${phi}`).toBeGreaterThan(0.9);
      expect(cover / runs, `phi ${phi}`).toBeLessThan(0.99);
    }
  });
});

describe("Bayesian change points", () => {
  it("finds a planted step with its start inside the interval", () => {
    const rng = createRng("cp-step");
    const y = normals(rng, 160).map((v, i) => v + (i >= 90 ? 2 : 0));
    const post = changePosterior(y);
    const found = extractChanges(post.startProb, { maxChanges: 3 });
    expect(found.length).toBe(1);
    expect(found[0].probability).toBeGreaterThan(0.9);
    expect(found[0].low).toBeLessThanOrEqual(90);
    expect(found[0].high).toBeGreaterThanOrEqual(90);
    expect(Math.abs(found[0].index - 90)).toBeLessThanOrEqual(3);
  });
  it("start probabilities are probabilities and sum to the expected number of changes", () => {
    const rng = createRng("cp-sum");
    const y = normals(rng, 120).map((v, i) => v + (i >= 40 ? 3 : 0) - (i >= 80 ? 3 : 0));
    const { startProb } = changePosterior(y);
    let total = 0;
    for (const p of startProb) {
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(1);
      total += p;
    }
    expect(total).toBeGreaterThan(1.8);
    expect(total).toBeLessThan(2.5);
    expect(extractChanges(startProb).map((c) => c.index)).toEqual([40, 80]);
  });
  it("rarely reports a change in pure noise", () => {
    const rng = createRng("cp-null");
    let alarms = 0;
    const runs = 60;
    for (let r = 0; r < runs; r++) {
      const { startProb } = changePosterior(normals(rng, 180));
      if (extractChanges(startProb).length) alarms++;
    }
    expect(alarms / runs).toBeLessThan(0.1);
  });
});

describe("Gower distance, conformal intervals, decomposition, regression, shapes", () => {
  it("Gower by hand, with a missing feature", () => {
    const f = [{ kind: "numeric" as const, range: 10 }, { kind: "categorical" as const }, { kind: "numeric" as const, range: 4 }];
    expect(gowerDistance([0, 1, 1], [5, 2, 3], f)).toBeCloseTo((0.5 + 1 + 0.5) / 3, 12);
    expect(gowerDistance([0, 1, NaN], [5, 1, 3], f)).toBeCloseTo(0.25, 12);
    expect(gowerDistance([0, 1, 0], [50, 1, 0], f)).toBeCloseTo(1 / 3, 12); // capped at 1 per feature
    expect(gowerDistance([NaN, NaN, NaN], [1, 1, 1], f)).toBeNaN();
    expect(gowerOverlap([0, NaN, 1], [1, 1, 1], f)).toBeCloseTo(2 / 3, 12);
  });
  it("conformal quantile by hand and coverage on exchangeable data", () => {
    expect(conformalQuantile(Array.from({ length: 19 }, (_, i) => i + 1), 0.1)).toBe(18);
    expect(conformalQuantile([1, 2, 3], 0.1)).toBe(Infinity);
    const rng = createRng("conformal");
    let inside = 0;
    const runs = 2000;
    for (let r = 0; r < runs; r++) {
      const cal = normals(rng, 30);
      const o = conformalOffsets(cal, 0.8);
      const y = rng.normal();
      if (y >= o.low && y <= o.high) inside++;
    }
    expect(inside / runs).toBeGreaterThan(0.76);
    expect(inside / runs).toBeLessThan(0.86);
  });
  it("Kitagawa splits a change exactly into mix and within parts", () => {
    const k = kitagawa(
      [{ key: "a", n: 5, sum: 50 }, { key: "b", n: 2, sum: 40 }],
      [{ key: "a", n: 4, sum: 48 }, { key: "b", n: 3, sum: 63 }],
    );
    expect(k.total).toBeCloseTo(3, 12);
    expect(k.mix).toBeCloseTo(9.5 / 7, 12);
    expect(k.within).toBeCloseTo(23 / 14, 12);
    expect(k.mix + k.within).toBeCloseTo(k.total, 12);
    const gone = kitagawa([{ key: "a", n: 2, sum: 10 }, { key: "b", n: 2, sum: 30 }], [{ key: "a", n: 3, sum: 18 }]);
    expect(gone.mix + gone.within).toBeCloseTo(gone.total, 12);
  });
  it("isotonic regression, OLS and ridge", () => {
    expect(Array.from(isotonicIncreasing([1, 3, 2, 4], [1, 1, 1, 1]))).toEqual([1, 2.5, 2.5, 4]);
    expect(Array.from(isotonicIncreasing([3, 1], [1, 3]))).toEqual([1.5, 1.5]);
    expect(olsSlope([0, 1, 2, 3], [1, 3, 5, 7])).toBeCloseTo(2, 12);
    const X = Array.from({ length: 30 }, (_, i) => [i, (i * 7) % 5, 4]);
    const y = X.map(([a, b]) => 2 + 0.5 * a - 3 * b);
    const m = fitRidge(X, y, 0);
    expect(predictRidge(m, [10, 2, 4])).toBeCloseTo(2 + 5 - 6, 8);
  });
  it("gap filling, z-normalisation and banded DTW", () => {
    expect(Array.from(fillGaps([NaN, 1, NaN, 3, NaN]))).toEqual([1, 1, 2, 3, 3]);
    const z = zNormalize([1, 2, 3]);
    expect(z[0]).toBeCloseTo(-Math.sqrt(1.5), 12);
    expect(Array.from(zNormalize([4, 4, 4]))).toEqual([0, 0, 0]);
    const a = [0, 0, 1, 2, 1, 0, 0];
    const b = [0, 1, 2, 1, 0, 0, 0];
    expect(dtwBand(a, a, 1)).toBe(0);
    expect(dtwBand(a, b, 1)).toBeLessThan(rmsDistance(a, b));
    expect(dtwBand(a, b, 0)).toBeCloseTo(rmsDistance(a, b), 12);
  });
});
