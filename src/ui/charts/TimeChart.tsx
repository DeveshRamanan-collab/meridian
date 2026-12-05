/**
 * One lane of data over time. Layers are drawn in order on a Canvas2D surface; the needle,
 * the range lens, zoom, pan and the keyboard come from the lane engine and are shared with
 * every other chart on the same `ChartLink`.
 *
 *   const link = createChartLink({ range, extent });
 *   <TimeChart link={link} title="Heart rate" ariaLabel="Heart rate, last 90 days"
 *     layers={[{ kind: "band", lo: 54, hi: 63, color: "heart" },
 *              { kind: "line", series, color: "heart", envelope: true }]} />
 *
 * The chart draws what it is given. When the visible window settles it calls
 * `onRangeSettled(range, widthPx)` so the owner can fetch a slice at a fitting resolution.
 */
import { useMemo } from "preact/hooks";
import type { CanonicalUnit, TimeRange, UtcSeconds } from "@/contracts";
import type { Palette } from "@/design/tokens";
import { unitLabel, type ValueFormat } from "@/ui/format";
import { ChartTable } from "./ChartTable";
import { Lane, type LensAction } from "./Lane";
import type { ChartLink } from "./link";
import { createTimePainter } from "./paint";
import type { Layer } from "./types";

export interface TimeChartProps {
  link: ChartLink;
  layers: Layer[];
  /** Height of the plot and its axis in CSS pixels. 168 by default, 84 when compact. */
  height?: number;
  title?: string;
  unit?: CanonicalUnit;
  format?: ValueFormat;
  yDomain?: [number, number] | "auto" | "zero";
  ariaLabel: string;
  /** Text summary for screen readers. */
  summary?: string;
  lensActions?: LensAction[];
  onLensAction?(id: string, range: TimeRange): void;
  /** Debounced: the owner refetches at the new resolution. */
  onRangeSettled?(range: TimeRange, widthPx: number): void;
  onPointClick?(t: UtcSeconds): void;
  /** A small multiple: no value axis, no legend, tighter spacing. */
  compact?: boolean;
  class?: string;
  /** Tick labels under the plot. Off for lanes that share a `TimeAxis`. */
  xAxis?: boolean;
  /** Width of the value-axis gutter, so stacked lanes line up. 44 by default. */
  gutter?: number;
  /** Hatch the spans where the first series has no data. On by default. */
  hatchGaps?: boolean;
  /** Controlled "View as table"; leave undefined to let the chart keep its own state. */
  table?: boolean;
  onTableChange?(on: boolean): void;
  /** The surface the chart sits on, for hollow marks. `bg2` (a flat panel) by default. */
  ground?: keyof Palette;
  /** Hide the legend when the title says it all. */
  legend?: boolean;
  /** The small line that says how the data is binned. A string replaces it, `false` hides it. */
  note?: string | false;
}

export function TimeChart(props: TimeChartProps) {
  const { link, layers, compact } = props;
  const xAxis = props.xAxis ?? !compact;
  const painter = useMemo(
    () => createTimePainter({ layers, zone: link.zone, unit: props.unit, format: props.format, yDomain: props.yDomain, xAxis, yAxis: !compact, hatchGaps: props.hatchGaps }),
    [layers, link.zone, props.unit, props.format, props.yDomain, xAxis, compact, props.hatchGaps],
  );
  const first = layers.find((l) => l.kind === "line" || l.kind === "bars");
  const unit = props.unit ?? (first && (first.kind === "line" || first.kind === "bars") ? first.series.unit : undefined);
  const height = props.height ?? (compact ? 84 : 168);
  return (
    <Lane
      link={link}
      painter={painter}
      height={height}
      pad={{ left: props.gutter ?? (compact ? 2 : 44), right: compact ? 2 : 10, top: 10, bottom: xAxis ? 24 : 4 }}
      ariaLabel={props.ariaLabel}
      summary={props.summary}
      title={props.title}
      unit={unit ? unitLabel(unit) : undefined}
      legend={props.legend === false || compact ? undefined : painter.legend}
      note={compact || props.note === false ? undefined : (props.note ?? painter.note)}
      ground={props.ground}
      compact={compact}
      class={props.class}
      table={props.table}
      onTableChange={props.onTableChange}
      renderTable={() => <ChartTable layers={layers} link={link} unit={props.unit} format={props.format} caption={`${props.title ?? props.ariaLabel}, as a table`} height={Math.max(height, 236)} />}
      lensActions={props.lensActions}
      onLensAction={props.onLensAction}
      onRangeSettled={props.onRangeSettled}
      onPointClick={props.onPointClick}
    />
  );
}
