/**
 * Trend lines carried on into the coming weeks (the Body screen's charts; NOTES K5). Pure: one
 * measure's daily values in, its line, the line carried on inside a band, and the sentences out.
 *
 * - **The line** is the engine's trend method (PLAN.md 19.2): a Theil–Sen slope through the
 *   daily values, Sen's 95% interval for it and the Mann–Kendall test with the Hamed–Rao
 *   correction, so days that run together widen the interval instead of faking certainty. A
 *   trend is "clear" when the test gives p < 0.05 on the daily values and again on the weekly
 *   medians, because the correction alone still finds trends in flat series whose days run
 *   together (one in 6 to 10 at a day-to-day correlation of 0.3, measured; NOTES K5).
 * - **Carried on**, a clear trend continues along its line. Without one, the usual value (the
 *   median of the span) is carried flat: a slope the data cannot tell from zero is not drawn
 *   onward as if it were real, but its uncertainty still widens the band both ways.
 * - **The band** is where 8 single days in 10 would fall. It joins two parts in quadrature: the
 *   day-to-day scatter around the line (the 10th and 90th percentiles of the residuals) and how
 *   far the line itself could be off at that distance (Sen's 80% slope interval, pivoting at the
 *   middle of the data). It widens with distance and never narrows below the scatter.
 * - **The check**: the same procedure drawn from the span without its last stretch must hold at
 *   least 6 in 10 of the recorded days of that stretch, or nothing is carried on. It is how a
 *   line that a recent change has broken is caught before it is drawn into the future.
 * - It is carried at most a third of the span ahead (12 weeks give 4), only from values in at
 *   least 8 different weeks of the span, and only when the newest value is at most 14 days old. Times of day,
 *   ratings out of ten and recording-coverage columns are never carried on (see `noProjection`).
 */
import type { CanonicalUnit, MetricId } from "../contracts/types";
import type { MetricTrend, TrendBandPoint, TrendFit, TrendPoint, TrendProjection } from "../contracts/forecast";
import { formatAmount, formatValue } from "../engine/format";
import { mannKendall, senInterval, theilSen } from "../engine/stats/trend";
import { formatClock, groupThousands, lowerLabel, shortDate } from "../util/format";
import { median, quantile } from "../util/num";
import { isoDate } from "../util/tz";

/** Spans longer than this (26 weeks) say the change over the whole span rather than a weekly rate. */
export const LONG_SPAN_DAYS = 182;
export const TREND_VERSION = "trend-lines@2";
/** The band holds this share of single days. */
export const TREND_LEVEL = 0.8;
export const TREND_SPAN_DAYS = 84;
export const TREND_HORIZON_DAYS = 28;
export const TREND_SPAN_RANGE: [number, number] = [28, 365];
export const TREND_HORIZON_RANGE: [number, number] = [0, 91];
/**
 * A line needs this many days with a value, in this many different weeks of the span, the first
 * and last at least `MIN_FIT_STRETCH` days apart. Weeks count as well as days so that a measure
 * taken about once a week (weight on a scale) can have a line, while a burst of readings in one
 * week cannot.
 */
export const MIN_FIT_DAYS = 8;
export const MIN_FIT_WEEKS = 4;
export const MIN_FIT_STRETCH = 21;
/** Days with a value, and weeks of the span with one, before anything is carried on. */
export const MIN_PROJECT_DAYS = 10;
export const MIN_PROJECT_WEEKS = 8;
/** The newest value may be at most this many days before the end of the span. */
export const MAX_STALE_DAYS = 14;
/** The check withholds a projection whose band held fewer than this share of the held-back days… */
export const CHECK_FLOOR = 0.6;
/** …when at least this many days were recorded in the held-back stretch. */
export const CHECK_MIN_DAYS = 5;
const CLEAR_P = 0.05;

export const TREND_METHOD =
  "A Theil–Sen line through the daily values, with Sen's 95% interval for the slope and the Mann–Kendall test with the Hamed–Rao " +
  "correction for days that run together; a trend is clear when that test gives p < 0.05 on the days and on the weekly medians. Carried on along the line when the trend is clear, flat at the " +
  "median otherwise, inside a band for 8 single days in 10: the residuals' 10th and 90th percentiles and Sen's 80% slope interval, " +
  "added in quadrature. Drawn only if the same band, drawn without the span's last stretch, held at least 6 in 10 of its recorded days.";

export interface TrendInput {
  metric: MetricId;
  label: string;
  unit: CanonicalUnit;
  /** A day's value (local day number), NaN when there is none. Night columns already have the night rule applied. */
  series: (day: number) => number;
  /** First and last day of the span, inclusive. `from` may be later than `to − spanDays + 1` where the data start later. */
  from: number;
  to: number;
  /** The span asked for, in days (for the sentence). */
  spanDays: number;
  /** Days asked to be carried on. */
  horizonDays: number;
  /** The last day that may have a value (later days are not read for `later`). */
  lastDay: number;
}

/** Why a measure is never carried on, or null when it may be. */
export function noProjection(metric: MetricId, unit: CanonicalUnit): string | null {
  if (metric.startsWith("cov.")) return "This column counts how much was recorded, which is not something to carry on.";
  if (unit === "clock") return "Times of day are not carried on: a line through them says nothing about the weeks ahead.";
  if (unit === "score" || metric.startsWith("log.")) return "Your own ratings and logs are not carried on: a line would soon run off the scale you rate on.";
  return null;
}

/** The lowest and highest a value of this unit can be. */
function bounds(metric: MetricId, unit: CanonicalUnit): [number, number] {
  if (unit === "%") return [0, 100];
  if (unit === "none" && (metric === "sleep.efficiency" || metric.startsWith("cov."))) return [0, 1];
  if (unit === "degC" || unit === "clock") return [-Infinity, Infinity];
  return [0, Infinity];
}

/** Counts that read as a bare number without their noun. */
const COUNT_WORD: Record<string, string> = { steps: "steps", "steps.nonworkout": "steps", flights: "flights" };

/** A value as the screens write it: times on the 12-hour clock, larger amounts grouped. */
export function trendValue(metric: MetricId, unit: CanonicalUnit, v: number): string {
  if (unit === "clock") return formatClock(v);
  if (unit === "mL") return `${groupThousands(v)} mL`;
  if (COUNT_WORD[metric]) return `${groupThousands(v)} ${COUNT_WORD[metric]}`;
  return formatValue(metric, unit, v);
}

function spanWords(days: number): string {
  return days % 7 === 0 ? `${days / 7} weeks` : `${days} days`;
}

interface Model {
  /** The centre on a day. */
  at(day: number): number;
  /** The band's half-widths below and above the centre on a day. */
  spread(day: number): [number, number];
  carries: "line" | "level";
}

interface Fitted {
  fit: TrendFit;
  model: Model;
  n: number;
}

/** The line, and the band model built on it. Needs the minimum days and stretch. */
function fitSpan(days: number[], values: number[], from: number, to: number): Fitted | null {
  const n = values.length;
  if (n < MIN_FIT_DAYS || weeksWith(days, from) < MIN_FIT_WEEKS || days[n - 1]! - days[0]! + 1 < MIN_FIT_STRETCH) return null;
  const t = days.map((d) => d - from);
  const ts = theilSen(t, values);
  const mk = mannKendall(t, values, { slope: ts.slope });
  const ci95 = senInterval(ts.slopes, mk.varCorrected, 0.95);
  const ci80 = senInterval(ts.slopes, mk.varCorrected, TREND_LEVEL);
  // Both on the days and on the weekly medians: the Hamed–Rao correction alone still calls one
  // flat series in 6 to 10 a trend when days run together as they do in heart rate (NOTES K5).
  const clear = mk.p < CLEAR_P && weeklyP(days, values, from) < CLEAR_P;
  const line = (d: number) => ts.intercept + ts.slope * (d - from);
  const level = median(values);
  const centre = clear ? line : () => level;
  const slope = clear ? ts.slope : 0;
  const pivot = from + median(t);
  const residuals = values.map((v, i) => v - centre(days[i]!));
  const qLo = Math.min(0, quantile(residuals, (1 - TREND_LEVEL) / 2));
  const qHi = Math.max(0, quantile(residuals, 1 - (1 - TREND_LEVEL) / 2));
  const model: Model = {
    at: centre,
    spread: (d) => {
      const k = d - pivot;
      const a = k * (ci80.low - slope);
      const b = k * (ci80.high - slope);
      const down = Math.min(0, a, b);
      const up = Math.max(0, a, b);
      return [Math.hypot(qLo, down), Math.hypot(qHi, up)];
    },
    carries: clear ? "line" : "level",
  };
  const fit: TrendFit = {
    start: { date: isoDate(from), value: line(from) },
    end: { date: isoDate(to), value: line(to) },
    slopePerWeek: { estimate: ts.slope * 7, low: ci95.low * 7, high: ci95.high * 7, level: 0.95 },
    clear,
    p: mk.p,
  };
  return { fit, model, n };
}

/** Different weeks of the span (7-day blocks counted from `from`) with at least one value. */
function weeksWith(days: number[], from: number): number {
  return new Set(days.map((d) => Math.floor((d - from) / 7))).size;
}

/** The Mann–Kendall p of the weekly medians (7-day blocks from `from`) against the blocks' middle day. */
function weeklyP(days: number[], values: number[], from: number): number {
  const blocks = new Map<number, { days: number[]; values: number[] }>();
  days.forEach((d, i) => {
    const k = Math.floor((d - from) / 7);
    let b = blocks.get(k);
    if (!b) blocks.set(k, (b = { days: [], values: [] }));
    b.days.push(d);
    b.values.push(values[i]!);
  });
  const ordered = [...blocks.keys()].sort((a, b) => a - b).map((k) => blocks.get(k)!);
  if (ordered.length < 4) return 1;
  const t = ordered.map((b) => (b.days[0]! + b.days[b.days.length - 1]!) / 2 - from);
  const y = ordered.map((b) => median(b.values));
  return mannKendall(t, y, { hamedRao: false }).p;
}

function valuesIn(series: (day: number) => number, a: number, b: number): { days: number[]; values: number[] } {
  const days: number[] = [];
  const values: number[] = [];
  for (let d = a; d <= b; d++) {
    const v = series(d);
    if (Number.isFinite(v)) {
      days.push(d);
      values.push(v);
    }
  }
  return { days, values };
}

/** One measure's trend, carried on where it may be. */
export function metricTrend(inp: TrendInput): MetricTrend {
  const { metric, unit, from, to } = inp;
  const label = inp.label || metric;
  const { days, values } = valuesIn(inp.series, from, to);
  const points: TrendPoint[] = days.map((d, i) => ({ date: isoDate(d), value: values[i]! }));
  const laterTo = Math.min(inp.lastDay, to + inp.horizonDays);
  const later = valuesIn(inp.series, to + 1, laterTo);
  const base: Omit<MetricTrend, "fit" | "projection" | "withheld" | "lines"> = {
    metric,
    label,
    unit,
    from: isoDate(from),
    to: isoDate(to),
    days: values.length,
    expectedDays: to - from + 1,
    points,
    later: later.days.map((d, i) => ({ date: isoDate(d), value: later.values[i]! })),
    baseline: values.length ? median(values) : null,
    method: TREND_METHOD,
  };
  const name = lowerLabel(label);
  const span = spanWords(Math.min(inp.spanDays, to - from + 1));
  const toWords = shortDate(to);
  const fmt = (v: number) => trendValue(metric, unit, v);

  if (metric.startsWith("cov.")) {
    const why = noProjection(metric, unit)!;
    return { ...base, fit: null, projection: null, withheld: { fit: why, projection: why }, lines: [why] };
  }
  const fitted = fitSpan(days, values, from, to);
  if (!fitted) {
    const weeks = weeksWith(days, from);
    const why =
      values.length === 0
        ? `Nothing was recorded for ${name} in the ${span} to ${toWords}.`
        : values.length < MIN_FIT_DAYS
          ? `Only ${values.length} ${values.length === 1 ? "day has" : "days have"} ${name} in the ${span} to ${toWords}; a trend line needs at least ${MIN_FIT_DAYS}, in ${MIN_FIT_WEEKS} different weeks.`
          : weeks < MIN_FIT_WEEKS
            ? `The days with ${name} fall in only ${weeks} ${weeks === 1 ? "week" : "different weeks"} of the ${span} to ${toWords}; a trend line needs ${MIN_FIT_WEEKS}.`
            : `The days with ${name} span less than three weeks, too short for a trend line.`;
    return { ...base, fit: null, projection: null, withheld: { fit: why, projection: why }, lines: [why] };
  }
  const { fit } = fitted;
  const lines: string[] = [];
  const weekly = Math.abs(fit.slopePerWeek.estimate);
  if (fit.clear) {
    const moved = unit === "clock" ? (fit.slopePerWeek.estimate > 0 ? "moved later" : "moved earlier") : fit.slopePerWeek.estimate > 0 ? "rose" : "fell";
    // Past 26 weeks a weekly rate reads as a tiny number ("0.012 kg a week"); the change over the
    // whole span reads better ("about 0.6 kg over the 52 weeks").
    const spanDays = Math.min(inp.spanDays, to - from + 1);
    const amount = spanDays > LONG_SPAN_DAYS ? `${formatAmount(metric, unit, (weekly * spanDays) / 7)} over the ${span}` : `${formatAmount(metric, unit, weekly)} a week over the ${span}`;
    lines.push(`${label} ${moved} by about ${amount} to ${toWords}.`);
  } else {
    lines.push(`No clear trend in ${name} over the ${span} to ${toWords}: the line could as easily be flat.`);
  }

  const projection = carryOn(inp, days, values, fitted);
  if (typeof projection === "string") {
    lines.push(projection);
    return { ...base, fit, projection: null, withheld: { fit: null, projection }, lines };
  }
  const last = projection.points[projection.points.length - 1]!;
  const when = shortDate(to + projection.horizonDays);
  const range = `${fmt(last.low)} and ${fmt(last.high)}`;
  lines.push(
    projection.carries === "line"
      ? `Carried on, that is about ${fmt(last.value)} by ${when}, with 8 days in 10 between ${range}.`
      : `Carried on flat at the usual ${fmt(last.value)}: by ${when}, 8 days in 10 would fall between ${range}.`,
  );
  return { ...base, fit, projection, withheld: { fit: null, projection: null }, lines };
}

/** The projection, or the plain reason it is left out. */
function carryOn(inp: TrendInput, days: number[], values: number[], fitted: Fitted): TrendProjection | string {
  const { metric, unit, from, to } = inp;
  const name = lowerLabel(inp.label || metric);
  const never = noProjection(metric, unit);
  if (never) return never;
  if (inp.horizonDays <= 0) return "No days ahead were asked for.";
  const weeks = weeksWith(days, from);
  if (values.length < MIN_PROJECT_DAYS || weeks < MIN_PROJECT_WEEKS) {
    return `A line is carried on only from values in at least ${MIN_PROJECT_WEEKS} different weeks; ${name} has values in ${weeks} of the ${spanWords(to - from + 1)}.`;
  }
  const newest = days[days.length - 1]!;
  if (to - newest > MAX_STALE_DAYS) return `The newest ${name} is from ${shortDate(newest)}, more than two weeks before ${shortDate(to)}, so it is not carried on.`;
  const horizon = Math.min(inp.horizonDays, Math.floor((to - from + 1) / 3), TREND_HORIZON_RANGE[1]);
  if (horizon < 7) return "The span is too short to carry the line on a week or more.";

  // The check: the same procedure without the last `horizon` days, scored on them.
  const cut = to - horizon;
  const k = days.findIndex((d) => d > cut);
  const head = k < 0 ? days.length : k;
  const trained = fitSpan(days.slice(0, head), values.slice(0, head), from, cut);
  if (!trained) return `There are too few days before the last ${spanWords(horizon)} to check a line drawn this way, so it is not carried on.`;
  let held = 0;
  let checked = 0;
  {
    for (let i = head; i < days.length; i++) {
      const d = days[i]!;
      const c = trained.model.at(d);
      const [down, up] = trained.model.spread(d);
      checked++;
      if (values[i]! >= c - down && values[i]! <= c + up) held++;
    }
  }
  if (checked >= CHECK_MIN_DAYS && held / checked < CHECK_FLOOR) {
    return `Drawn the same way from the weeks before, the band held only ${held} of the last ${checked} recorded days, so it is not carried on.`;
  }

  const [lo, hi] = bounds(metric, unit);
  const offsets: number[] = [];
  for (let h = 0; h < horizon; h += 7) offsets.push(h);
  offsets.push(horizon);
  const points: TrendBandPoint[] = offsets.map((h) => {
    const d = to + h;
    const c = fitted.model.at(d);
    const [down, up] = fitted.model.spread(d);
    const clip = (x: number) => Math.min(hi, Math.max(lo, x));
    return { date: isoDate(d), value: clip(c), low: clip(c - down), high: clip(c + up) };
  });
  return { level: TREND_LEVEL, horizonDays: horizon, carries: fitted.model.carries, points, check: { days: checked, inside: held, horizonDays: horizon } };
}

/** A measure the snapshot does not have. */
export function missingTrend(metric: MetricId, to: number, from: number): MetricTrend {
  const why = `Nothing is recorded for ${metric} in this vault.`;
  return {
    metric,
    label: metric,
    unit: "none",
    from: isoDate(from),
    to: isoDate(to),
    days: 0,
    expectedDays: to - from + 1,
    points: [],
    later: [],
    baseline: null,
    fit: null,
    projection: null,
    withheld: { fit: why, projection: why },
    lines: [why],
    method: TREND_METHOD,
  };
}
