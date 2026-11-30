/**
 * From the week's facts to what the Atlas draws. Nothing here is a statistic: each number is
 * read off a fact the core computed. The one display rule is the colour scale, where three
 * standard deviations from the usual value is full strength.
 *
 * `MetricState` has the fields of the batch call the core plans (`evidence.metricStates`), so
 * the screen can switch to it without changing shape.
 */
import type { Fact, FactId, IsoWeek, MetricId } from "@/contracts";

export interface MetricState {
  metric: MetricId;
  /** The fact's own name for the number: "Resting heart rate". */
  label: string;
  /** As displayed: "56 bpm". */
  value: string;
  /** "2 bpm lower", as the core worded it. */
  delta?: string;
  direction?: "up" | "down" | "flat";
  /** Standard deviations from the usual value; null when the core gave none. */
  standardised: number | null;
  /** 0 to 1, or null when the core gave none. */
  coverage: number | null;
  /** Set only when the core says which way is better. The contract has no such field yet. */
  verdict?: "better" | "worse";
  factId: FactId;
}

/** Full colour strength at this many standard deviations. */
export const FULL_STRENGTH_Z = 3;

/** True when `id` is the hinted metric or one of its parts: "hr" covers "hr.resting", not "hrv.sdnn". */
export function matchesHint(id: string, hint: string): boolean {
  return id === hint || id.startsWith(hint + ".");
}

export function metricsForHints(ids: readonly string[], hints: readonly string[]): string[] {
  return ids.filter((id) => hints.some((h) => matchesHint(id, h)));
}

/**
 * One state per metric from the week's facts. A fact counts when it names a metric, is about
 * this week and is a value of that metric (an association about a metric is not). When a
 * metric has several, the one with a standardised comparison wins, then the first.
 */
export function statesFromFacts(facts: readonly Fact[], week: IsoWeek): Map<MetricId, MetricState> {
  const out = new Map<MetricId, MetricState>();
  for (const f of facts) {
    if (!f.metric || f.scope.week !== week || f.kind === "association") continue;
    const z = f.comparison?.z;
    const state: MetricState = {
      metric: f.metric,
      label: f.label,
      value: f.value,
      delta: f.comparison?.delta,
      direction: f.direction,
      standardised: z !== undefined && Number.isFinite(z) ? z : null,
      coverage: f.coverage,
      factId: f.id,
    };
    const have = out.get(f.metric);
    if (!have || (have.standardised === null && state.standardised !== null)) out.set(f.metric, state);
  }
  return out;
}

/** "resting heart rate 56 bpm, 2 bpm lower than usual". */
export function stateSentence(s: MetricState): string {
  const name = s.label.charAt(0).toLowerCase() + s.label.slice(1);
  return s.delta ? `${name} ${s.value}, ${s.delta} than usual` : `${name} ${s.value}`;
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
 * What a region shows: the state furthest from usual among its metrics. A region whose
 * metrics exist but have no weekly fact reads as measured and about normal, with words that
 * say there is no summary; a region with no metrics reads as not measured.
 */
export function readRegion(metrics: readonly MetricId[], states: ReadonlyMap<MetricId, MetricState>, coverage90: (metric: MetricId) => number | undefined): RegionReading {
  if (metrics.length === 0) return { deviation: null, coverage: 0 };
  let key: MetricState | undefined;
  for (const m of metrics) {
    const s = states.get(m);
    if (!s) continue;
    if (!key || Math.abs(s.standardised ?? 0) > Math.abs(key.standardised ?? 0)) key = s;
  }
  if (!key) {
    const known = metrics.map((m) => coverage90(m)).filter((c): c is number => c !== undefined);
    return { deviation: 0, coverage: known.length ? Math.max(...known) : 0, label: "measured, no summary for this week" };
  }
  const z = key.standardised ?? 0;
  return {
    deviation: Math.max(-1, Math.min(1, z / FULL_STRENGTH_Z)),
    coverage: key.coverage ?? coverage90(key.metric) ?? 0,
    verdict: key.verdict,
    label: stateSentence(key),
    key: key.metric,
  };
}
