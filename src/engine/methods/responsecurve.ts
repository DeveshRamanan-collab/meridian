/**
 * response_curve (PLAN.md 19.10, A54): the outcome across the observed range of a driver, drawn
 * only where there are observations, in two forms. The bands: the driver is cut into equal-count
 * bins; each point is the bin's median driver value and mean outcome, with a week-block bootstrap
 * interval (bin edges fixed, whole weeks resampled, widened for few weeks). The curve: a local
 * linear regression from the lowest to the highest driver value seen and no further, with an 80%
 * prediction band for a single day from week-fold conformal residuals, an optional monotone
 * constraint, and the observed values for a density rug (`stats/loess.ts`, NOTES N15).
 *
 * Shape, tested on the bin means with their bootstrap standard errors:
 *   flat         the bins do not differ (heterogeneity chi-square, p ≥ 0.05);
 *   monotone     a weighted isotonic fit up (or down) is not rejected (its weighted residual
 *                sum of squares against chi-square with k − 2 degrees of freedom, p ≥ 0.05);
 *                it is a "threshold" when one step carries at least 60% of the fitted rise;
 *   u_shaped     neither: the curve turns (a U or an inverted U).
 */
import type { ResponseCurveResult } from "../../contracts/engine";
import { median } from "../../util/num";
import { createRng, hash32 } from "../../util/random";
import { isoDate } from "../../util/tz";
import { checkParams, engineError, int, oneOf, rd, stableJson, str, type EngineData } from "../data";
import { formatValue, lowerFirst } from "../format";
import { fewBlocksFactor, percentileInterval, weekBlocks } from "../stats/bootstrap";
import { smoothCurve } from "../stats/loess";
import { isotonicIncreasing, weightedRss } from "../stats/regression";
import { chiSquareSf } from "../stats/special";
import type { MethodDef } from "./common";

const B = 500;
const THRESHOLD_SHARE = 0.6;
const CURVE_LEVEL = 0.8;
/** Week folds for the curve's cross-validated residuals. */
const CURVE_FOLDS = 5;

export function classifyShape(ys: number[], ses: number[]): ResponseCurveResult["shape"] {
  const k = ys.length;
  if (k < 2) return "flat";
  const w = ses.map((s) => 1 / Math.max(1e-12, s * s));
  const wsum = w.reduce((s, x) => s + x, 0);
  const mean = ys.reduce((s, y, i) => s + w[i] * y, 0) / wsum;
  const q = ys.reduce((s, y, i) => s + w[i] * (y - mean) * (y - mean), 0);
  if (chiSquareSf(q, k - 1) >= 0.05) return "flat";
  const up = isotonicIncreasing(ys, w);
  const downNeg = isotonicIncreasing(ys.map((y) => -y), w);
  const down = downNeg.map((v) => -v);
  const rssUp = weightedRss(ys, up, w);
  const rssDown = weightedRss(ys, down, w);
  const fit = rssUp <= rssDown ? up : down;
  const rss = Math.min(rssUp, rssDown);
  if (chiSquareSf(rss, Math.max(1, k - 2)) < 0.05 && k >= 3) return "u_shaped";
  const rise = Math.abs(fit[k - 1] - fit[0]);
  let biggest = 0;
  for (let i = 1; i < k; i++) biggest = Math.max(biggest, Math.abs(fit[i] - fit[i - 1]));
  if (k >= 3 && rise > 0 && biggest >= THRESHOLD_SHARE * rise) return "threshold";
  return rssUp <= rssDown ? "monotone_up" : "monotone_down";
}

export const responseCurve: MethodDef<ResponseCurveResult> = {
  version: "response-curve@2",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("response_curve", raw, ["x", "y", "bins", "monotone", "from", "to"]);
    step("Reading the day table");
    const x = d.need(str(p, "x", "sleep.asleep"), "x");
    const y = d.need(str(p, "y", "log.fog"), "y");
    const nb = int(p, "bins", 5, 2, 12);
    const monotone = oneOf(p, "monotone", ["none", "up", "down"] as const, "none");
    const [a, b] = d.window(p);
    const sx = d.series(x);
    const sy = d.series(y);
    const days: number[] = [];
    const xs: number[] = [];
    const ys: number[] = [];
    for (let day = a; day <= b; day++) {
      const u = sx(day);
      const v = sy(day);
      if (Number.isFinite(u) && Number.isFinite(v)) {
        days.push(day);
        xs.push(u);
        ys.push(v);
      }
    }
    const n = xs.length;
    if (n < 3 * nb) throw engineError("not_found", `Only ${n} days between ${isoDate(a)} and ${isoDate(b)} have both values; ${nb} bins need at least ${3 * nb}.`);
    step("Binning the driver");
    const order = xs.map((_, i) => i).sort((i, j) => xs[i] - xs[j] || i - j);
    // equal-count bins, with ties kept in one bin (edges move to the end of a run of equal x)
    const binOf = new Int32Array(n);
    const edges: number[] = [0];
    for (let k = 1; k < nb; k++) {
      let e = Math.floor((k * n) / nb);
      while (e < n && e > 0 && xs[order[e]] === xs[order[e - 1]]) e++;
      if (e > edges[edges.length - 1] && e < n) edges.push(e);
    }
    edges.push(n);
    for (let k = 0; k + 1 < edges.length; k++) for (let j = edges[k]; j < edges[k + 1]; j++) binOf[order[j]] = k;
    const bins = edges.length - 1;
    const binMeans = (items: number[]): number[] => {
      const s = new Float64Array(bins);
      const c = new Float64Array(bins);
      for (const i of items) {
        s[binOf[i]] += ys[i];
        c[binOf[i]]++;
      }
      return Array.from(s, (v, k) => (c[k] ? v / c[k] : NaN));
    };
    const all = xs.map((_, i) => i);
    const est = binMeans(all);
    const blocks = weekBlocks(days);
    const rng = createRng(hash32(`response_curve|${stableJson(p)}|${x}|${y}|${a}|${b}`));
    const reps: number[][] = Array.from({ length: bins }, () => []);
    for (let r = 0; r < B; r++) {
      const items: number[] = [];
      for (let k = 0; k < blocks.length; k++) items.push(...blocks[rng.int(blocks.length)]);
      const m = binMeans(items);
      for (let k = 0; k < bins; k++) if (Number.isFinite(m[k])) reps[k].push(m[k]);
    }
    step("Classifying the shape");
    const f = fewBlocksFactor(blocks.length);
    const points: ResponseCurveResult["points"] = [];
    const ses: number[] = [];
    for (let k = 0; k < bins; k++) {
      const idx = order.slice(edges[k], edges[k + 1]);
      const sorted = Float64Array.from(reps[k]).sort();
      const pi = percentileInterval(sorted);
      const e = est[k];
      const mu = reps[k].reduce((s, v) => s + v, 0) / Math.max(1, reps[k].length);
      const sd = Math.sqrt(reps[k].reduce((s, v) => s + (v - mu) * (v - mu), 0) / Math.max(1, reps[k].length - 1));
      ses.push((sd || 1e-6) * f);
      points.push({
        x: rd(median(idx.map((i) => xs[i])), 3),
        y: rd(e, 3),
        low: rd(e - Math.max(0, e - (Number.isFinite(pi.low) ? pi.low : e)) * f, 3),
        high: rd(e + Math.max(0, (Number.isFinite(pi.high) ? pi.high : e) - e) * f, 3),
        n: idx.length,
      });
    }
    const shape = classifyShape(points.map((q) => q.y), ses);
    step("Smoothing the curve");
    const sc = smoothCurve(xs, ys, days.map((day) => Math.floor((day - days[0]!) / 7) % CURVE_FOLDS), { level: CURVE_LEVEL, monotone: monotone === "none" ? null : monotone });
    const curve = sc ? sc.points.map((q) => ({ x: rd(q.x, 3), y: rd(q.y, 3), low: rd(q.low, 3), high: rd(q.high, 3) })) : [];
    const min = Math.min(...xs);
    const max = Math.max(...xs);
    const rug = sc ? sc.rug : [];
    const result: ResponseCurveResult = { x, y, points, shape, maturity: "association", curve, range: { min: rd(min, 3), max: rd(max, 3) }, rug, level: CURVE_LEVEL, monotone };
    const first = points[0];
    const last = points[points.length - 1];
    const ux = d.unit(x);
    const uy = d.unit(y);
    const words: Record<ResponseCurveResult["shape"], string> = {
      flat: "showed no clear pattern",
      monotone_up: "rose steadily",
      monotone_down: "fell steadily",
      threshold: "changed mostly in one step",
      u_shaped: "turned rather than moving one way",
    };
    const summary =
      `${d.label(y)} averaged ${formatValue(y, uy, first.y)} in the lowest band of ${lowerFirst(d.label(x))} (around ${formatValue(x, ux, first.x)}) and ${formatValue(y, uy, last.y)} in the highest (around ${formatValue(x, ux, last.x)}); ` +
      `across ${bins} bands it ${words[shape]} (${n} days). ` +
      `The curve covers ${lowerFirst(d.label(x))} from ${formatValue(x, ux, min)} to ${formatValue(x, ux, max)}, where your days are, and stops there; its shaded band is an 80% range for a single day.`;
    return { result, summary, days: n };
  },
};
