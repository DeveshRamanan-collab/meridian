/**
 * Body, a measure's trend: where the core's numbers go on a small chart.
 *
 * The days, the fitted line, whether it is a trend at all, the line carried on into the coming
 * weeks and the band around it are all the core's (`forecasts.trends`, NOTES K5). These rules
 * turn dates and values into places on the chart and choose which labels fit. Nothing is
 * fitted, smoothed or extended here: a line is drawn between the two ends the core gives, and
 * it stops where the core stops.
 */
import type { CanonicalUnit, MetricFamily, MetricTrend } from "@/contracts";
import { distinctTicks } from "@/ui/charts/scale";
import { formatClock, formatDuration, formatNumber, formatPercent, formatSeconds, formatValue, isBreathingRate } from "@/ui/format";
import { parseIsoDate } from "@/util/tz";
import { weekValueWords } from "./region-state";

// ───────────────────────────────────────────────────────────── what is asked

export type SpanId = "3m" | "6m" | "1y";

/**
 * The spans a trend can be worked out over, with how far ahead each asks the core to carry it.
 * The core carries a line at most a third of its span and only from values in eight different
 * weeks, so nothing shorter than three months is offered: it would never be carried on.
 */
export const SPANS: readonly { id: SpanId; label: string; days: number; ahead: number }[] = [
  { id: "3m", label: "3 months", days: 84, ahead: 28 },
  { id: "6m", label: "6 months", days: 182, ahead: 56 },
  { id: "1y", label: "1 year", days: 364, ahead: 84 },
];

export function spanOf(id: SpanId): (typeof SPANS)[number] {
  return SPANS.find((s) => s.id === id) ?? SPANS[0]!;
}

/**
 * The next longer span, offered under a chart whose days are too few for a line: a measure
 * taken now and then (weight, for many people) often has enough days over a longer span.
 * Null when the core drew a line, or there is no longer span to try.
 */
export function longerSpan(t: MetricTrend, id: SpanId): (typeof SPANS)[number] | null {
  if (t.fit || t.metric.startsWith("cov.")) return null;
  return SPANS[SPANS.findIndex((s) => s.id === id) + 1] ?? null;
}

// ───────────────────────────────────────────────────────────── what is drawn

/** One day with a value. `day` counts days, as `parseIsoDate` does. */
export interface TrendDay {
  day: number;
  value: number;
}

/** The carried-on line at a later day, with the band single days would mostly fall in. */
export interface TrendAhead extends TrendDay {
  low: number;
  high: number;
}

/** What the chart draws for one measure. */
export interface TrendView {
  /** The first and last day of the span the trend was worked out over. */
  from: number;
  to: number;
  days: TrendDay[];
  /** Days recorded after the span, when the week on screen is not the newest: what happened next. */
  later: TrendDay[];
  /** The two ends of the fitted line. `clear` is the core's verdict on whether there is a trend at all. */
  line: { start: TrendDay; end: TrendDay; clear: boolean } | null;
  /** The usual value, where that is what is carried on because no trend is clear. */
  level: number | null;
  /** What is carried on, from the last day of the span outward. Empty when the core carries nothing on. */
  ahead: TrendAhead[];
}

const dayOf = (p: { date: string; value: number }): TrendDay => ({ day: parseIsoDate(p.date), value: p.value });

/** The core's answer for one measure, as the chart reads it. Only dates are changed, into day numbers. */
export function trendView(t: MetricTrend): TrendView {
  const flat = t.projection?.carries === "level";
  return {
    from: parseIsoDate(t.from),
    to: parseIsoDate(t.to),
    days: t.points.map(dayOf),
    later: t.later.map(dayOf),
    line: t.fit ? { start: dayOf(t.fit.start), end: dayOf(t.fit.end), clear: t.fit.clear } : null,
    level: flat && t.baseline !== null && Number.isFinite(t.baseline) ? t.baseline : null,
    ahead: (t.projection?.points ?? []).map((p) => ({ ...dayOf(p), low: p.low, high: p.high })),
  };
}

/** Which way a measure is heading, in a word: only what the core's verdict and the two ends of its line say. */
export type Heading = "rising" | "falling" | "level" | "unclear";

export function headingOf(t: MetricTrend): Heading | null {
  if (!t.fit) return null;
  if (!t.fit.clear) return "unclear";
  const change = t.fit.end.value - t.fit.start.value;
  return change > 0 ? "rising" : change < 0 ? "falling" : "level";
}

const HEADING_WORDS: Record<Heading, string> = { rising: "Rising", falling: "Falling", level: "Level", unclear: "No clear trend" };

/** The heading in a word. A time of day does not rise or fall: it moves later or earlier. */
export function headingWords(h: Heading, unit: CanonicalUnit): string {
  if (unit === "clock" && h === "rising") return "Later";
  if (unit === "clock" && h === "falling") return "Earlier";
  return HEADING_WORDS[h];
}

// ───────────────────────────────────────────────────────────── words on the chart

/** A value in full, as the row in the side panel writes the week's value. */
export function valueWords(v: number, unit: CanonicalUnit, family?: MetricFamily): string {
  return weekValueWords(v, unit, family);
}

/**
 * A value on the chart's scale: short, with the unit left to the words around the chart where
 * it is a plain suffix ("72.5", "58"), and kept where the number alone would not say what it
 * is ("7h 30m", "11:40 pm", "92%").
 */
export function scaleWords(v: number, unit: CanonicalUnit, family?: MetricFamily): string {
  if (unit === "none" && Math.abs(v) <= 1) return formatPercent(v);
  if (isBreathingRate(unit, family)) return formatNumber(v, 1);
  if (unit === "min") return formatDuration(v, { short: true });
  if (unit === "clock") return formatClock(v, { compact: true });
  if (unit === "s") return formatSeconds(v);
  if (unit === "%") return formatValue(v, unit, { digits: 1 });
  return formatValue(v, unit, { bare: true });
}

// ───────────────────────────────────────────────────────────── places

export interface TrendSize {
  width: number;
  height: number;
}

/** How the chart writes things. `ladder` is the steps the scale may use, for a measure counted in minutes. */
export interface TrendWords {
  value(v: number): string;
  tick(v: number): string;
  /** A day under the chart. Given `against`, the year is written too when the day falls in another year than that day. */
  date(day: number, against?: number): string;
  ladder?: readonly number[];
  /**
   * Finer ways to write the scale, tried in order when `tick` cannot tell two places on the
   * scale apart (a few values within one whole number of each other), so the chart is not left
   * with a single figure.
   */
  finer?: readonly ((v: number) => string)[];
}

export interface TrendTick {
  at: number;
  words: string;
}

export interface TrendDrawing {
  width: number;
  height: number;
  plot: { left: number; right: number; top: number; bottom: number };
  /** Where the recorded span ends and everything to the right has not happened yet; null when nothing lies beyond it. */
  now: number | null;
  /** One dot for each day with a value. */
  dots: { x: number; y: number }[];
  /**
   * Where the core drew no line because the days are too few, the days joined in order: path
   * data. It shows what was recorded and claims nothing more, and is drawn thin so it is not
   * read as a trend. Null when there is a fitted line, or fewer than two days.
   */
  join: string | null;
  dotRadius: number;
  /** The dots lie so close that they overlap, so each is drawn fainter and the cloud shows where most days fall. */
  dense: boolean;
  later: { x: number; y: number }[];
  line: { x1: number; y1: number; x2: number; y2: number } | null;
  /** The usual value across the span, where that is what is carried on. */
  level: { x1: number; x2: number; y: number } | null;
  /** What is carried on: path data. */
  ahead: string | null;
  /** The band around it, as one closed shape. */
  band: string | null;
  /** Where the carried-on line ends, and its value in words. `above` says which side of the point the words go. */
  end: { x: number; y: number; words: string; above: boolean } | null;
  yTicks: (TrendTick & { y: number })[];
  xTicks: (TrendTick & { x: number; anchor: "start" | "middle" | "end" })[];
}

const round = (v: number): number => Math.round(v * 100) / 100;

/**
 * The values the chart's height spans. The days, the line and what is carried on always fit.
 * The band fits too while it stays within half the days' own height above and below them; a
 * wider band is cut at the chart's edge, so an uncertain measure does not squash its days flat.
 */
export function valueDomain(view: TrendView): [number, number] | null {
  const core: number[] = view.days.map((d) => d.value).concat(view.later.map((d) => d.value));
  if (view.line) core.push(view.line.start.value, view.line.end.value);
  if (view.level !== null) core.push(view.level);
  for (const a of view.ahead) core.push(a.value);
  const seen = core.filter(Number.isFinite);
  if (seen.length === 0) return null;
  let lo = Math.min(...seen);
  let hi = Math.max(...seen);
  if (hi === lo) {
    const room = Math.abs(hi) > 0 ? Math.abs(hi) * 0.02 : 1;
    lo -= room;
    hi += room;
  }
  const span = hi - lo;
  if (view.ahead.length) {
    lo = Math.max(Math.min(lo, ...view.ahead.map((a) => a.low)), lo - span / 2);
    hi = Math.min(Math.max(hi, ...view.ahead.map((a) => a.high)), hi + span / 2);
  }
  const pad = (hi - lo) * 0.08;
  return [lo - pad, hi + pad];
}

/**
 * The gutter the scale's labels sit in, on the left. Short labels all get the same gutter, so
 * the charts of a row start at the same place; only a long label ("11:40 pm") widens it.
 */
export function gutterFor(labels: readonly string[]): number {
  const longest = labels.reduce((n, l) => Math.max(n, l.length), 0);
  return Math.min(68, Math.max(44, Math.round(10 + longest * 6.3)));
}

/** About how wide a label under the chart is drawn, from its length: the scale's small figures are close to this wide each. */
const labelWidth = (words: string): number => words.length * 6.2;
/** The least room between two labels under the chart. */
const LABEL_GAP = 10;

/** Places everything. With no day to show there is nothing to draw and the result is null. */
export function trendDrawing(view: TrendView, size: TrendSize, words: TrendWords): TrendDrawing | null {
  const domain = valueDomain(view);
  if (!domain) return null;
  const [lo, hi] = domain;
  const lastAhead = view.ahead.length > 1 ? view.ahead[view.ahead.length - 1]! : null;
  const lastLater = view.later.length ? view.later[view.later.length - 1]!.day : view.to;
  const first = Math.min(view.from, view.days[0]?.day ?? view.from);
  const last = Math.max(view.to, lastAhead?.day ?? view.to, lastLater);
  const beyond = last > view.to;

  const ticksWith = (label: (v: number) => string) => distinctTicks(lo, hi, 3, label, words.ladder).filter((v) => v >= lo && v <= hi);
  let tickLabel = words.tick;
  let ticks = ticksWith(tickLabel);
  // Values that are all the same need no finer scale: one figure says where they sit.
  const varied = new Set(view.days.map((d) => d.value).filter(Number.isFinite)).size > 1;
  for (const finer of ticks.length < 2 && varied ? (words.finer ?? []) : []) {
    const tried = ticksWith(finer);
    if (tried.length < 2) continue;
    ticks = tried;
    tickLabel = finer;
    break;
  }
  const tickWords = ticks.map(tickLabel);
  const plot = { left: gutterFor(tickWords), right: size.width - 8, top: 8, bottom: size.height - 20 };
  const across = Math.max(1, plot.right - plot.left);
  const x = (day: number): number => round(plot.left + (last === first ? 0.5 : (day - first) / (last - first)) * across);
  const y = (v: number): number => round(plot.bottom - ((v - lo) / (hi - lo)) * (plot.bottom - plot.top));
  // A band wider than the chart is cut at its edge.
  const yCut = (v: number): number => Math.min(plot.bottom, Math.max(plot.top, y(v)));

  const seen = view.days.filter((d) => Number.isFinite(d.value));
  const dots = seen.map((d) => ({ x: x(d.day), y: y(d.value) }));
  const join = !view.line && seen.length > 1 ? seen.map((d, i) => `${i ? "L" : "M"}${x(d.day)} ${y(d.value)}`).join(" ") : null;
  // The room each dot has along the chart, were they spread evenly over the recorded span: few days get larger dots.
  const room = (x(view.to) - plot.left) / Math.max(1, seen.length);

  let ahead: string | null = null;
  let band: string | null = null;
  let end: TrendDrawing["end"] = null;
  if (lastAhead) {
    ahead = view.ahead.map((a, i) => `${i ? "L" : "M"}${x(a.day)} ${y(a.value)}`).join(" ");
    band = [...view.ahead.map((a, i) => `${i ? "L" : "M"}${x(a.day)} ${yCut(a.high)}`), ...[...view.ahead].reverse().map((a) => `L${x(a.day)} ${yCut(a.low)}`), "Z"].join(" ");
    const ey = y(lastAhead.value);
    // The words go on the side of the point with more room.
    end = { x: x(lastAhead.day), y: ey, words: words.value(lastAhead.value), above: ey - plot.top > (plot.bottom - plot.top) / 2 };
  }

  // A span that began last year says so once, at its start.
  const firstWords = words.date(first, view.to);
  const xTicks: TrendDrawing["xTicks"] = [{ at: first, words: firstWords, x: plot.left, anchor: "start" }];
  if (beyond) {
    // The day the recorded span ends is written under its mark where that clears its neighbours, else to the left of the mark, else not at all: the sentences under the chart name the day too.
    const toWords = words.date(view.to);
    const lastWords = words.date(last);
    const at = x(view.to);
    const freeFrom = plot.left + labelWidth(firstWords) + LABEL_GAP;
    const freeTo = plot.right - labelWidth(lastWords) - LABEL_GAP;
    const w = labelWidth(toWords);
    if (at - w / 2 >= freeFrom && at + w / 2 <= freeTo) xTicks.push({ at: view.to, words: toWords, x: at, anchor: "middle" });
    else if (at - w >= freeFrom && at <= freeTo) xTicks.push({ at: view.to, words: toWords, x: at, anchor: "end" });
    xTicks.push({ at: last, words: lastWords, x: plot.right, anchor: "end" });
  } else xTicks.push({ at: view.to, words: words.date(view.to), x: plot.right, anchor: "end" });

  return {
    width: size.width,
    height: size.height,
    plot,
    now: beyond ? x(view.to) : null,
    dots,
    join,
    dotRadius: round(Math.min(3.2, Math.max(1.4, 1 + room * 0.12))),
    dense: room < 3,
    later: view.later.filter((d) => Number.isFinite(d.value)).map((d) => ({ x: x(d.day), y: y(d.value) })),
    line: view.line ? { x1: x(view.line.start.day), y1: y(view.line.start.value), x2: x(view.line.end.day), y2: y(view.line.end.value) } : null,
    level: view.level !== null ? { x1: x(first), x2: x(view.to), y: y(view.level) } : null,
    ahead,
    band,
    end,
    yTicks: ticks.map((v, i) => ({ at: v, words: tickWords[i]!, y: y(v) })),
    xTicks,
  };
}
