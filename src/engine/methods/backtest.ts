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
import { median } from "../../util/num";
import { isoDate } from "../../util/tz";
import { checkParams, engineError, int, rd, str, type EngineData } from "../data";
import { formatAmount, lowerFirst, num } from "../format";
import { conformalOffsets } from "../stats/conformal";
import { fitRidge, predictRidge, type RidgeModel } from "../stats/regression";
import type { MethodDef } from "./common";

export const GATE_SKILL = 0.1;
const TRAIN_DAYS = 180;
const CALIBRATION_DAYS = 56;
const MIN_TRAIN = 28;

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
    const warmStart = Math.max(d.firstDay + MIN_TRAIN + h, testStart - CALIBRATION_DAYS);
    if (testStart <= d.firstDay + MIN_TRAIN + h) throw engineError("not_found", `A ${folds}-week backtest needs at least ${MIN_TRAIN} days of history before ${isoDate(testStart)}.`);

    // features known at origin t − h
    const weekdayMedian = (t: number): number => {
      const v: number[] = [];
      for (let k = 1; v.length < 4 && k <= 12; k++) {
        const day = t - 7 * k;
        if (day > t - h) continue;
        const x = s(day);
        if (Number.isFinite(x)) v.push(x);
      }
      return v.length >= 2 ? median(v) : NaN;
    };
    const features = (t: number): number[] | null => {
      const o = t - h;
      const last28: number[] = [];
      for (let day = o - 27; day <= o; day++) {
        const x = s(day);
        if (Number.isFinite(x)) last28.push(x);
      }
      if (last28.length < 5) return null;
      const med28 = median(last28);
      let latest = NaN;
      for (let day = o; day >= o - 2 && !Number.isFinite(latest); day--) latest = s(day);
      const week: number[] = [];
      for (let day = o - 6; day <= o; day++) if (Number.isFinite(s(day))) week.push(s(day));
      const wd = weekdayMedian(t);
      return [Number.isFinite(wd) ? wd : med28, med28, Number.isFinite(latest) ? latest : med28, week.length ? week.reduce((u, v) => u + v, 0) / week.length : med28];
    };

    step("Forecasting each held-out day");
    const pred = new Map<number, { model: number; base: number }>();
    let model: RidgeModel | null = null;
    for (let blockStart = warmStart; blockStart <= end + h; blockStart += 7) {
      const trainEnd = blockStart - h;
      const X: number[][] = [];
      const Y: number[] = [];
      for (let t = Math.max(d.firstDay, trainEnd - TRAIN_DAYS + 1); t <= trainEnd; t++) {
        const yv = s(t);
        if (!Number.isFinite(yv)) continue;
        const f = features(t);
        if (!f) continue;
        X.push(f);
        Y.push(yv);
      }
      if (Y.length >= MIN_TRAIN) model = fitRidge(X, Y, 0.1 * Y.length);
      for (let t = blockStart; t < blockStart + 7 && t <= end + h; t++) {
        const f = features(t);
        if (!f) continue;
        const base = weekdayMedian(t);
        const m = model ? predictRidge(model, f) : f[0];
        pred.set(t, { model: m, base: Number.isFinite(base) ? base : f[1] });
      }
    }

    step("Scoring against the simple baseline");
    const residualsBefore = (origin: number): number[] => {
      const out: number[] = [];
      for (let t = origin; t >= warmStart && out.length < CALIBRATION_DAYS; t--) {
        const pr = pred.get(t);
        const a = s(t);
        if (pr && Number.isFinite(a)) out.push(a - pr.model);
      }
      return out;
    };
    const points: BacktestResult["points"] = [];
    let ae = 0;
    let be = 0;
    let n = 0;
    let inside = 0;
    for (let t = testStart; t <= end + h; t++) {
      const pr = pred.get(t);
      if (!pr) continue;
      const off = conformalOffsets(residualsBefore(t - h), 0.8);
      if (!Number.isFinite(off.low)) continue;
      const low = pr.model + off.low;
      const high = pr.model + off.high;
      const actual = t <= end ? s(t) : NaN;
      if (Number.isFinite(actual)) {
        ae += Math.abs(actual - pr.model);
        be += Math.abs(actual - pr.base);
        n++;
        if (actual >= low && actual <= high) inside++;
      }
      points.push({ date: isoDate(t), predicted: rd(pr.model, 2), low: rd(low, 2), high: rd(high, 2), actual: Number.isFinite(actual) ? rd(actual, 2) : null });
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
