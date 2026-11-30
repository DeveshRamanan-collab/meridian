/**
 * The colour of a metric, from its family (PLAN.md 11.1). Views ask for a function once and
 * call it per metric; it answers `undefined` until the metric list has loaded.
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
