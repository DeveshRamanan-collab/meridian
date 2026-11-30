/**
 * changepoints (PLAN.md 19.3, A43): lasting shifts in a metric's level, each with a posterior
 * probability, a 95% credible interval for when it started, and the medians either side.
 *
 * The values are centred on their median and scaled by the day-to-day noise σ (from successive
 * differences). Positive autocorrelation makes a run of days look like a shift, so σ is
 * inflated to the long-run scale σ_d·√(1+φ)/(1−φ), with φ the lag-1 autocorrelation of the
 * values around a 15-day running median. Standardised values are capped at ±4 so a single
 * strange day cannot open a segment. See stats/changepoint.ts for the model.
 */
import type { ChangepointsResult } from "../../contracts/engine";
import type { IsoDate } from "../../contracts/types";
import { median } from "../../util/num";
import { isoDate } from "../../util/tz";
import { checkParams, int, rd, str, type EngineData } from "../data";
import { formatAmount, formatValue, lowerFirst, num } from "../format";
import { changePosterior, DEFAULT_CHANGE_MODEL, extractChanges } from "../stats/changepoint";
import { diffNoise, lag1, runningMedian, safeScale } from "../stats/robust";
import type { MethodDef } from "./common";

/** A change point with its credible interval (an addition to the contract's shape). */
export interface ChangepointWithInterval {
  date: IsoDate;
  probability: number;
  before: number;
  after: number;
  delta: number;
  /** 95% credible interval for the first day of the new level. */
  interval: { from: IsoDate; to: IsoDate; level: number };
}

export interface ChangepointsResultWithIntervals extends ChangepointsResult {
  changepoints: ChangepointWithInterval[];
}

export const MIN_PROBABILITY = 0.5;

export const changepoints: MethodDef<ChangepointsResultWithIntervals> = {
  version: "changepoints-bocpd@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("changepoints", raw, ["metric", "maxChanges", "from", "to"]);
    step("Reading the day table");
    const metric = d.need(str(p, "metric", "hr.resting"), "metric");
    const maxChanges = int(p, "maxChanges", 3, 1, 10);
    const [a, b] = d.window(p);
    const { days, values } = d.values(metric, a, b);
    const n = values.length;
    const unit = d.unit(metric);
    const model = DEFAULT_CHANGE_MODEL;
    step("Estimating the day-to-day noise");
    let sd = diffNoise(values);
    if (!(sd > 0)) sd = safeScale(values);
    const resid = Float64Array.from(values);
    const rm = runningMedian(values, 15);
    for (let i = 0; i < n; i++) resid[i] -= rm[i];
    const phi = Math.min(0.7, Math.max(0, lag1(resid)));
    const sigma = (sd * Math.sqrt(1 + phi)) / (1 - phi);
    const centre = median(values);
    const methodWords =
      `Bayesian change points (online run-length recursion with a backward pass) on daily values; ` +
      `noise ${formatAmount(metric, unit, sd)} from day-to-day differences, widened for autocorrelation ${num(phi, 2)}; ` +
      `expected segment ${Math.round(1 / model.hazard)} days, segments of at least ${model.minLen} days; ` +
      `a change is reported when its posterior probability is at least ${MIN_PROBABILITY}`;

    step("Computing the probability of a new level on each day");
    const y = new Float64Array(n);
    for (let i = 0; i < n; i++) y[i] = Math.max(-4, Math.min(4, (values[i] - centre) / sigma));
    const found = n >= 2 * model.minLen ? extractChanges(changePosterior(y, model).startProb, { halfWidth: 10, minProb: MIN_PROBABILITY, maxChanges }) : [];

    step("Summarising the segments");
    const bounds = [0, ...found.map((c) => c.index), n];
    const segMedian = (s: number, e: number) => median(values.slice(s, e));
    const segments: ChangepointsResult["segments"] = [];
    for (let k = 0; k + 1 < bounds.length; k++) {
      const s = bounds[k];
      const e = bounds[k + 1];
      if (e > s) segments.push({ from: isoDate(days[s]), to: isoDate(days[e - 1]), median: rd(segMedian(s, e), 3), days: e - s });
    }
    const cps: ChangepointWithInterval[] = found.map((c, k) => {
      const before = segMedian(bounds[k], c.index);
      const after = segMedian(c.index, bounds[k + 2]);
      return {
        date: isoDate(days[c.index]),
        probability: rd(c.probability, 3),
        before: rd(before, 3),
        after: rd(after, 3),
        delta: rd(after - before, 3),
        interval: { from: isoDate(days[c.low]), to: isoDate(days[c.high]), level: 0.95 },
      };
    });
    const result: ChangepointsResultWithIntervals = { metric, unit, method: methodWords, changepoints: cps, segments };
    const label = d.label(metric);
    const f = (v: number) => formatValue(metric, unit, v);
    let summary: string;
    if (n < 2 * model.minLen) {
      summary = `Only ${n} days had ${lowerFirst(label)} between ${isoDate(a)} and ${isoDate(b)}, too few to look for a lasting shift.`;
    } else if (!cps.length) {
      summary = `${label} showed no lasting shift in level from ${isoDate(days[0])} to ${isoDate(days[n - 1])} (${n} days with a value).`;
    } else {
      const top = [...cps].sort((u, v) => Math.abs(v.delta) - Math.abs(u.delta))[0];
      const when = top.interval.from === top.interval.to ? `on ${top.date}` : `around ${top.date} (most likely between ${top.interval.from} and ${top.interval.to})`;
      summary = `${label} shifted from ${f(top.before)} to ${f(top.after)} ${when}, with a probability of ${num(top.probability, 2)}${cps.length > 1 ? `, the largest of ${cps.length} shifts` : ""}.`;
    }
    return { result, summary, days: n };
  },
};
