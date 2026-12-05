/**
 * A small chart for a card or the evidence drawer: one metric over a few weeks, the engine's
 * usual value as a dashed rule, and the days in question on a faint backdrop. `MetricChart`
 * draws one value per day from the day table, or one bar per week when the claim is about
 * whole weeks (`step: "week"`). The usual value comes from the fact; nothing is worked out
 * here.
 */
import { useMemo } from "preact/hooks";
import type { CanonicalUnit, DayTable, IsoDate, Maturity, MetricId } from "@/contracts";
import type { Palette } from "@/design/tokens";
import { createChartLink, TimeChart, type ColorKey, type Layer } from "@/ui/charts";
import { metricFormat } from "@/ui/format";
import { Skeleton } from "@/ui/kit";
import { core, useResource } from "../core";
import { displayZone, viewSnapshot } from "../selection";
import { daySeries, daysRange, isDailyCount, marksMissingDays } from "./day-series";
import { WeekChart } from "./WeekChart";

export interface DayChartProps {
  metric: MetricId;
  from: IsoDate;
  to: IsoDate;
  /** What the line is when the day table has no name for it: "Sleep onset". */
  label: string;
  color: ColorKey;
  /** Which bins to draw: a value per day (the default) or the engine's summary of each week. */
  step?: "day" | "week";
  /** For weekly bins, how the values were arrived at (the day table says so itself for daily values). */
  maturity?: Maturity;
  /** The value the comparison was made against, in the metric's unit. */
  usual?: number | null;
  /** The unit `usual` is in. The rule is drawn only when it is the chart's unit. */
  usualUnit?: CanonicalUnit;
  usualLabel?: string;
  /** Draw nothing unless the day column has this unit: for a fact that is not a daily value of its metric. */
  onlyUnit?: CanonicalUnit;
  /** The days the claim is about. */
  focus?: { from: IsoDate; to: IsoDate; label?: string };
  height?: number;
  gutter?: number;
  ground?: keyof Palette;
  ariaLabel: string;
  onPointClick?(): void;
}

/** A daily or a weekly chart, as the claim's `step` says. */
export function MetricChart(props: DayChartProps) {
  return props.step === "week" ? <WeekChart {...props} /> : <DayChart {...props} />;
}

export function DayChart(props: DayChartProps) {
  const c = core.value;
  const zone = displayZone.value;
  const snapshot = viewSnapshot.value;
  const { metric, from, to } = props;
  const table = useResource<DayTable>(c ? `days:${snapshot}:${metric}:${from}:${to}` : null, () => c!.query.days({ from, to, columns: [metric], snapshot: snapshot ?? undefined }));
  const range = useMemo(() => daysRange(from, to, zone), [from, to, zone]);
  const link = useMemo(() => createChartLink({ range, extent: range, zone }), [range, zone]);
  const series = useMemo(() => (table.data ? daySeries(table.data, metric, zone) : null), [table.data, metric, zone]);
  const column = table.data?.info.find((c) => c.id === metric);
  const focus = props.focus;
  const bars = isDailyCount(column);
  const layers = useMemo<Layer[]>(() => {
    if (!series) return [];
    const out: Layer[] = [];
    if (focus) out.push({ kind: "span", range: daysRange(focus.from, focus.to, zone), label: focus.label });
    if (props.usual != null && Number.isFinite(props.usual) && (!props.usualUnit || props.usualUnit === series.unit)) out.push({ kind: "rule", value: props.usual, color: props.color, label: props.usualLabel ?? "your usual" });
    // A count of recorded events is a bar per day; everything else is a line through the days.
    if (bars) out.push({ kind: "bars", series, value: "last", color: props.color, label: column?.label ?? props.label, countNoun: "day" });
    else out.push({ kind: "line", series, color: props.color, label: column?.label ?? props.label, countNoun: "day" });
    return out;
  }, [series, bars, focus?.from, focus?.to, focus?.label, props.usual, props.usualUnit, props.usualLabel, props.color, props.label, column?.label, zone]);

  const height = props.height ?? 132;
  if (series && props.onlyUnit && props.onlyUnit !== series.unit) return null;
  if (table.loading && !series) return <Skeleton shape="block" height={height} label={`Loading ${props.label}`} />;
  if (table.error)
    return (
      <p class="t-12 c-3" role="status">
        The chart could not be loaded: {table.error.message}
      </p>
    );
  if (!series)
    return (
      <p class="t-12 c-3" role="status">
        No daily values for this in the chosen snapshot.
      </p>
    );
  return (
    <TimeChart
      link={link}
      layers={layers}
      height={height}
      gutter={props.gutter ?? 40}
      note={bars ? "one bar per day" : "one value per day"}
      // A day without a bar already says nothing was recorded; hatching it too would shout. So would hatching most of a chart.
      hatchGaps={!bars && marksMissingDays(series.count)}
      format={metricFormat(series.unit, column?.family)}
      ground={props.ground}
      ariaLabel={props.ariaLabel}
      onPointClick={props.onPointClick ? () => props.onPointClick!() : undefined}
    />
  );
}
