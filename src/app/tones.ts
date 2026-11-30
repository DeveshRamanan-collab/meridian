/**
 * The colour and the name of a metric, from the core's metric list (PLAN.md 11.1). Views ask
 * for a function once and call it per metric.
 */
import { useMemo } from "preact/hooks";
import type { MetricInfo } from "@/contracts";
import { colorForMetric } from "@/design/tokens";
import type { Tone } from "@/ui/kit";
import { core, useResource } from "./core";
import { viewSnapshot } from "./selection";

export function useTones(): (metric: string | undefined) => Tone | undefined {
  const c = core.value;
  const snapshot = viewSnapshot.value;
  const metrics = useResource<MetricInfo[]>(c ? `metrics:${snapshot}` : null, () => c!.query.metrics());
  return useMemo(() => {
    const family = new Map((metrics.data ?? []).map((m) => [m.id, m.family]));
    return (metric) => (metric ? colorForMetric(metric, family.get(metric) ?? "other") : undefined);
  }, [metrics.data]);
}

/** The display name of a metric id, or the text itself when it is not a metric the core lists. */
export function useMetricName(): (metric: string) => string {
  const c = core.value;
  const snapshot = viewSnapshot.value;
  const metrics = useResource<MetricInfo[]>(c ? `metrics:${snapshot}` : null, () => c!.query.metrics());
  return useMemo(() => {
    const label = new Map((metrics.data ?? []).map((m) => [m.id, m.label]));
    return (metric) => label.get(metric) ?? metric;
  }, [metrics.data]);
}
