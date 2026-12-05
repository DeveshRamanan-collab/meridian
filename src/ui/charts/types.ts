/**
 * Shared types of the chart kit: the layers a `TimeChart` draws, the geometry of a lane, and
 * the small interface (`LanePainter`) through which a lane's engine asks a chart to paint,
 * to say what can be snapped to and to describe the moment under the needle.
 */
import type { DayEvent, Maturity, SeriesSlice, TimeRange } from "@/contracts";
import type { FamilyColor, Palette } from "@/design/tokens";
import type { TimeScale } from "./scale";

/** A colour by name. Charts never take literal colours. */
export type ColorKey = FamilyColor | keyof Palette;

/** One thing drawn in a `TimeChart`. Layers are drawn in order. */
export type Layer =
  | {
      kind: "line";
      series: SeriesSlice;
      value?: "mean" | "last" | "sum" | "min" | "max";
      color: ColorKey;
      /** Defaults to `series.maturity`. Decides the line style, so meaning never rests on colour. */
      maturity?: Maturity;
      /** Fills from each bin's lowest to highest sample, so short peaks survive aggregation. */
      envelope?: boolean;
      label?: string;
      /** What `series.count` counts, for the readout: "sample" unless given. */
      countNoun?: string;
      /**
       * A bin's value belongs to the bin as a whole, as one night's sleep onset belongs to its day.
       * While many bins are on screen the line still runs through their middles. Once a bin is wide
       * (`flatAcrossBins`) the value is drawn flat across it, so two days are never joined by a slope.
       */
      whole?: boolean;
    }
  /** `whole`: as for a line. A whole bin's bar keeps a small gap however wide the bin is drawn (`barGap`). */
  | { kind: "bars"; series: SeriesSlice; value?: "sum" | "mean" | "last"; color: ColorKey; label?: string; countNoun?: string; whole?: boolean }
  /**
   * "Your normal", filled at 8%. Arrays hold one value per bin of width `step` starting at `t0`;
   * `starts`, when given, is the UTC start of each bin and wins, as for a series (local days
   * and weeks are not all the same length). A bin with no band is NaN and leaves a space.
   * `named: false` leaves the band's name off the plot, for a chart whose surroundings say
   * what the band is; the readout and the table still name it. `whole`: as for a line, the
   * band is drawn flat across each bin once a bin is wide.
   */
  | { kind: "band"; lo: number | Float64Array; hi: number | Float64Array; t0?: number; step?: number; starts?: ArrayLike<number>; color: ColorKey; label?: string; named?: boolean; whole?: boolean }
  /** One reference value across the lane, such as the usual value a comparison was made against: a dashed rule, named in the legend so it never covers data. */
  | { kind: "rule"; value: number; color: ColorKey; label?: string }
  /** The period a chart is about, such as the week under discussion: a faint backdrop, named in the legend. Not a selection and not a plan. */
  | { kind: "span"; range: TimeRange; label?: string }
  /** Anomalies: small rings, never dots. */
  | { kind: "rings"; points: { t: number; v: number; label?: string }[]; color: ColorKey }
  /** A forecast: a translucent fan at 12 to 35%, never a solid line. */
  | { kind: "fan"; t: Float64Array; lo: Float64Array; hi: Float64Array; mid?: Float64Array; label?: string }
  /** Planned things: dashed outlines, never filled. */
  | { kind: "plan"; blocks: { start: number; end: number; label?: string }[] }
  /** Markers along the top edge. */
  | { kind: "events"; events: DayEvent[] }
  /** Explicit "no data" spans. */
  | { kind: "hatch"; spans: TimeRange[] };

export type LineLayer = Extract<Layer, { kind: "line" }>;
export type BarsLayer = Extract<Layer, { kind: "bars" }>;

/** Where things are, in CSS pixels. The plot is the part that carries data. */
export interface Geometry {
  width: number;
  height: number;
  dpr: number;
  plot: { x: number; y: number; w: number; h: number };
  scale: TimeScale;
}

export interface PaintEnv {
  palette: Palette;
  night: boolean;
  /** True while the window is moving: skip the costly glow, it is redrawn once things settle. */
  fast: boolean;
  zone: string;
  /** The colour of the surface the chart sits on, for hollow marks and for dimming neighbours. */
  ground: string;
}

export type SwatchShape = "line" | "bar" | "band" | "rule" | "span" | "ring" | "fan" | "plan" | "dot" | "none";

export interface ReadoutRow {
  color: ColorKey;
  shape: SwatchShape;
  label: string;
  value: string;
  /** Smaller text after the value: a range, a sample count. */
  note?: string;
  maturity?: Maturity;
  /** Exact arithmetic is written in monospace. */
  mono?: boolean;
}

/** What the readout card says for one moment. `key` changes exactly when the content does. */
export interface Readout {
  key: string;
  title: string;
  rows: ReadoutRow[];
}

/** Points that the needle may snap to: `xs` in pixels from the left of the plot, ascending. */
export interface SnapPoints {
  xs: Float64Array;
  ts: Float64Array;
}

export interface LanePainter {
  /** Paints the data canvas. Called only when the window, size, theme or inputs change. */
  paint(ctx: CanvasRenderingContext2D, g: Geometry, env: PaintEnv): void;
  /** Data points for snapping within 10 px (14 px for touch). */
  snapPoints?(g: Geometry): SnapPoints | null;
  /** Anomaly and event markers for snapping within 14 px. */
  snapMarkers?(g: Geometry): SnapPoints | null;
  /** Marks at the needle, on the overlay. `bloom` runs 1 to 1.6; `k` is hover progress 0 to 1. */
  hover?(ctx: CanvasRenderingContext2D, g: Geometry, env: PaintEnv, t: number, bloom: number, k: number): void;
  /** The span of the hovered mark, when its neighbours should dim to 60%. */
  hoverSpan?(t: number): TimeRange | null;
  /** Card content at `t`, or null for no card. */
  readout?(t: number): Readout | null;
  /** Gridline positions in plot pixels, shown only while hovered. */
  gridY?(g: Geometry): number[];
  gridX?(g: Geometry): number[];
  /** Spans with no data, for the hatch. */
  hatch?(g: Geometry): TimeRange[];
  /** Seconds that one arrow key moves the needle. */
  keyStep(g: Geometry): number;
  /** The time the needle rests on for a bin, given any time inside it. */
  keySnap?(t: number): number;
}
