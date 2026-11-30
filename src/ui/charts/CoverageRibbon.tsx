/**
 * The coverage ribbon that sits under a Timeline lane (PLAN.md 11.6): a thin bar whose
 * opacity in each bin is the fraction of that bin with samples, read straight from
 * `series.coverage`. An empty bin is an empty stretch of track, so absence stays visible.
 */
import { useMemo } from "preact/hooks";
import type { SeriesSlice } from "@/contracts";
import type { Palette } from "@/design/tokens";
import { formatOf, formatPercent } from "@/ui/format";
import { DataTable } from "./ChartTable";
import { Lane } from "./Lane";
import type { ChartLink } from "./link";
import { binTitle } from "./paint";
import { tOf, xOf } from "./scale";
import { binAt, binCenter, binStart, describeStep, visibleBins } from "./series";
import { tableFromCoverage } from "./table";
import type { ColorKey, LanePainter } from "./types";

export interface CoverageRibbonProps {
  link: ChartLink;
  series: SeriesSlice;
  color?: ColorKey;
  /** Thickness of the bar in CSS pixels. */
  height?: number;
  title?: string;
  ariaLabel?: string;
  summary?: string;
  gutter?: number;
  class?: string;
  ground?: keyof Palette;
  /** Only the bar: no title, note or table switch. For a ribbon under a lane that already has a heading, where the page explains the ribbon once. */
  bare?: boolean;
}

function createCoveragePainter(series: SeriesSlice, color: ColorKey, zone: string): LanePainter {
  const n = series.coverage.length;
  return {
    paint(ctx, g, env) {
      const { plot } = g;
      const r = Math.min(4, plot.h / 2);
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(plot.x, plot.y, plot.w, plot.h, r);
      ctx.clip();
      ctx.fillStyle = env.palette[color];
      const pitch = series.step * g.scale.k;
      if (pitch >= 1) {
        const [i0, i1] = visibleBins(series, n, { start: g.scale.t0, end: g.scale.t1 });
        for (let i = i0; i <= i1; i++) {
          const c = series.coverage[i]!;
          if (!(c > 0)) continue;
          ctx.globalAlpha = Math.min(1, c);
          ctx.fillRect(xOf(g.scale, binStart(series, i)), plot.y, pitch + 0.25, plot.h);
        }
      } else {
        // More bins than pixels: each pixel column shows the bin under its centre.
        for (let x = 0; x < plot.w; x++) {
          const i = binAt(series, tOf(g.scale, plot.x + x + 0.5));
          const c = i >= 0 && i < n ? series.coverage[i]! : 0;
          if (!(c > 0)) continue;
          ctx.globalAlpha = Math.min(1, c);
          ctx.fillRect(plot.x + x, plot.y, 1, plot.h);
        }
      }
      ctx.restore();
      ctx.strokeStyle = env.palette.lineStrong;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(plot.x + 0.5, plot.y + 0.5, plot.w - 1, plot.h - 1, r);
      ctx.stroke();
    },

    readout(t) {
      const i = binAt(series, t);
      if (i < 0 || i >= n) return null;
      return {
        key: `c${i}`,
        title: binTitle(binStart(series, i), series.step, zone),
        rows: [{ color, shape: "bar", label: "Covered", value: formatPercent(series.coverage[i]!), note: formatOf(series.count[i]!, undefined, "sample") }],
      };
    },

    keyStep() {
      return series.step;
    },

    keySnap(t) {
      return binCenter(series, binAt(series, t));
    },
  };
}

export function CoverageRibbon(props: CoverageRibbonProps) {
  const { link, series } = props;
  const color = props.color ?? "neutral";
  const painter = useMemo(() => createCoveragePainter(series, color, link.zone), [series, color, link.zone]);
  const thickness = props.height ?? 10;
  const title = props.title ?? "Coverage";
  return (
    <Lane
      link={link}
      painter={painter}
      height={thickness + 8}
      pad={{ left: props.gutter ?? 44, right: 10, top: 4, bottom: 4 }}
      ariaLabel={props.ariaLabel ?? `${title}: the fraction of each bin that has samples`}
      summary={props.summary}
      title={props.bare ? undefined : title}
      note={props.bare ? undefined : `opacity is the fraction of each ${describeStep(series.step).replace(" bins", " bin")} with samples`}
      card={props.bare ? "none" : "above"}
      ground={props.ground}
      class={props.class}
      renderTable={props.bare ? undefined : () => <DataTable data={tableFromCoverage(series, { zone: link.zone, range: link.range.value })} caption={`${title}, as a table`} height={200} />}
    />
  );
}
