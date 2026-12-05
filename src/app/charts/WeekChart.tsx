/**
 * A chart of weekly values: one bar per week, each bar the engine's own summary of that week
 * (`evidence.metricStates`, one call for all the weeks), with the usual value as a dashed rule. Used when a fact is
 * about a whole week, such as workouts this week, where daily bars against a weekly "usual"
 * would compare different things (NOTES.md W6).
 */
import { useMemo } from "preact/hooks";
import type { MetricState } from "@/contracts";
import { createChartLink, TimeChart, type Layer } from "@/ui/charts";
import { metricFormat } from "@/ui/format";
import { Skeleton } from "@/ui/kit";
import { core, useResource } from "../core";
import { displayZone, viewSnapshot, weekRange } from "../selection";
import { useDayColumns } from "../tones";
import type { DayChartProps } from "./DayChart";
import { daysRange, weekSeries, weeksBetween } from "./day-series";

export function WeekChart(props: DayChartProps) {
  const c = core.value;
  const zone = displayZone.value;
  const snapshot = viewSnapshot.value;
  const { metric, from, to } = props;
  const weeks = useMemo(() => weeksBetween(from, to), [from, to]);
  const states = useResource<MetricState[]>(c ? `weekstates:${snapshot}:${metric}:${weeks.join(",")}` : null, async () => (await c!.evidence.metricStates({ weeks, metrics: [metric], snapshot: snapshot ?? undefined })).filter((s) => s.metric === metric));
  // The day table knows the column's name, unit and maturity.
  const column = useDayColumns().get(metric);
  const range = useMemo(() => ({ start: weekRange(weeks[0]!, zone).start, end: weekRange(weeks[weeks.length - 1]!, zone).end }), [weeks, zone]);
  const link = useMemo(() => createChartLink({ range, extent: range, zone }), [range, zone]);
  const unit = props.usualUnit ?? props.onlyUnit ?? column?.unit;
  const maturity = props.maturity ?? column?.maturity ?? "calculated";
  const label = column?.label ?? props.label;
  const series = useMemo(() => {
    if (!states.data || !unit) return null;
    const byWeek = new Map(states.data.map((s) => [s.week, s]));
    const rows = weeks.map((week) => ({ week, value: byWeek.get(week)?.value ?? null, coverage: byWeek.get(week)?.coverage ?? 0 }));
    if (!rows.some((r) => r.value !== null)) return null;
    return weekSeries(rows, { metric, snapshot: snapshot ?? "", unit, maturity }, (w) => weekRange(w, zone));
  }, [states.data, weeks, unit, metric, snapshot, zone, maturity]);
  const focus = props.focus;
  const layers = useMemo<Layer[]>(() => {
    if (!series) return [];
    const out: Layer[] = [];
    if (focus) out.push({ kind: "span", range: daysRange(focus.from, focus.to, zone), label: focus.label });
    if (props.usual != null && Number.isFinite(props.usual)) out.push({ kind: "rule", value: props.usual, color: props.color, label: props.usualLabel ?? "your usual" });
    out.push({ kind: "bars", series, value: "last", color: props.color, label, countNoun: "week" });
    return out;
  }, [series, focus?.from, focus?.to, focus?.label, props.usual, props.usualLabel, props.color, label, zone]);

  const height = props.height ?? 132;
  if (states.loading && !series) return <Skeleton shape="block" height={height} label={`Loading ${props.label}`} />;
  if (states.error)
    return (
      <p class="t-12 c-3" role="status">
        The chart could not be loaded: {states.error.message}
      </p>
    );
  if (!series)
    return (
      <p class="t-12 c-3" role="status">
        No weekly values for this in the chosen snapshot.
      </p>
    );
  return <TimeChart link={link} layers={layers} height={height} gutter={props.gutter ?? 40} note="one bar per week" format={metricFormat(series.unit, column?.family)} ground={props.ground} ariaLabel={props.ariaLabel} onPointClick={props.onPointClick ? () => props.onPointClick!() : undefined} />;
}
