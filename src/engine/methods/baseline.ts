/**
 * baseline (PLAN.md 19.1, A85): "your normal" for a metric — the median and a robust spread
 * (1.4826 × MAD) of the daily values in the window ending on `to`, and the personal
 * meaningful-change threshold, the larger of half a spread and the metric's floor.
 */
import type { BaselineResult } from "../../contracts/engine";
import { isoDate } from "../../util/tz";
import { CHANGE_FLOORS, checkParams, engineError, optDay, rd, str, type EngineData } from "../data";
import { formatAmount, formatValue, lowerFirst } from "../format";
import { robustSummary } from "../stats/robust";
import type { MethodDef } from "./common";

export const baseline: MethodDef<BaselineResult> = {
  version: "baseline-robust@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("baseline", raw, ["metric", "to", "days"]);
    step("Reading the day table");
    const metric = d.need(str(p, "metric", "hr.resting"), "metric");
    const days = p.days === undefined ? d.baselineDays : p.days;
    if (days !== 28 && days !== 60 && days !== 90) throw engineError("invalid_query", "Parameter days must be 28, 60 or 90.");
    const toReq = optDay(p, "to");
    const to = Math.min(toReq ?? d.lastDay, d.lastDay);
    if (to < d.firstDay) throw engineError("not_found", `No data on or before ${isoDate(toReq!)}.`);
    const from = Math.max(d.firstDay, to - days + 1);
    const { values } = d.values(metric, from, to);
    step("Computing the median and spread");
    if (values.length < 3) {
      throw engineError("not_found", `Only ${values.length} day${values.length === 1 ? "" : "s"} with ${lowerFirst(d.label(metric))} between ${isoDate(from)} and ${isoDate(to)}; a baseline needs at least 3.`);
    }
    const s = robustSummary(values);
    const unit = d.unit(metric);
    const floor = CHANGE_FLOORS[metric] ?? 0;
    const half = 0.5 * s.spread;
    const threshold = Math.max(half, floor);
    const f = (v: number) => formatValue(metric, unit, v);
    const a = (v: number) => formatAmount(metric, unit, v);
    const spreadWords = s.spreadRule === "mad" ? "1.4826 × the median absolute deviation" : "1.2533 × the mean absolute deviation, because most values are identical";
    const rule =
      `Spread is ${spreadWords}. A value counts as a meaningful change when it is at least ${a(threshold)} from ${f(s.median)}: ` +
      `the larger of half a spread (${a(half)}) and the floor for this metric (${floor ? a(floor) : "none"}).`;
    const result: BaselineResult = {
      metric,
      unit,
      window: { from: isoDate(from), to: isoDate(to) },
      days: s.n,
      median: rd(s.median, 3),
      spread: rd(s.spread, 3),
      low: rd(s.median - s.spread, 3),
      high: rd(s.median + s.spread, 3),
      threshold: rd(threshold, 3),
      rule,
    };
    const summary =
      `Your usual ${lowerFirst(d.label(metric))} over the ${days} days to ${isoDate(to)} is ${f(s.median)}, ` +
      `typically between ${f(s.median - s.spread)} and ${f(s.median + s.spread)} (${s.n} days with a value).`;
    return { result, summary, days: s.n };
  },
};
