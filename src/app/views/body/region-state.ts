/**
 * From the core's metric states to what the Atlas draws. Nothing here is a statistic: every
 * number is read off `evidence.metricStates`, which the core computes from citable facts.
 * The one display rule is the colour scale, where three of your usual week-to-week spreads
 * from normal is full strength.
 */
import type { CanonicalUnit, DayColumnInfo, Maturity, MetricFamily, MetricId, MetricInfo, MetricState, SourceId } from "@/contracts";
import { formatDelta, formatInt, formatNumber, formatPercent, formatValue } from "@/ui/format";

/** Full colour strength at this many usual spreads from normal. */
export const FULL_STRENGTH_Z = 3;

/** True when `id` is the hinted metric or one of its parts: "hr" covers "hr.resting", not "hrv.sdnn". A hint with a leading "=" covers that metric alone. */
export function matchesHint(id: string, hint: string): boolean {
  if (hint.startsWith("=")) return id === hint.slice(1);
  return id === hint || id.startsWith(hint + ".");
}

export function metricsForHints(ids: readonly string[], hints: readonly string[]): string[] {
  return ids.filter((id) => hints.some((h) => matchesHint(id, h)));
}

/**
 * One thing the Body lists: a column of the core's day table ("Time asleep", "Resting heart
 * rate"), with who supplied it and how many days have it where the core says so.
 */
export interface Measure {
  id: MetricId;
  label: string;
  unit: CanonicalUnit;
  family: MetricFamily;
  maturity: Maturity;
  /** Fraction of the last 90 days with a recording, where the core gives one. */
  coverage90?: number;
  sources: readonly SourceId[];
  /** True when the core lists it as a metric with a series, so the Timeline can draw it as a lane. */
  lane: boolean;
}

/** A column worked out from another metric's recordings and named unlike it: overnight HRV is the night's SDNN readings. */
const RECORDED_AS: Readonly<Record<string, string>> = { "hrv.night": "hrv.sdnn" };

/** Columns about the recording, not the body: the share of a day a watch was worn, the mix of sources, how many readings a night had. */
function aboutTheRecording(id: string): boolean {
  return id.startsWith("cov.") || id.startsWith("mix.") || id.endsWith("_count");
}

/**
 * What the Body can show, from the core's two lists. The day table's columns are what a week
 * is summarised by and what `days` can be asked for, and they include the ones the core works
 * out from recordings (time asleep, sleep onset, overnight HRV), which the list of recorded
 * metrics leaves out. That list says who supplied each metric: a column takes it from the
 * metric of its own name, or else from the one it is worked out from ("sleep.asleep" from
 * "sleep", "hr.sleep" from "hr"). A recorded metric with no day column, such as the raw sleep
 * intervals, is not listed: it has no week to show and no daily values to draw.
 */
export function bodyMeasures(columns: readonly DayColumnInfo[], metrics: readonly MetricInfo[]): Measure[] {
  const recorded = new Map(metrics.map((m) => [m.id, m]));
  return columns
    .filter((c) => !aboutTheRecording(c.id))
    .map((c) => {
      const from = recorded.get(c.id) ?? recorded.get(RECORDED_AS[c.id] ?? c.id.split(".")[0]!);
      return { id: c.id, label: c.label, unit: c.unit, family: c.family, maturity: c.maturity, coverage90: from?.coverage90, sources: from?.sources ?? [], lane: recorded.has(c.id) };
    });
}

/** At most this many rows without a week summary stay in the list under the ones that have one. */
export const UNSUMMARISED_IN_LINE = 3;

/**
 * The order of a panel's rows. The core summarises a week for some columns only, so the ones
 * with a summary come first, in the core's order. A few without one follow in the list; many
 * are folded under one line, so "No summary for this week" is not most of the panel. A panel
 * with no summary at all shows every row.
 */
export function panelRows(metrics: readonly MetricId[], states: ReadonlyMap<MetricId, MetricState>): { shown: MetricId[]; folded: MetricId[] } {
  const summarised = metrics.filter((m) => hasSummary(states.get(m)));
  const others = metrics.filter((m) => !hasSummary(states.get(m)));
  if (summarised.length === 0 || others.length <= UNSUMMARISED_IN_LINE) return { shown: [...summarised, ...others], folded: [] };
  return { shown: summarised, folded: others };
}

/** True when the week has a value for the metric to compare with your normal. */
export function hasSummary(s: MetricState | undefined): s is MetricState {
  return !!s && s.value !== null && Number.isFinite(s.value);
}

/** Which way the week sits from your normal, for the arrow beside a value. */
export function directionOf(s: MetricState): "up" | "down" | "flat" | undefined {
  if (s.deviation === null || !Number.isFinite(s.deviation)) return undefined;
  return s.deviation > 0 ? "up" : s.deviation < 0 ? "down" : "flat";
}

/** A share of a whole arrives as a bare ratio: sleep efficiency is 0.92 with the unit "none". */
function isShare(value: number, unit: CanonicalUnit): boolean {
  return unit === "none" && Math.abs(value) <= 1;
}

/** Breaths a minute share a unit with heartbeats a minute; written with the usual "bpm" they would read as a pulse. */
function isBreathing(unit: CanonicalUnit, family: MetricFamily | undefined): boolean {
  return unit === "count/min" && family === "breathing";
}

const NBSP = "\u00a0";
const MINUS = "\u2212";
const breaths = (v: number) => `${formatNumber(v, 1)}${NBSP}breaths/min`;

/**
 * The week's value in a metric's row. A percentage keeps one decimal, as the core's own words
 * do ("96.1%"); a share of a whole is written as a percentage ("92%"), not as "0.9"; and a
 * breathing rate keeps its decimal and its own unit ("14.5 breaths/min").
 */
export function weekValueWords(value: number | null, unit: CanonicalUnit, family?: MetricFamily): string {
  if (value !== null && Number.isFinite(value)) {
    if (isShare(value, unit)) return formatPercent(value);
    if (isBreathing(unit, family)) return breaths(value);
  }
  return formatValue(value, unit, unit === "%" ? { digits: 1 } : {});
}

const ROUNDS_TO_NOTHING = /^[+\u2212-]?0(?:[.,]0+)?(?![\d.,])/;

/** Units whose values are written with a decimal already. */
const DECIMAL_UNITS: ReadonlySet<CanonicalUnit> = new Set<CanonicalUnit>(["kg", "degC", "mL/(kg·min)"]);

/**
 * The change beside a value, with its sign. One too small to show at the unit's usual
 * precision gets one decimal more than the value beside it has, so an arrow never sits beside
 * "+0%"; one that still rounds to nothing is null, and the row says the week is about your
 * normal. `of` is the row the change sits in: its value tells a share of a whole from a plain
 * number, and its family tells a breathing rate from a pulse.
 */
export function changeWords(deviation: number, unit: CanonicalUnit, of: { value?: number | null; family?: MetricFamily } = {}): string | null {
  const sign = deviation > 0 ? "+" : MINUS;
  // A change in a share of a whole is counted in points of a percentage, as the core's words count it ("3 points below your normal").
  if (of.value != null && isShare(of.value, unit)) {
    const points = Math.round(deviation * 100);
    return points === 0 ? null : `${sign}${formatInt(Math.abs(points))} ${Math.abs(points) === 1 ? "point" : "points"}`;
  }
  if (isBreathing(unit, of.family)) {
    const text = breaths(Math.abs(deviation));
    return ROUNDS_TO_NOTHING.test(text) ? null : `${sign}${text}`;
  }
  for (const digits of unit === "%" ? [1, 2] : DECIMAL_UNITS.has(unit) ? [undefined, 2] : [undefined, 1]) {
    const text = formatDelta(deviation, unit, { sign: true, digits });
    if (!ROUNDS_TO_NOTHING.test(text)) return text;
  }
  return null;
}

export interface RegionReading {
  /** -1 to 1 for the Atlas: the key metric's standardised deviation on the colour scale. */
  deviation: number | null;
  coverage: number;
  verdict?: "better" | "worse";
  label?: string;
  /** The metric the region is coloured by, when it has one. */
  key?: MetricId;
}

/**
 * What a region shows: the state furthest from normal among its metrics. A region whose
 * metrics exist but have no value this week reads as measured and about normal, with words
 * that say there is no summary; a region with no metrics reads as not measured.
 */
export function readRegion(metrics: readonly MetricId[], states: ReadonlyMap<MetricId, MetricState>, coverage90: (metric: MetricId) => number | undefined): RegionReading {
  if (metrics.length === 0) return { deviation: null, coverage: 0 };
  let key: MetricState | undefined;
  for (const m of metrics) {
    const s = states.get(m);
    if (!hasSummary(s)) continue;
    if (!key || Math.abs(s.z ?? 0) > Math.abs(key.z ?? 0)) key = s;
  }
  if (!key) {
    const known = metrics.map((m) => coverage90(m)).filter((c): c is number => c !== undefined);
    return { deviation: 0, coverage: known.length ? Math.max(...known) : 0, label: "measured, no summary for this week" };
  }
  const z = key.z !== null && Number.isFinite(key.z) ? key.z : 0;
  return {
    deviation: Math.max(-1, Math.min(1, z / FULL_STRENGTH_Z)),
    coverage: key.coverage,
    verdict: key.verdict,
    label: key.label,
    key: key.metric,
  };
}
