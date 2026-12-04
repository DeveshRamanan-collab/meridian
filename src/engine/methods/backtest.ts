/**
 * backtest (PLAN.md 19.9, A20, A57): a rolling-origin backtest of a daily forecast against the
 * plan's simple baseline, the weekday median of the last 4 comparable weeks.
 *
 * The model is a ridge regression on lagged features known at the forecast origin (horizon h
 * days before the target day): the weekday median above, the 28-day median, the latest value and
 * the 7-day mean. It is refitted every week on the 180 days before that week's first origin, so
 * nothing uses future data. Each day's 80% interval is split-conformal: the 10th and 90th
 * percentile residuals (finite-sample adjusted) of the model's own out-of-sample forecasts over
 * the 8 weeks before its origin. The test covers the last `folds` weeks; 8 weeks of forecasts
 * before them calibrate the first intervals. Errors are in the metric's unit.
 */
import type { BacktestResult } from "../../contracts/engine";
import { isoDate } from "../../util/tz";
import { checkParams, engineError, int, rd, str, type EngineData } from "../data";
import { formatAmount, lowerFirst, num } from "../format";
import { ROLLING_MIN_TRAIN, rollingForecast } from "../stats/rolling";
import type { MethodDef } from "./common";

export const GATE_SKILL = 0.1;

export const backtest: MethodDef<BacktestResult> = {
  version: "backtest-ridge-conformal@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("backtest", raw, ["target", "horizonDays", "folds", "from", "to"]);
    step("Reading the day table");
    const target = d.need(str(p, "target", "sleep.onset"), "target");
    const h = int(p, "horizonDays", 1, 1, 14);
    const folds = int(p, "folds", 8, 1, 26);
    const [, end] = d.window(p, 365);
    const s = d.series(target);
    const testStart = end - folds * 7 + 1;
    if (testStart <= d.firstDay + ROLLING_MIN_TRAIN + h) throw engineError("not_found", `A ${folds}-week backtest needs at least ${ROLLING_MIN_TRAIN} days of history before ${isoDate(testStart)}.`);

    step("Forecasting each held-out day");
    const days = rollingForecast(s, { firstDay: d.firstDay, end, h, from: testStart });
    step("Scoring against the simple baseline");
    const points: BacktestResult["points"] = [];
    let ae = 0;
    let be = 0;
    let n = 0;
    let inside = 0;
    for (const x of days) {
      if (!Number.isFinite(x.low)) continue;
      if (Number.isFinite(x.actual)) {
        ae += Math.abs(x.actual - x.model);
        be += Math.abs(x.actual - x.base);
        n++;
        if (x.actual >= x.low && x.actual <= x.high) inside++;
      }
      points.push({ date: isoDate(x.day), predicted: rd(x.model, 2), low: rd(x.low, 2), high: rd(x.high, 2), actual: Number.isFinite(x.actual) ? rd(x.actual, 2) : null });
    }
    if (!n) throw engineError("not_found", `No held-out day from ${isoDate(testStart)} to ${isoDate(end)} had both a forecast and a recorded ${lowerFirst(d.label(target))}.`);
    const mae = ae / n;
    const baselineMae = be / n;
    const skill = baselineMae > 0 ? 1 - mae / baselineMae : 0;
    const unit = d.unit(target);
    const result: BacktestResult = {
      target,
      unit,
      model: "ridge regression on the weekday median, 28-day median, latest value and 7-day mean, refitted weekly, with split-conformal 80% intervals",
      baselineModel: "weekday median of the last 4 comparable weeks",
      horizonDays: h,
      folds,
      mae: rd(mae, 3),
      baselineMae: rd(baselineMae, 3),
      skill: rd(skill, 3),
      coverage80: rd(inside / n, 3),
      points,
      maturity: "forecast",
    };
    const err = (v: number) => formatAmount(target, unit, v);
    const passes = skill >= GATE_SKILL;
    const summary =
      `Over ${n} held-out days the ${h === 1 ? "next-day" : `${h}-day-ahead`} forecast of ${lowerFirst(d.label(target))} was off by ${err(mae)} on average, against ${err(baselineMae)} for the weekday median, ` +
      `a skill of ${num(skill, 2)}, so it ${passes ? "passes" : "does not pass"} the 10% gate (80% intervals held ${Math.round((100 * inside) / n)}% of days).`;
    return { result, summary, days: n };
  },
};
