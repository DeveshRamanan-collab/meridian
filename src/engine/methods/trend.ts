/**
 * trend (PLAN.md 19.2): Theil–Sen slope of the daily values against the date, with Sen's
 * rank-based interval, and the Mann–Kendall test. Both use the Hamed–Rao variance, so
 * autocorrelated days widen the interval and weaken the test the same way.
 */
import type { TrendResult } from "../../contracts/engine";
import { isoDate } from "../../util/tz";
import { checkParams, engineError, rd, str, type EngineData } from "../data";
import { formatAmount, formatDelta, lowerFirst, pText } from "../format";
import { mannKendall, senInterval, theilSen } from "../stats/trend";
import type { MethodDef } from "./common";

export const trend: MethodDef<TrendResult> = {
  version: "trend-theilsen-mk-hr@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("trend", raw, ["metric", "from", "to"]);
    step("Reading the day table");
    const metric = d.need(str(p, "metric", "weight"), "metric");
    const [a, b] = d.window(p);
    const { days, values } = d.values(metric, a, b);
    const n = values.length;
    if (n < 4) throw engineError("not_found", `Only ${n} day${n === 1 ? "" : "s"} with ${lowerFirst(d.label(metric))} between ${isoDate(a)} and ${isoDate(b)}; a trend needs at least 4.`);
    step("Fitting the Theil–Sen slope");
    const t = days.map((x) => x - a);
    const fit = theilSen(t, values);
    step("Testing for a monotone trend");
    const mk = mannKendall(t, values, { slope: fit.slope });
    const ci = senInterval(fit.slopes, mk.varCorrected, 0.95);
    const unit = d.unit(metric);
    const result: TrendResult = {
      metric,
      unit,
      from: isoDate(days[0]),
      to: isoDate(days[n - 1]),
      days: n,
      slopePerWeek: { estimate: rd(fit.slope * 7, 4), low: rd(ci.low * 7, 4), high: rd(ci.high * 7, 4), level: 0.95 },
      mannKendall: { tau: rd(mk.tau, 4), p: rd(mk.p, 6) },
      method:
        `Theil–Sen slope with Sen's rank interval; Mann–Kendall test with the Hamed–Rao correction for autocorrelation ` +
        `(variance × ${mk.correction.toFixed(2)})`,
    };
    const label = d.label(metric);
    const span = `the ${n} days with a value from ${result.from} to ${result.to}`;
    const summary =
      mk.p < 0.05
        ? `${label} ${fit.slope > 0 ? "rose" : "fell"} by about ${formatAmount(metric, unit, fit.slope * 7)} a week over ${span} (Mann–Kendall ${pText(mk.p)}, allowing for day-to-day dependence).`
        : `${label} showed no clear trend over ${span} (slope ${formatDelta(metric, unit, fit.slope * 7)} a week, ${pText(mk.p)}).`;
    return { result, summary, days: n };
  },
};
