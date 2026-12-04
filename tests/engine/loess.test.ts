/**
 * The smooth response curve (src/engine/stats/loess.ts, PLAN.md 19.10, NOTES N15): it stops at the
 * observed range, its 80% band holds for new days, it can be held monotone, and its rug counts
 * every observation. Synthetic draws only.
 */
import { describe, expect, it } from "vitest";
import { createRng, type Rng } from "@/util/random";
import { CURVE_MIN_DAYS, localLinear, nearestWindow, smoothCurve, type SmoothCurve } from "@/engine/stats/loess";

/** n days of x uniform on [lo, hi] with y = f(x) + sd(x)·noise, and week folds of 5. */
function draw(rng: Rng, n: number, f: (x: number) => number, sd: (x: number) => number, lo = 0, hi = 10) {
  const xs: number[] = [];
  const ys: number[] = [];
  const fold: number[] = [];
  for (let i = 0; i < n; i++) {
    const x = lo + (hi - lo) * rng.next();
    xs.push(x);
    ys.push(f(x) + sd(x) * rng.normal());
    fold.push(Math.floor(i / 7) % 5);
  }
  return { xs, ys, fold };
}

/** The curve's value and band at x, by straight lines between its points. */
function at(c: SmoothCurve, x: number): { y: number; low: number; high: number } {
  const p = c.points;
  let i = 1;
  while (i < p.length - 1 && p[i]!.x < x) i++;
  const a = p[i - 1]!;
  const b = p[i]!;
  const t = b.x === a.x ? 0 : Math.min(1, Math.max(0, (x - a.x) / (b.x - a.x)));
  return { y: a.y + t * (b.y - a.y), low: a.low + t * (b.low - a.low), high: a.high + t * (b.high - a.high) };
}

describe("smooth response curve", () => {
  it("draws nothing with fewer than 20 days", () => {
    const { xs, ys, fold } = draw(createRng(1), CURVE_MIN_DAYS - 1, (x) => x, () => 1);
    expect(smoothCurve(xs, ys, fold)).toBeNull();
    const more = draw(createRng(1), CURVE_MIN_DAYS, (x) => x, () => 1);
    expect(smoothCurve(more.xs, more.ys, more.fold)).not.toBeNull();
  });

  it("starts at the lowest observed value, stops at the highest, and goes nowhere outside", () => {
    const { xs, ys, fold } = draw(createRng(2), 120, (x) => Math.sin(x / 2), () => 0.3, 21.5, 26.25);
    const c = smoothCurve(xs, ys, fold)!;
    const min = Math.min(...xs);
    const max = Math.max(...xs);
    expect(c.range).toEqual({ min, max });
    expect(c.points[0]!.x).toBe(min);
    expect(c.points.at(-1)!.x).toBe(max);
    expect(c.points).toHaveLength(41);
    for (let i = 1; i < c.points.length; i++) expect(c.points[i]!.x).toBeGreaterThan(c.points[i - 1]!.x);
    for (const p of c.points) {
      expect(p.low).toBeLessThanOrEqual(p.y);
      expect(p.high).toBeGreaterThanOrEqual(p.y);
    }
  });

  it("follows a smooth curve through the noise", () => {
    const f = (x: number) => 2 + Math.sin(x / 1.5);
    const { xs, ys, fold } = draw(createRng(3), 300, f, () => 0.4);
    const c = smoothCurve(xs, ys, fold)!;
    // away from the ends, where a local line bends least
    const inner = c.points.filter((p) => p.x > 1 && p.x < 9);
    const worst = Math.max(...inner.map((p) => Math.abs(p.y - f(p.x))));
    expect(worst).toBeLessThan(0.2);
  });

  it("puts about 80% of new days inside its band, and widens it where days vary more", () => {
    const rng = createRng(4);
    const f = (x: number) => 0.5 * x;
    const sd = (x: number) => 0.3 + 0.15 * x;
    const { xs, ys, fold } = draw(rng, 400, f, sd);
    const c = smoothCurve(xs, ys, fold)!;
    expect(c.level).toBe(0.8);
    expect(c.exact).toBe(true);
    const fresh = draw(rng.fork("fresh"), 4000, f, sd);
    let inside = 0;
    for (let i = 0; i < fresh.xs.length; i++) {
      const b = at(c, fresh.xs[i]!);
      if (fresh.ys[i]! >= b.low && fresh.ys[i]! <= b.high) inside++;
    }
    const coverage = inside / fresh.xs.length;
    expect(coverage).toBeGreaterThan(0.74);
    expect(coverage).toBeLessThan(0.86);
    const width = (x: number) => at(c, x).high - at(c, x).low;
    expect(width(9)).toBeGreaterThan(2 * width(1));
  });

  it("holds the curve rising or falling when asked", () => {
    // a dip in the middle that a free curve follows
    const f = (x: number) => x / 3 + (Math.abs(x - 5) < 1 ? -1 : 0);
    const { xs, ys, fold } = draw(createRng(5), 200, f, () => 0.2);
    const free = smoothCurve(xs, ys, fold)!;
    const falls = free.points.some((p, i) => i > 0 && p.y < free.points[i - 1]!.y - 1e-9);
    expect(falls).toBe(true);
    const up = smoothCurve(xs, ys, fold, { monotone: "up" })!;
    for (let i = 1; i < up.points.length; i++) expect(up.points[i]!.y).toBeGreaterThanOrEqual(up.points[i - 1]!.y - 1e-9);
    const neg = smoothCurve(xs, ys.map((y) => -y), fold, { monotone: "down" })!;
    for (let i = 0; i < up.points.length; i++) expect(neg.points[i]!.y).toBeCloseTo(-up.points[i]!.y, 9);
  });

  it("counts every observation once in the rug, at the nearest tenth, in order", () => {
    const { xs, ys, fold } = draw(createRng(6), 80, (x) => x, () => 1, 0, 3);
    const c = smoothCurve(xs, ys, fold)!;
    expect(c.rug.reduce((s, r) => s + r.n, 0)).toBe(80);
    for (let i = 1; i < c.rug.length; i++) expect(c.rug[i]!.x).toBeGreaterThan(c.rug[i - 1]!.x);
    for (const r of c.rug) expect(Math.round(r.x * 10) / 10).toBe(r.x);
    expect(c.rug.find((r) => r.x === Math.round(xs[0]! * 10) / 10)!.n).toBeGreaterThanOrEqual(1);
  });

  it("is a single point when every day has the same value, and the same curve every time", () => {
    const xs = Array.from({ length: 30 }, () => 7);
    const ys = Array.from({ length: 30 }, (_, i) => i % 5);
    const fold = xs.map((_, i) => Math.floor(i / 7) % 5);
    const c = smoothCurve(xs, ys, fold)!;
    expect(c.points).toHaveLength(1);
    expect(c.points[0]).toMatchObject({ x: 7, y: 2 });
    expect(c.range).toEqual({ min: 7, max: 7 });
    const d = draw(createRng(7), 60, (x) => x * x, () => 1);
    expect(smoothCurve(d.xs, d.ys, d.fold)).toEqual(smoothCurve(d.xs, d.ys, d.fold));
  });

  it("fits a straight line exactly, and picks the nearest neighbours", () => {
    const X = Float64Array.from({ length: 30 }, (_, i) => i);
    const Y = Float64Array.from(X, (x) => 3 - 2 * x);
    for (const x0 of [0, 4.5, 29, 12.2]) expect(localLinear(X, Y, x0, 10)).toBeCloseTo(3 - 2 * x0, 9);
    expect(nearestWindow(X, 0, 5)).toEqual([0, 5]);
    expect(nearestWindow(X, 29, 5)).toEqual([25, 30]);
    expect(nearestWindow(X, 10.4, 3)).toEqual([9, 12]);
    expect(nearestWindow(X, 10, 100)).toEqual([0, 30]);
    // ties with the farthest value come in too
    const T = Float64Array.from([1, 2, 2, 2, 3, 5]);
    expect(nearestWindow(T, 1, 2)).toEqual([0, 4]);
    expect(nearestWindow(T, 2, 1)).toEqual([1, 4]);
  });
});
