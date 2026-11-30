/**
 * The colour and the name of a metric, from the core's metric list (PLAN.md 11.1). Views ask
 * for a function once and call it per metric.
 */
import { useMemo } from "preact/hooks";
import type { DayColumnInfo, MetricInfo } from "@/contracts";
import { colorForMetric } from "@/design/tokens";
import type { Tone } from "@/ui/kit";
import { core, useResource } from "./core";
import { viewSnapshot } from "./selection";

/**
 * Every day-table column by id: the metrics, and the columns that are not metrics on their
 * own, such as a count of workouts or one of your log ratings.
 */
export function useDayColumns(): Map<string, DayColumnInfo> {
  const c = core.value;
  const snapshot = viewSnapshot.value;
  const columns = useResource<DayColumnInfo[]>(c ? `daycolumns:${snapshot}` : null, () => c!.query.dayColumns(snapshot || undefined));
  return useMemo(() => new Map((columns.data ?? []).map((col) => [col.id, col])), [columns.data]);
}

export function useTones(): (metric: string | undefined) => Tone | undefined {
  const c = core.value;
  const snapshot = viewSnapshot.value;
  const metrics = useResource<MetricInfo[]>(c ? `metrics:${snapshot}` : null, () => c!.query.metrics());
  const columns = useDayColumns();
  return useMemo(() => {
    const family = new Map((metrics.data ?? []).map((m) => [m.id, m.family]));
    return (metric) => (metric ? colorForMetric(metric, family.get(metric) ?? columns.get(metric)?.family ?? "other") : undefined);
  }, [metrics.data, columns]);
}

/** The display name of a metric or day column, or the text itself when the core lists neither. */
export function useMetricName(): (metric: string) => string {
  const c = core.value;
  const snapshot = viewSnapshot.value;
  const metrics = useResource<MetricInfo[]>(c ? `metrics:${snapshot}` : null, () => c!.query.metrics());
  const columns = useDayColumns();
  return useMemo(() => {
    const label = new Map((metrics.data ?? []).map((m) => [m.id, m.label]));
    return (metric) => label.get(metric) ?? columns.get(metric)?.label ?? metric;
  }, [metrics.data, columns]);
}
