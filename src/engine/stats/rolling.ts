/**
 * The rolling-origin daily forecast behind the backtest method, the planner-free forecasts and
 * their calibration (PLAN.md 19.9, A20, A57, A88).
 *
 * For a target day t forecast h days ahead, the features are what is known at the origin t − h:
 * the weekday median of the last 4 comparable weeks (also the plan's simple baseline), the 28-day
 * median, the latest value and the 7-day mean. A ridge regression is refitted every week on the
 * 180 days before that week's first origin, so nothing uses future data. Each day's 80% interval
 * is split-conformal: quantiles of the model's own out-of-sample residuals over the 56 days
 * before its origin.
 *
 * Pure: a series accessor in, predictions out. Days past `end` are forecast with no actual.
 */
import { median } from "../../util/num";
import { conformalOffsets } from "./conformal";
import { fitRidge, predictRidge, type RidgeModel } from "./regression";

export const ROLLING_TRAIN_DAYS = 180;
export const ROLLING_CALIBRATION_DAYS = 56;
export const ROLLING_MIN_TRAIN = 28;

export interface RollingDay {
  day: number;
  /** The model's forecast and the weekday-median baseline, both made at the origin day − h. */
  model: number;
  base: number;
  /** The 80% interval (NaN while there are no earlier out-of-sample residuals). */
  low: number;
  high: number;
  /** The recorded value; NaN when missing or after `end`. */
  actual: number;
}

export interface RollingOptions {
  firstDay: number;
  /** Last day whose value may be read (the forecast's knowledge ends here). */
  end: number;
  /** Days ahead. */
  h: number;
  /** First day to report (earlier days only warm up the residuals). */
  from: number;
  /** Interval level, default 0.8. */
  level?: number;
}

/** The weekday median of the last 4 comparable weeks known at t − h (NaN with fewer than 2). */
export function weekdayMedianAt(s: (day: number) => number, t: number, h: number): number {
  const v: number[] = [];
  for (let k = 1; v.length < 4 && k <= 12; k++) {
    const day = t - 7 * k;
    if (day > t - h) continue;
    const x = s(day);
    if (Number.isFinite(x)) v.push(x);
  }
  return v.length >= 2 ? median(v) : NaN;
}

/** The forecast's features at origin t − h, or null with fewer than 5 values in the 28 days before. */
export function rollingFeatures(s: (day: number) => number, t: number, h: number): number[] | null {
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
  const wd = weekdayMedianAt(s, t, h);
  return [Number.isFinite(wd) ? wd : med28, med28, Number.isFinite(latest) ? latest : med28, week.length ? week.reduce((u, v) => u + v, 0) / week.length : med28];
}

/**
 * Forecasts for every day from `from` to `end + h`, each made h days before it, with its
 * conformal interval. Days without features (too little recent data) are left out.
 */
export function rollingForecast(s: (day: number) => number, o: RollingOptions): RollingDay[] {
  const { firstDay, end, h, from } = o;
  const level = o.level ?? 0.8;
  const warmStart = Math.max(firstDay + ROLLING_MIN_TRAIN + h, from - ROLLING_CALIBRATION_DAYS);
  const read = (t: number) => (t <= end ? s(t) : NaN);
  const pred = new Map<number, { model: number; base: number }>();
  let model: RidgeModel | null = null;
  for (let blockStart = warmStart; blockStart <= end + h; blockStart += 7) {
    const trainEnd = blockStart - h;
    const X: number[][] = [];
    const Y: number[] = [];
    for (let t = Math.max(firstDay, trainEnd - ROLLING_TRAIN_DAYS + 1); t <= trainEnd; t++) {
      const yv = read(t);
      if (!Number.isFinite(yv)) continue;
      const f = rollingFeatures(read, t, h);
      if (!f) continue;
      X.push(f);
      Y.push(yv);
    }
    if (Y.length >= ROLLING_MIN_TRAIN) model = fitRidge(X, Y, 0.1 * Y.length);
    for (let t = blockStart; t < blockStart + 7 && t <= end + h; t++) {
      const f = rollingFeatures(read, t, h);
      if (!f) continue;
      const base = weekdayMedianAt(read, t, h);
      const m = model ? predictRidge(model, f) : f[0]!;
      pred.set(t, { model: m, base: Number.isFinite(base) ? base : f[1]! });
    }
  }
  const residualsBefore = (origin: number): number[] => {
    const out: number[] = [];
    for (let t = origin; t >= warmStart && out.length < ROLLING_CALIBRATION_DAYS; t--) {
      const pr = pred.get(t);
      const a = read(t);
      if (pr && Number.isFinite(a)) out.push(a - pr.model);
    }
    return out;
  };
  const out: RollingDay[] = [];
  for (let t = from; t <= end + h; t++) {
    const pr = pred.get(t);
    if (!pr) continue;
    const off = conformalOffsets(residualsBefore(t - h), level);
    out.push({ day: t, model: pr.model, base: pr.base, low: pr.model + off.low, high: pr.model + off.high, actual: read(t) });
  }
  return out;
}
