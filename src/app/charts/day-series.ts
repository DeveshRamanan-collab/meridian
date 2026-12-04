/**
 * Day-table columns as chart input. The day table (one row per local day) is where daily
 * values live; a chart lane wants a `SeriesSlice`. This file only reshapes: each day becomes
 * one bin holding that day's stored value, and a day without a value stays empty. No DOM.
 */
import type { CanonicalUnit, DayTable, Fact, IsoDate, IsoWeek, Maturity, SeriesSlice, TimeRange } from "@/contracts";
import { dayStartUtc, isoDate, isoWeekOf, localDayOf, parseIsoDate } from "@/util/tz";

const DAY = 86400;

/**
 * One column of a day table as a daily series, or null when the table does not have it.
 * Each bin starts at its own day's local midnight (`starts`), so a 23- or 25-hour day keeps
 * its real width.
 */
export function daySeries(table: DayTable, column: string, zone: string): SeriesSlice | null {
  const values = table.columns[column];
  const info = table.info.find((c) => c.id === column);
  if (!values || !info || table.dates.length === 0) return null;
  const n = table.dates.length;
  const count = new Uint32Array(n);
  const coverage = new Float32Array(n);
  const sum = new Float64Array(n).fill(NaN);
  const min = new Float64Array(n).fill(NaN);
  const max = new Float64Array(n).fill(NaN);
  const last = new Float64Array(n).fill(NaN);
  const starts = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    starts[i] = dayStartUtc(zone, parseIsoDate(table.dates[i]!));
    const v = values[i];
    if (v === undefined || !Number.isFinite(v)) continue;
    count[i] = 1;
    coverage[i] = 1;
    sum[i] = min[i] = max[i] = last[i] = v;
  }
  return { metric: column, snapshot: table.snapshot, t0: starts[0]!, step: DAY, count, sum, min, max, last, coverage, starts, unit: info.unit, maturity: info.maturity };
}

/**
 * Whether a day without a value is worth marking on a daily chart. Where at least half the days
 * have one (sleep, steps, a heart rate), a missing day is news and the chart hatches it. Where
 * most days have none (a weigh-in twice a week), the spaces are how the thing is recorded:
 * hatching them would cover the chart and say nothing. A drawing choice only: no figure on
 * screen comes from it.
 */
export function marksMissingDays(count: ArrayLike<number>): boolean {
  let filled = 0;
  for (let i = 0; i < count.length; i++) if (count[i]! > 0) filled++;
  return count.length > 0 && filled * 2 >= count.length;
}

/** The whole local days from `from` to `to`, both included, as a time range. */
export function daysRange(from: IsoDate, to: IsoDate, zone: string): TimeRange {
  return { start: dayStartUtc(zone, parseIsoDate(from)), end: dayStartUtc(zone, parseIsoDate(to) + 1) };
}

export interface ChartSpan {
  from: IsoDate;
  to: IsoDate;
  /** The days the fact itself is about, inside `from`..`to`. */
  focus: { from: IsoDate; to: IsoDate };
}

/**
 * Which days to draw for a fact: the days it is about, with the `lead` days before them for
 * comparison. `weekRange` turns a week id into its time range (the user's week start is the
 * caller's knowledge). Null when the fact has no period.
 */
export function spanForScope(scope: Fact["scope"], zone: string, weekRange: (week: string) => TimeRange, lead = 28): ChartSpan | null {
  let first: number;
  let lastDay: number;
  if (scope.week) {
    const r = weekRange(scope.week);
    first = localDayOf(zone, r.start);
    lastDay = localDayOf(zone, r.end - 1);
  } else if (scope.date) {
    first = lastDay = parseIsoDate(scope.date);
  } else if (scope.range) {
    first = localDayOf(zone, scope.range.start);
    lastDay = localDayOf(zone, Math.max(scope.range.start, scope.range.end - 1));
  } else {
    return null;
  }
  return { from: isoDate(first - lead), to: isoDate(lastDay), focus: { from: isoDate(first), to: isoDate(lastDay) } };
}

/** True for a day column that counts recorded events (steps, workouts, drinks): drawn as bars, one per day. */
export function isDailyCount(info: { unit: string; maturity: string } | undefined): boolean {
  return !!info && info.unit === "count" && info.maturity === "recorded_event";
}

/** The ISO weeks that the days `from`..`to` touch, oldest first. */
export function weeksBetween(from: IsoDate, to: IsoDate): IsoWeek[] {
  const out: IsoWeek[] = [];
  const last = parseIsoDate(to);
  for (let day = parseIsoDate(from); ; day += 7) {
    // Step by whole weeks, and make sure the week holding `to` is included once.
    const at = Math.min(day, last);
    const { isoYear, week } = isoWeekOf(at);
    const label = `${isoYear}-W${String(week).padStart(2, "0")}`;
    if (out[out.length - 1] !== label) out.push(label);
    if (day >= last || out.length > 520) break;
  }
  return out;
}

/**
 * The engine's value for each week as a weekly series: one bin per week, placed at that
 * week's own start. A week without a value stays empty. Nothing is added up here: each
 * value is the engine's summary of its week.
 */
export function weekSeries(weeks: { week: IsoWeek; value: number | null; coverage: number }[], meta: { metric: string; snapshot: string; unit: CanonicalUnit; maturity: Maturity }, weekRange: (week: IsoWeek) => TimeRange): SeriesSlice | null {
  const n = weeks.length;
  if (n === 0) return null;
  const count = new Uint32Array(n);
  const coverage = new Float32Array(n);
  const sum = new Float64Array(n).fill(NaN);
  const min = new Float64Array(n).fill(NaN);
  const max = new Float64Array(n).fill(NaN);
  const last = new Float64Array(n).fill(NaN);
  const starts = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const w = weeks[i]!;
    starts[i] = weekRange(w.week).start;
    if (w.value === null || !Number.isFinite(w.value)) continue;
    count[i] = 1;
    coverage[i] = w.coverage;
    sum[i] = min[i] = max[i] = last[i] = w.value;
  }
  return { metric: meta.metric, snapshot: meta.snapshot, t0: starts[0]!, step: 7 * DAY, count, sum, min, max, last, coverage, starts, unit: meta.unit, maturity: meta.maturity };
}
