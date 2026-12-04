/**
 * The planner's forecast panel (PLAN.md 21.4 and 19.9). For each outcome (time asleep, sleep
 * efficiency, overnight HRV, your ratings), a ridge regression on what is known when you plan a
 * week (your usual value for that weekday, your 28-day median) plus the planned night (lights-out,
 * time in bed, the day's workout minutes) is backtested on the last eight weeks: each week is
 * forecast from a model refitted on the 180 days before it, as if its nights had been planned
 * exactly as they happened. A forecast is shown only when that beats the plan's simple baseline,
 * the weekday median of the last four comparable weeks, by at least 10% in mean absolute error
 * over at least 20 test days, with the outcome recorded on at least 10 of the last 28 days.
 * Intervals are split-conformal (80%) from the model's out-of-sample errors in those eight weeks;
 * the eight weeks before them check how often such intervals held.
 *
 * Otherwise the panel names what to log and for how long. A night outside your experience gets
 * no estimate, however good the model (A58): a regression would only extrapolate there.
 */
import type { PlanForecast, PlanForecastDay, PlanForecastGate, PlanHistory, PlanNightFeatures, PlanOutcomeForecast, PlanOutcomeInfo, PlanQuery } from "../contracts";
import { formatAmount, formatValue, lowerFirst, upperFirst } from "../engine/format";
import { GATE_SKILL } from "../engine/methods/backtest";
import { conformalOffsets } from "../engine/stats/conformal";
import { fitRidge, predictRidge, type RidgeModel } from "../engine/stats/regression";
import { median } from "../util/num";
import { isoDate } from "../util/tz";
import { plainLabel, planNights, valueOn, type PlanData } from "./history";
import { mondayOf } from "./time";

export const FORECAST_LEVEL = 0.8;
const TEST_WEEKS = 8;
const CALIBRATION_WEEKS = 8;
const TRAIN_DAYS = 180;
const MIN_TRAIN = 28;
const MIN_TEST_DAYS = 20;
const RECENT_DAYS = 28;
const MIN_RECENT = 10;
/** The plan features must cut the error of the same model without them by this share to count as mattering. */
const PLAN_MATTERS = 0.05;
/** Training rows are built as if forecast a week ahead, like planning next week. */
const TRAIN_HORIZON = 7;

/** The forecast model's version: bump it whenever the model, its features or its gate change (a saved plan records it). */
export const FORECAST_VERSION = "forecast-1";

export const FORECAST_MODEL =
  "ridge regression on your usual value for the weekday, your 28-day median and the planned lights-out, time in bed and workout minutes, refitted weekly on the 180 days before, with split-conformal 80% intervals from the last 8 weeks of out-of-sample errors";
export const FORECAST_BASELINE = "weekday median of the last 4 comparable weeks";

const BOUNDS: Record<string, [number, number]> = { "sleep.asleep": [0, 1440], "sleep.efficiency": [0, 1], "hrv.night": [0, Infinity] };
const bounds = (id: string): [number, number] => BOUNDS[id] ?? (id.startsWith("log.") ? [0, 10] : [-Infinity, Infinity]);
const clampTo = (id: string, v: number) => Math.min(bounds(id)[1], Math.max(bounds(id)[0], v));
const rd = (x: number) => Math.round(x * 100) / 100;

/** A fitted outcome: the gate, and the model and interval offsets the week's forecasts use. */
export interface OutcomeModel {
  outcome: PlanOutcomeInfo;
  gate: PlanForecastGate;
  planSensitive: boolean | null;
  model: RidgeModel | null;
  offsets: { low: number; high: number } | null;
  /** Recorded days in the last 16 weeks and the last 28 days, for "what to log". */
  recent: { weeks16: number; days28: number };
}

type Series = (day: number) => number;

/** The usual value for a weekday as of `origin`: the median of up to four of the last twelve same weekdays (at least two). */
function weekdayMedian(s: Series, t: number, origin: number): number {
  const v: number[] = [];
  for (let k = 1; v.length < 4 && k <= 12; k++) {
    const day = t - 7 * k;
    if (day > origin) continue;
    const x = s(day);
    if (Number.isFinite(x)) v.push(x);
  }
  return v.length >= 2 ? median(v) : NaN;
}

function median28(s: Series, origin: number): number {
  const v: number[] = [];
  for (let day = origin - 27; day <= origin; day++) if (Number.isFinite(s(day))) v.push(s(day));
  return v.length >= 5 ? median(v) : NaN;
}

/** [usual weekday value, 28-day median], or null without enough recent data. */
function usualFeatures(s: Series, t: number, origin: number): number[] | null {
  const m28 = median28(s, origin);
  if (!Number.isFinite(m28)) return null;
  const wd = weekdayMedian(s, t, origin);
  return [Number.isFinite(wd) ? wd : m28, m28];
}

const nightPart = (f: PlanNightFeatures) => [f.bedtime, f.inBedMin, f.workoutMin];

/** Backtests one outcome and fits the model the week's forecasts use. */
export function fitOutcome(data: PlanData, outcome: PlanOutcomeInfo): OutcomeModel {
  const s: Series = (day) => valueOn(data, outcome.id, day);
  const nightOf = (day: number): number[] | null => {
    const v = data.nights.get(day);
    return v ? [v[0]!, v[2]!, v[3]!] : null;
  };
  // training rows, each as if forecast a week ahead
  const rows = new Map<number, { usual: number[]; plan: number[]; y: number }>();
  for (let t = data.firstDay; t <= data.lastDay; t++) {
    const y = s(t);
    const n = nightOf(t);
    if (!Number.isFinite(y) || !n) continue;
    const u = usualFeatures(s, t, t - TRAIN_HORIZON);
    if (u) rows.set(t, { usual: u, plan: [...u, ...n], y });
  }
  const fit = (origin: number, key: "usual" | "plan"): RidgeModel | null => {
    const X: number[][] = [];
    const Y: number[] = [];
    for (let t = Math.max(data.firstDay, origin - TRAIN_DAYS + 1); t <= origin; t++) {
      const r = rows.get(t);
      if (!r) continue;
      X.push(r[key]);
      Y.push(r.y);
    }
    return Y.length >= MIN_TRAIN ? fitRidge(X, Y, 0.1 * Y.length) : null;
  };

  // weekly blocks ending on the last day, newest first: 0..7 test, 8..15 calibrate the first intervals
  const residuals: number[][] = [];
  let ae = 0;
  let aeUsual = 0;
  let aeBase = 0;
  let n = 0;
  let inside = 0;
  let covered = 0;
  const testWeeks = new Set<number>();
  for (let b = TEST_WEEKS + CALIBRATION_WEEKS - 1; b >= 0; b--) {
    const start = data.lastDay - 7 * (b + 1) + 1;
    const origin = start - 1;
    const plan = fit(origin, "plan");
    const usual = fit(origin, "usual");
    const res: number[] = [];
    if (plan && usual) {
      const before = residuals.slice(b + 1, b + 1 + CALIBRATION_WEEKS).flat();
      const off = before.length ? conformalOffsets(before, FORECAST_LEVEL) : null;
      for (let t = start; t < start + 7; t++) {
        const y = s(t);
        const night = nightOf(t);
        const u = usualFeatures(s, t, origin);
        if (!Number.isFinite(y) || !night || !u) continue;
        const p = predictRidge(plan, [...u, ...night]);
        res.push(y - p);
        if (b >= TEST_WEEKS) continue;
        const base = weekdayMedian(s, t, origin);
        ae += Math.abs(y - p);
        aeUsual += Math.abs(y - predictRidge(usual, u));
        aeBase += Math.abs(y - (Number.isFinite(base) ? base : u[1]!));
        n++;
        testWeeks.add(b);
        if (off && Number.isFinite(off.low)) {
          covered++;
          if (y >= p + off.low && y <= p + off.high) inside++;
        }
      }
    }
    residuals[b] = res;
  }

  let weeks16 = 0;
  let days28 = 0;
  for (let t = data.lastDay - 7 * 16 + 1; t <= data.lastDay; t++) {
    if (!Number.isFinite(s(t))) continue;
    weeks16++;
    if (t > data.lastDay - RECENT_DAYS) days28++;
  }
  const mae = n ? ae / n : null;
  const baselineMae = n ? aeBase / n : null;
  const skill = mae !== null && baselineMae !== null && baselineMae > 0 ? 1 - mae / baselineMae : null;
  const enough = n >= MIN_TEST_DAYS && days28 >= MIN_RECENT && testWeeks.size >= Math.ceil(TEST_WEEKS / 2);
  const passed = enough && skill !== null && skill >= GATE_SKILL;
  const gate: PlanForecastGate = {
    passed,
    reason: passed ? "passed" : enough ? "no_skill" : "not_enough_data",
    skill: skill === null ? null : Math.round(skill * 1000) / 1000,
    mae: mae === null ? null : rd(mae),
    baselineMae: baselineMae === null ? null : rd(baselineMae),
    testDays: n,
    testWeeks: testWeeks.size,
    coverage80: covered ? Math.round((inside / covered) * 1000) / 1000 : null,
  };
  const recentRes = residuals.slice(0, TEST_WEEKS).flat();
  const off = recentRes.length ? conformalOffsets(recentRes, FORECAST_LEVEL) : null;
  return {
    outcome,
    gate,
    planSensitive: passed ? ae <= (1 - PLAN_MATTERS) * aeUsual : null,
    model: passed ? fit(data.lastDay, "plan") : null,
    offsets: passed && off && Number.isFinite(off.low) ? { low: off.low, high: off.high } : null,
    recent: { weeks16, days28 },
  };
}

const models = new WeakMap<PlanData, Map<string, OutcomeModel>>();

/** The fitted model of each outcome, once per loaded history. */
export function outcomeModels(data: PlanData): Map<string, OutcomeModel> {
  let m = models.get(data);
  if (!m) {
    m = new Map(data.outcomes.map((o) => [o.id, fitOutcome(data, o)]));
    models.set(data, m);
  }
  return m;
}

// ───────────────────────────────────────────────────────────── words

/** What to log, and for how long, so a forecast can be tested. */
function whatToLog(o: PlanOutcomeInfo, recent: { weeks16: number; days28: number } | null): string {
  const need = recent ? Math.max(MIN_TRAIN + MIN_TEST_DAYS - recent.weeks16, MIN_RECENT - recent.days28, 0) : MIN_TRAIN + MIN_TEST_DAYS;
  const weeks = Math.max(1, Math.ceil(need / 5));
  const how = o.id.startsWith("log.") ? `Rate ${lowerFirst(plainLabel(o))} in the app on at least 5 days a week` : "Wear your Watch to bed on at least 5 nights a week";
  return `${how} for about ${weeks} ${weeks === 1 ? "week" : "weeks"}${recent && need > 0 ? ` (${need} more recorded days)` : ""}; the forecast is then tested again.`;
}

function accuracy(o: PlanOutcomeInfo, g: PlanForecastGate): string {
  return `over ${g.testDays} test days the forecast was off by ${formatAmount(o.id, o.unit, g.mae!)} on average, against ${formatAmount(o.id, o.unit, g.baselineMae!)} for your usual weekday value`;
}

/** The forecast panel for a plan, given its history panel (which marks nights outside your experience). */
export function planForecast(data: PlanData, q: PlanQuery & { zone: string }, history: PlanHistory): PlanForecast {
  const monday = mondayOf(q.week);
  if (monday === null) throw new Error(`"${String(q.week)}" is not an ISO week like 2026-W49.`);
  const planned = planNights(q.week, q.zone, q.blocks);
  const base = q.base ? planNights(q.week, q.zone, q.base) : null;
  const origin = Math.min(data.lastDay, monday - 1);
  const fitted = outcomeModels(data);

  const outcomes: PlanOutcomeForecast[] = [];
  for (const o of data.outcomes) {
    const m = fitted.get(o.id)!;
    const g = m.gate;
    if (!g.passed || !m.model || !m.offsets) {
      const notEnough = g.reason === "not_enough_data" || (g.passed && !m.offsets);
      const log = notEnough ? whatToLog(o, m.recent) : null;
      const why = notEnough
        ? `there are not enough recorded days to test a forecast (${m.recent.days28} of the last ${RECENT_DAYS} days, ${g.testDays} test days of the ${MIN_TEST_DAYS} needed)`
        : `${accuracy(o, g)}, so it did not beat that simple baseline by the 10% a forecast must`;
      outcomes.push({ outcome: o.id, label: o.label, unit: o.unit, gate: { ...g, passed: false, reason: notEnough ? "not_enough_data" : g.reason }, planSensitive: null, days: [], whatToLog: log, text: `No forecast for ${lowerFirst(plainLabel(o))}: ${why}.${log ? ` ${log}` : ""}` });
      continue;
    }
    const s = (day: number) => valueOn(data, o.id, day);
    const predict = (f: PlanNightFeatures, t: number): number | null => {
      const u = usualFeatures(s, t, origin);
      return u ? predictRidge(m.model!, [...u, ...nightPart(f)]) : null;
    };
    const days: PlanForecastDay[] = planned.map((f, i) => {
      const t = monday + i;
      const date = isoDate(t);
      const none = { date, estimate: null, low: null, high: null, baseEstimate: null };
      if (!f) return { ...none, withheld: "no sleep planned" };
      if (history.nights[i]!.outsideExperience) return { ...none, withheld: "outside your experience" };
      const p = predict(f, t);
      if (p === null) return { ...none, withheld: "not enough recent data" };
      const b = base?.[i];
      const baseP = b && history.nights[i]!.changed ? predict(b, t) : null;
      return {
        date,
        estimate: rd(clampTo(o.id, p)),
        low: rd(clampTo(o.id, p + m.offsets!.low)),
        high: rd(clampTo(o.id, p + m.offsets!.high)),
        baseEstimate: baseP === null ? null : rd(clampTo(o.id, baseP)),
        withheld: null,
      };
    });
    const shown = days.filter((d) => d.estimate !== null);
    const changed = shown.filter((d) => d.baseEstimate !== null);
    const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
    const fmt = (v: number) => formatValue(o.id, o.unit, v);
    let lead: string;
    if (changed.length) lead = `on the ${changed.length} changed ${changed.length === 1 ? "night" : "nights"}, ${fmt(mean(changed.map((d) => d.estimate!)))} on average against ${fmt(mean(changed.map((d) => d.baseEstimate!)))} for the plan it is compared with`;
    else if (shown.length) lead = `${fmt(mean(shown.map((d) => d.estimate!)))} on average across ${shown.length} ${shown.length === 1 ? "night" : "nights"}`;
    else lead = "no night of this plan can be forecast";
    const withheld = days.filter((d) => d.withheld === "outside your experience").length;
    const parts = [`${plainLabel(o)}: ${lead} (80% intervals on each night). ${upperFirst(accuracy(o, g))}.`];
    if (m.planSensitive === false)
      parts.push(`In your history, the planned lights-out, time in bed and workouts did not make this forecast more accurate, so ${changed.length ? "the difference from the plan it is compared with is not reliable" : "it mostly reflects your usual value"}.`);
    if (withheld) parts.push(`No estimate for ${withheld} ${withheld === 1 ? "night" : "nights"} outside your experience.`);
    outcomes.push({ outcome: o.id, label: o.label, unit: o.unit, gate: g, planSensitive: m.planSensitive, days, whatToLog: null, text: parts.join(" ") });
  }
  for (const o of data.unrecorded) {
    const log = whatToLog(o, null);
    outcomes.push({
      outcome: o.id,
      label: o.label,
      unit: o.unit,
      gate: { passed: false, reason: "not_recorded", skill: null, mae: null, baselineMae: null, testDays: 0, testWeeks: 0, coverage80: null },
      planSensitive: null,
      days: [],
      whatToLog: log,
      text: `No forecast for ${lowerFirst(plainLabel(o))}: you have not rated it yet. ${log}`,
    });
  }
  return { week: q.week, snapshot: data.snapshot, zone: q.zone, model: FORECAST_MODEL, baselineModel: FORECAST_BASELINE, level: FORECAST_LEVEL, outcomes, lines: outcomes.map((x) => x.text) };
}
