/**
 * From the core's metric states to what the Atlas draws. Nothing here is a statistic: every
 * number is read off `evidence.metricStates`, which the core computes from citable facts.
 * The one display rule is the colour scale, where three of your usual week-to-week spreads
 * from normal is full strength.
 */
import type { MetricId, MetricState } from "@/contracts";

/** Full colour strength at this many usual spreads from normal. */
export const FULL_STRENGTH_Z = 3;

/** True when `id` is the hinted metric or one of its parts: "hr" covers "hr.resting", not "hrv.sdnn". */
export function matchesHint(id: string, hint: string): boolean {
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
