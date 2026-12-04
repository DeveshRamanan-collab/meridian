/**
 * What if?: the words and drawing rules of the three answers (PLAN.md 10.5).
 *
 * Nothing here estimates anything. The history panel's nights and the forecast's intervals are
 * the core's; these functions only say them and place them on a small chart.
 */
import type { CanonicalUnit, IsoDate, PlanArithmetic, PlanForecastDay, PlanHistory, PlanNightHistory, PlanOutcomeForecast, TimeRange } from "@/contracts";
import { planChange, planDuration } from "@/planner/time";
import { formatDay, formatNumber, formatPercent, formatValue, formatWeekday } from "@/ui/format";
import { civilFromDays, isoDate, localToUtc, parseIsoDate } from "@/util/tz";
import { baseWords } from "./plan-rules";

/** An outcome's value as people read it. A bare ratio (sleep efficiency) is said as a percentage, as the core's own sentences say it. */
export function outcomeValue(v: number | null | undefined, unit: CanonicalUnit): string {
  if (v == null || !Number.isFinite(v)) return "—";
  if (unit === "none" && Math.abs(v) <= 1) return formatPercent(v);
  if (unit === "score") return formatNumber(v, 1);
  return formatValue(v, unit);
}

// ───────────────────────────────────────────────────────────── arithmetic

export interface NightBar {
  date: IsoDate;
  /** 0 to 1 along the bar. */
  share: number;
  /** Where the same night was in the plan it started from, or null. */
  baseShare: number | null;
  value: string;
  change: string | null;
  way: "more" | "less" | null;
}

/** The bars' full length: twelve hours, or the longest night when one is longer. */
export function nightScale(sums: PlanArithmetic): number {
  return Math.max(720, ...sums.nights.map((n) => Math.max(n.inBedMin, n.baseInBedMin ?? 0)));
}

export function nightBars(sums: PlanArithmetic): NightBar[] {
  const full = nightScale(sums);
  return sums.nights.map((n) => {
    const changed = n.changeMin !== null && n.changeMin !== 0;
    return {
      date: n.date,
      share: n.inBedMin / full,
      baseShare: n.baseInBedMin === null ? null : n.baseInBedMin / full,
      value: n.inBedMin > 0 ? planDuration(n.inBedMin) : "none",
      change: changed ? planChange(n.changeMin!) : null,
      way: changed ? (n.changeMin! > 0 ? "more" : "less") : null,
    };
  });
}

/** "+3 h 00 min" against the plan it started from, or null when there is nothing to compare with or nothing changed. */
export function changeWords(min: number | null): string | null {
  return min === null || Math.round(min) === 0 ? null : planChange(min);
}

/** What the change is measured against, under the headline numbers. */
export function againstWords(base: string, hasBase: boolean): string {
  return hasBase ? `Change is against ${baseWords(base)}, as it was when this plan started.` : "This plan started from an empty week, so there is nothing to measure a change against.";
}

// ───────────────────────────────────────────────────────────── history

/** The night that ended on `date`, as a range the Timeline can open: 6 pm the evening before to noon, on the clock (so a night the clocks change still ends at noon). */
export function nightRange(date: IsoDate, zone: string): TimeRange {
  const day = parseIsoDate(date);
  const evening = civilFromDays(day - 1);
  const morning = civilFromDays(day);
  return { start: localToUtc(zone, evening.year, evening.month, evening.day, 18), end: localToUtc(zone, morning.year, morning.month, morning.day, 12) };
}

/** The nights the history panel lists: those that differ from the plan this one started from. */
export function changedNights(h: PlanHistory): PlanNightHistory[] {
  return h.nights.filter((n) => n.changed && n.features !== null);
}

/** A night by the evening it starts and the morning it ends: "Mon night, to Tue 8 Dec". */
export function nightName(date: IsoDate): string {
  const evening = formatWeekday(isoDate(parseIsoDate(date) - 1) as IsoDate);
  return `${evening} night, to ${formatDay(date)}`;
}

/** The match score in words: how close the recorded nights are, from the core's number. */
export function qualityWords(quality: number | null): { label: string; tip: string; steps: number } | null {
  if (quality === null) return null;
  return {
    label: `Match ${formatNumber(quality, 2)}`,
    tip: "How close the recorded nights are to this one in bedtime, wake time, time in bed and the day's workouts. 1 is the same night; 0 is nothing alike.",
    steps: Math.max(0, Math.min(5, Math.round(quality * 5))),
  };
}

export function historySpan(h: PlanHistory): string {
  return `From ${h.historyNights} recorded ${h.historyNights === 1 ? "night" : "nights"}, ${formatDay(h.from, { weekday: false, year: true })} to ${formatDay(h.to, { weekday: false, year: true })}.`;
}

// ───────────────────────────────────────────────────────────── forecast

export interface ForecastMark {
  date: IsoDate;
  /** 0 to 1 up the chart, or null where there is no estimate. */
  estimate: number | null;
  low: number | null;
  high: number | null;
  base: number | null;
  /** The day in a sentence, numbers as the core gave them. */
  words: string;
}

/** The chart's range: every estimate, interval end and comparison value fits, with a little air. */
export function forecastScale(days: readonly PlanForecastDay[]): { min: number; max: number } | null {
  const values = days.flatMap((d) => [d.estimate, d.low, d.high, d.baseEstimate]).filter((v): v is number => v !== null && Number.isFinite(v));
  if (values.length === 0) return null;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const pad = hi > lo ? (hi - lo) * 0.08 : Math.max(Math.abs(hi) * 0.05, 1);
  return { min: lo - pad, max: hi + pad };
}

export function forecastDayWords(d: PlanForecastDay, unit: CanonicalUnit, level: number): string {
  const day = formatDay(d.date);
  if (d.estimate === null) return `${day}: no estimate${d.withheld ? ` (${d.withheld})` : ""}.`;
  const interval = d.low !== null && d.high !== null ? `, ${formatPercent(level)} interval ${outcomeValue(d.low, unit)} to ${outcomeValue(d.high, unit)}` : "";
  const base = d.baseEstimate !== null ? ` The plan it is compared with: ${outcomeValue(d.baseEstimate, unit)}.` : "";
  return `${day}: ${outcomeValue(d.estimate, unit)}${interval}.${base}`;
}

export function forecastMarks(o: Pick<PlanOutcomeForecast, "days" | "unit">, level: number): ForecastMark[] {
  const scale = forecastScale(o.days);
  const at = (v: number | null) => (v === null || !scale ? null : (v - scale.min) / (scale.max - scale.min));
  return o.days.map((d) => ({ date: d.date, estimate: at(d.estimate), low: at(d.low), high: at(d.high), base: at(d.baseEstimate), words: forecastDayWords(d, o.unit, level) }));
}

/** How the intervals did in testing, for an outcome whose forecast is shown. */
export function coverageWords(o: Pick<PlanOutcomeForecast, "gate">, level: number): string | null {
  const g = o.gate;
  if (!g.passed || g.coverage80 === null) return null;
  return `In testing, ${formatPercent(g.coverage80)} of ${g.testDays} days fell inside their ${formatPercent(level)} interval.`;
}

/** Forecasts that earned their place first, then the rest in the core's order. */
export function forecastOrder<T extends Pick<PlanOutcomeForecast, "gate">>(outcomes: readonly T[]): { shown: T[]; withheld: T[] } {
  return { shown: outcomes.filter((o) => o.gate.passed), withheld: outcomes.filter((o) => !o.gate.passed) };
}
