/**
 * From the core's metric states to what the Atlas draws. Nothing here is a statistic: every
 * number is read off `evidence.metricStates`, which the core computes from citable facts.
 * The one display rule is the colour scale, where three of your usual week-to-week spreads
 * from normal is full strength.
 */
import type { CanonicalUnit, MetricId, MetricState } from "@/contracts";
import { formatDelta, formatValue } from "@/ui/format";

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

/** True when the week has a value for the metric to compare with your normal. */
export function hasSummary(s: MetricState | undefined): s is MetricState {
  return !!s && s.value !== null && Number.isFinite(s.value);
}

/** Which way the week sits from your normal, for the arrow beside a value. */
export function directionOf(s: MetricState): "up" | "down" | "flat" | undefined {
  if (s.deviation === null || !Number.isFinite(s.deviation)) return undefined;
  return s.deviation > 0 ? "up" : s.deviation < 0 ? "down" : "flat";
}

/** The week's value in a metric's row. A percentage keeps one decimal, as the core's own words do ("96.1%"). */
export function weekValueWords(value: number | null, unit: CanonicalUnit): string {
  return formatValue(value, unit, unit === "%" ? { digits: 1 } : {});
}

const ROUNDS_TO_NOTHING = /^[+\u2212-]?0(?:[.,]0+)?(?![\d.,])/;

/**
 * The change beside a value, with its sign. One too small to show at the unit's usual
 * precision gets another decimal, so an arrow never sits beside "+0%"; one that still rounds
 * to nothing is null, and the row says the week is about your normal.
 */
export function changeWords(deviation: number, unit: CanonicalUnit): string | null {
  for (const digits of unit === "%" ? [1, 2] : [undefined, 1, 2]) {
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
