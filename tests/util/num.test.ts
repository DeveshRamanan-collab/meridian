import { describe, expect, it } from "vitest";
import { mad, median, normCdf, normInv, quantile, ranks } from "@/util/num";
import { createRng } from "@/util/random";

describe("num", () => {
  it("median and quantiles ignore NaN", () => {
    expect(median([3, NaN, 1, 2])).toBe(2);
    expect(quantile([1, 2, 3, 4], 0.25)).toBeCloseTo(1.75);
    expect(median([])).toBeNaN();
  });
  it("mad", () => {
    expect(mad([1, 1, 2, 2, 4, 6, 9])).toBe(1);
  });
  it("ranks average ties", () => {
    expect(Array.from(ranks([10, 20, 20, NaN, 5]))).toEqual([2, 3.5, 3.5, NaN, 1]);
  });
  it("normal cdf and inverse round-trip", () => {
    expect(normCdf(1.959964)).toBeCloseTo(0.975, 6);
    for (const p of [0.001, 0.05, 0.3, 0.5, 0.9, 0.999]) expect(normCdf(normInv(p))).toBeCloseTo(p, 6);
  });
});

describe("rng", () => {
  it("reproduces from seed and forks independently", () => {
    const a = createRng(42), b = createRng(42);
    const xs = Array.from({ length: 5 }, () => a.next());
    expect(Array.from({ length: 5 }, () => b.next())).toEqual(xs);
    expect(createRng(42).fork("x").next()).not.toBe(createRng(42).fork("y").next());
    const r = createRng("normal");
    let s = 0, s2 = 0; const n = 20000;
    for (let i = 0; i < n; i++) { const z = r.normal(); s += z; s2 += z * z; }
    expect(Math.abs(s / n)).toBeLessThan(0.03);
    expect(Math.abs(s2 / n - 1)).toBeLessThan(0.05);
  });
});
