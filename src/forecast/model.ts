/**
 * Next-night forecasts, their weekly gate, retirement and the uncertainty fan (PLAN.md 19.9, A20,
 * A57; NOTES K1, K2 and K4). Pure: a masked series in, the contract's shapes out.
 *
 * The forecast is the backtest's own (`engine/stats/rolling.ts`): a ridge regression on what is
 * known h days before, refitted weekly, with split-conformal 80% ranges. It is shown only while
 * it beats the weekday median of the last 4 comparable weeks by at least 10% in mean absolute
 * error over the last 8 weeks (at least 20 held-out days), with the outcome recorded on at least
 * 10 of the last 28 days. That gate is read again at the end of each of the last 16 weeks: a model
 * that had passed and then fails four weeks running is retired, and returns only after four
 * passing weeks in a row.
 */
import type { CanonicalUnit } from "../contracts/types";
import type { ForecastFan, ForecastFanPoint, ForecastGate, ForecastOutcomeId, ForecastPoint, ForecastStatus, ForecastWeekGate, OutcomeForecast } from "../contracts/forecast";
import { GATE_SKILL } from "../engine/methods/backtest";
import { formatAmount, formatValue, lowerFirst } from "../engine/format";
import { rollingForecast, type RollingDay } from "../engine/stats/rolling";
import { monthName, weekdayName } from "../util/format";
import { civilFromDays, isoDate, weekdayOf } from "../util/tz";

export const NIGHT_FORECAST_VERSION = "night-forecast-1";
export const NIGHT_MODEL = "ridge regression on the weekday median, the 28-day median, the latest value and the 7-day mean, refitted weekly on the 180 days before, with split-conformal 80% ranges";
export const NIGHT_BASELINE = "weekday median of the last 4 comparable weeks";
export const FORECAST_LEVEL = 0.8;

export const FORECAST_OUTCOMES: { id: ForecastOutcomeId; label: string; unit: CanonicalUnit }[] = [
  { id: "sleep.onset", label: "Sleep onset", unit: "clock" },
  { id: "sleep.asleep", label: "Time asleep", unit: "min" },
];

/** Held-out days the gate reads (8 weeks), and the fewest it accepts. */
export const GATE_DAYS = 56;
export const GATE_MIN_DAYS = 20;
export const RECENT_DAYS = 28;
export const RECENT_MIN = 10;
export const HISTORY_WEEKS = 16;
export const RETIRE_WEEKS = 4;
export const FAN_HORIZONS = [1, 7, 14, 28] as const;

export interface SeriesInput {
  /** The outcome by day number, NaN where missing (nights recorded too thinly already NaN). */
  s: (day: number) => number;
  firstDay: number;
  /** The last day the forecast may read. */
  end: number;
}

const rd = (x: number, k = 3) => Math.round(x * 10 ** k) / 10 ** k;

export const dayWords = (day: number) => {
  const c = civilFromDays(day);
  return `${weekdayName(weekdayOf(day)).slice(0, 3)} ${c.day} ${monthName(c.month)}`;
};

/** The gate over the 8 weeks ending on `through`, from forecasts made h days ahead. */
export function gateAt(days: RollingDay[], s: (day: number) => number, through: number, o: { id: string; unit: CanonicalUnit; h: number }): ForecastGate {
  let ae = 0;
  let be = 0;
  let n = 0;
  let withRange = 0;
  let inside = 0;
  for (const x of days) {
    if (x.day > through || x.day <= through - GATE_DAYS) continue;
    const a = x.day <= through ? s(x.day) : NaN;
    if (!Number.isFinite(a) || !Number.isFinite(x.model)) continue;
    ae += Math.abs(a - x.model);
    be += Math.abs(a - x.base);
    n++;
    if (Number.isFinite(x.low)) {
      withRange++;
      if (a >= x.low && a <= x.high) inside++;
    }
  }
  let recentDays = 0;
  for (let d = through - RECENT_DAYS + 1; d <= through; d++) if (Number.isFinite(s(d))) recentDays++;
  const mae = n ? ae / n : null;
  const baselineMae = n ? be / n : null;
  const skill = n && be > 0 ? 1 - ae / be : n ? 0 : null;
  const reason: ForecastGate["reason"] = recentDays < RECENT_MIN ? "thin_recent" : n < GATE_MIN_DAYS ? "too_few_days" : skill! < GATE_SKILL ? "no_skill" : "passed";
  const err = (v: number) => formatAmount(o.id, o.unit, v);
  const ahead = o.h === 1 ? "next-night" : o.h % 7 === 0 ? `${o.h / 7}-week-ahead` : `${o.h}-day-ahead`;
  let text: string;
  if (reason === "thin_recent") text = `Recorded on only ${recentDays} of the last ${RECENT_DAYS} days; a forecast needs at least ${RECENT_MIN}.`;
  else if (reason === "too_few_days") text = `Only ${n} held-out ${n === 1 ? "day" : "days"} in the last 8 weeks had a ${ahead} forecast and a recorded value; the check needs ${GATE_MIN_DAYS}.`;
  else text = `Over ${n} held-out days the ${ahead} forecast was off by ${err(mae!)} on average, against ${err(baselineMae!)} for the weekday median${reason === "passed" ? `: it beats it by ${Math.round(skill! * 100)}%` : `: it did not beat it by the 10% a forecast needs`}.`;
  return { passed: reason === "passed", reason, skill: skill === null ? null : rd(skill), mae: mae === null ? null : rd(mae, 2), baselineMae: baselineMae === null ? null : rd(baselineMae, 2), testDays: n, recentDays, coverage: withRange ? rd(inside / withRange) : null, text };
}

/** The weekly next-night gates, oldest first, and whether the model is retired now. */
export function weeklyGates(days: RollingDay[], s: (day: number) => number, end: number, o: { id: string; unit: CanonicalUnit }): { history: (ForecastWeekGate & { gate: ForecastGate; day: number })[]; retired: { since: number; passesNeeded: number } | null } {
  const history: (ForecastWeekGate & { gate: ForecastGate; day: number })[] = [];
  for (let k = HISTORY_WEEKS - 1; k >= 0; k--) {
    const through = end - 7 * k;
    const g = gateAt(days, s, through, { ...o, h: 1 });
    // a week before the data could be tested is not a week the model failed
    if (g.testDays === 0 && k > 0) continue;
    history.push({ through: isoDate(through), passed: g.passed, skill: g.skill, testDays: g.testDays, gate: g, day: through });
  }
  let everPassed = false;
  let retiredSince: number | null = null;
  let fails = 0;
  let passes = 0;
  for (const w of history) {
    if (w.passed) {
      passes++;
      fails = 0;
      everPassed = true;
      if (retiredSince !== null && passes >= RETIRE_WEEKS) retiredSince = null;
    } else {
      fails++;
      passes = 0;
      if (everPassed && retiredSince === null && fails >= RETIRE_WEEKS) retiredSince = w.day;
    }
  }
  return { history, retired: retiredSince === null ? null : { since: retiredSince, passesNeeded: RETIRE_WEEKS - passes } };
}

function point(o: { id: ForecastOutcomeId; label: string; unit: CanonicalUnit }, x: RollingDay | undefined, day: number, h: number, show: boolean, baseFallback: number): ForecastPoint {
  const v = (n: number) => formatValue(o.id, o.unit, n);
  const base = x ? x.base : baseFallback;
  const has = !!x && Number.isFinite(x.model) && Number.isFinite(x.low);
  const when = h === 1 ? `the night to ${dayWords(day)}` : dayWords(day);
  if (show && has) {
    return { date: isoDate(day), horizonDays: h, estimate: rd(x!.model, 1), low: rd(x!.low, 1), high: rd(x!.high, 1), baseline: rd(base, 1), text: `${o.label}, ${when}: about ${v(x!.model)}, 80% range ${v(x!.low)} to ${v(x!.high)} (the weekday median is ${v(base)}).` };
  }
  return { date: isoDate(day), horizonDays: h, estimate: null, low: null, high: null, baseline: rd(base, 1), text: `${o.label}, ${when}: no forecast; the weekday median is ${Number.isFinite(base) ? v(base) : "not known yet"}.` };
}

export interface OutcomeRun {
  forecast: OutcomeForecast;
  /** The next-night run, for calibration and records. */
  days: RollingDay[];
}

/** The next-night forecast for one outcome, with its gate, history and retirement. */
export function outcomeForecast(o: { id: ForecastOutcomeId; label: string; unit: CanonicalUnit }, input: SeriesInput): OutcomeRun {
  const { s, firstDay, end } = input;
  const from = Math.max(firstDay, end - (HISTORY_WEEKS - 1) * 7 - GATE_DAYS + 1);
  const days = rollingForecast(s, { firstDay, end, h: 1, from, level: FORECAST_LEVEL });
  const { history, retired } = weeklyGates(days, s, end, o);
  const gate = history.length ? history[history.length - 1]!.gate : gateAt(days, s, end, { ...o, h: 1 });
  const status: ForecastStatus = retired ? "retired" : gate.passed ? "shown" : "hidden";
  const nextDay = end + 1;
  const next = days.find((x) => x.day === nextDay);
  const nextPoint = next ? point(o, next, nextDay, 1, status === "shown", NaN) : null;
  let text: string;
  if (status === "retired") {
    text = `${o.label}: the forecast was retired on ${dayWords(retired!.since)}, after four weeks running in which it did not beat the weekday median by 10%. It returns after ${retired!.passesNeeded === RETIRE_WEEKS ? "four passing weeks in a row" : `${retired!.passesNeeded} more passing ${retired!.passesNeeded === 1 ? "week" : "weeks"} in a row`}.`;
  } else if (status === "shown") text = `${nextPoint?.text ?? `${o.label}: no forecast for the next night.`} ${gate.text}`;
  else text = `${o.label}: no forecast. ${gate.text}`;
  return {
    forecast: { outcome: o.id, label: o.label, unit: o.unit, status, gate, history: history.map((w) => ({ through: w.through, passed: w.passed, skill: w.skill, testDays: w.testDays })), retired: retired ? { since: isoDate(retired.since), passesNeeded: retired.passesNeeded } : null, next: nextPoint, text },
    days,
  };
}

/** The uncertainty fan for one outcome: 1 day, 1, 2 and 4 weeks ahead, cut at the first horizon without skill. */
export function forecastFan(o: { id: ForecastOutcomeId; label: string; unit: CanonicalUnit }, input: SeriesInput, next: OutcomeRun): Omit<ForecastFan, "snapshot"> {
  return fanRuns(o, input, next).fan;
}

/** The fan, and each horizon's forecast as computed (also where it is not shown), for the records. */
export function fanRuns(o: { id: ForecastOutcomeId; label: string; unit: CanonicalUnit }, input: SeriesInput, next: OutcomeRun): { fan: Omit<ForecastFan, "snapshot">; raw: (RollingDay | undefined)[] } {
  const status = next.forecast.status;
  const raw: (RollingDay | undefined)[] = [];
  const { s, firstDay, end } = input;
  const horizons: ForecastFanPoint[] = [];
  let reach: number | null = null;
  let cut = status !== "shown";
  for (const h of FAN_HORIZONS) {
    // the next night is the forecast's own run, so the fan starts where the forecast is
    const days = h === 1 ? next.days : rollingForecast(s, { firstDay, end, h, from: Math.max(firstDay, end - GATE_DAYS + 1), level: FORECAST_LEVEL });
    const gate = h === 1 ? next.forecast.gate : gateAt(days, s, end, { ...o, h });
    if (!gate.passed) cut = true;
    const day = end + h;
    const x = days.find((r) => r.day === day);
    raw.push(x);
    const p = point(o, x, day, h, !cut, NaN);
    if (p.estimate !== null) reach = h;
    horizons.push({ ...p, gate });
  }
  const label = lowerFirst(o.label);
  const words = (h: number) => (h === 1 ? "the next night" : `${h / 7} ${h === 7 ? "week" : "weeks"} ahead`);
  let text: string;
  if (status === "retired") text = `No fan: the ${label} forecast is retired.`;
  else if (reach === null) text = `No fan: the ${label} forecast does not beat the weekday median by 10% even for the next night.`;
  else {
    const lost = horizons.find((p) => p.horizonDays > reach! && !p.gate.passed);
    text = `The ${label} forecast keeps its skill to ${words(reach)}${lost ? `; at ${words(lost.horizonDays)} it no longer beats the weekday median by 10%, so the fan stops` : ""}.`;
  }
  return { fan: { outcome: o.id, label: o.label, unit: o.unit, level: FORECAST_LEVEL, status, horizons, reachDays: reach, text }, raw };
}
