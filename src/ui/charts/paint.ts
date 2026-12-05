/**
 * The painter behind `TimeChart`: turns layers into marks on a Canvas2D context.
 *
 * It draws what it is given and nothing else: the only arithmetic on data is `sum / count`
 * for a bin's own mean and the fitting of an axis to the values. Each of the seven evidence
 * kinds has its own stroke (`strokeSeries`), bands are filled at 8%, anomalies are rings,
 * forecasts are fans, plans are dashed outlines, and a bin without samples leaves a real gap.
 */
import type { CanonicalUnit, Maturity, TimeRange } from "@/contracts";
import { canvasFont, withAlpha } from "@/design/tokens";
import { formatDay, formatDuration, formatInstant, formatNumber, formatOf, formatRange, formatValue, formatValueRange, type ValueFormat } from "@/ui/format";
import { isoDate, localDayOf } from "@/util/tz";
import { MATURITY } from "./maturity";
import { clamp, crisp, distinctTicks, DURATION_LADDER, niceDomain, xOf, yOf, type ValueScale } from "./scale";
import { aggregationLabel, barGap, binAt, binCenter, binStart, bridgeBins, emptySpans, flatAcrossBins, runs, selectValues, singleRadius, visibleBins, type Run, type ValueKind } from "./series";
import { timeTicks, type TimeTick } from "./ticks";
import type { BarsLayer, ColorKey, Geometry, LanePainter, Layer, LineLayer, PaintEnv, Readout, ReadoutRow, SnapPoints, SwatchShape } from "./types";

export interface TimePainterOptions {
  layers: Layer[];
  zone: string;
  unit?: CanonicalUnit;
  /** How values are written where the unit alone does not say; its `axis` and `range` forms are used for ticks and for a low and a high. */
  format?: ValueFormat;
  yDomain?: [number, number] | "auto" | "zero";
  /** Tick labels under the plot. */
  xAxis?: boolean;
  /** Value labels in the left gutter. */
  yAxis?: boolean;
  /** Hatch the empty spans of the first series. */
  hatchGaps?: boolean;
}

export interface LegendItem {
  color: ColorKey;
  shape: SwatchShape;
  label: string;
  maturity?: Maturity;
}

export interface TimePainter extends LanePainter {
  /** "1-hour bins, mean, min–max envelope": the aggregation in use. */
  note: string;
  legend: LegendItem[];
  domain: [number, number];
}

interface Prepared {
  layer: LineLayer | BarsLayer;
  kind: ValueKind;
  values: Float64Array;
  maturity: Maturity;
  label: string;
}

const NDASH = "–";

/** How a bin is named in a readout or a table: an instant, a day, or a span of days. */
export function binTitle(t: number, step: number, zone: string): string {
  if (step >= 7 * 86400) return formatRange({ start: t, end: t + step }, zone);
  if (step >= 86400) return formatDay(isoDate(localDayOf(zone, t + step / 2)));
  if (step >= 300) return formatRange({ start: t, end: t + step }, zone);
  return formatInstant(t, zone);
}

export function layerLabel(layer: Layer): string {
  switch (layer.kind) {
    case "line":
    case "bars":
      return layer.label ?? layer.series.metric;
    case "band":
      return layer.label ?? "your normal";
    case "rule":
      return layer.label ?? "your usual";
    case "span":
      return layer.label ?? "This period";
    case "rings":
      return "Unusual for you";
    case "fan":
      return layer.label ?? "Forecast";
    case "plan":
      return "Planned";
    case "events":
      return "Events";
    case "hatch":
      return "No data";
  }
}

function bandAt(v: number | Float64Array, i: number): number {
  return typeof v === "number" ? v : i >= 0 && i < v.length ? v[i]! : NaN;
}

// ───────────────────────────────────────────────────────────── strokes per evidence kind

let filterWorks: boolean | null = null;

function glow(ctx: CanvasRenderingContext2D, path: Path2D, color: string, env: PaintEnv): void {
  if (env.fast) return;
  if (filterWorks === null) filterWorks = typeof ctx.filter === "string";
  ctx.save();
  ctx.strokeStyle = withAlpha(color, env.night ? 0.2 : 0.12);
  ctx.lineWidth = 5;
  if (filterWorks) ctx.filter = "blur(4px)";
  else {
    ctx.shadowColor = ctx.strokeStyle;
    ctx.shadowBlur = 8;
  }
  ctx.stroke(path);
  ctx.restore();
}

function diamond(path: Path2D, x: number, y: number, s: number): void {
  path.moveTo(x, y - s);
  path.lineTo(x + s, y);
  path.lineTo(x, y + s);
  path.lineTo(x - s, y);
  path.closePath();
}

function star(path: Path2D, x: number, y: number, r: number): void {
  const inner = r * 0.36;
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4 - Math.PI / 2;
    const rr = k % 2 === 0 ? r : inner;
    const px = x + Math.cos(a) * rr;
    const py = y + Math.sin(a) * rr;
    if (k === 0) path.moveTo(px, py);
    else path.lineTo(px, py);
  }
  path.closePath();
}

/**
 * Strokes one series in the style of its evidence kind (PLAN.md 11.5):
 * recorded is a solid line with a glow; a device estimate adds a fine dotted halo; exact
 * arithmetic is a stepped line with no decoration; a calculated quantity is a thin line with
 * outlined diamonds; an association is dashed; an experiment result carries stars and a badge;
 * a forecast is translucent and dotted, never solid.
 */
function strokeSeries(
  ctx: CanvasRenderingContext2D,
  g: Geometry,
  env: PaintEnv,
  color: string,
  maturity: Maturity,
  px: Float64Array,
  py: Float64Array,
  rs: Run[],
  first: number,
  pitch: number,
  badge?: string,
  /** The left edge of each bin and the right edge of the last, when each value is drawn flat across its bin whatever the maturity. */
  edges?: Float64Array,
): void {
  const stepped = maturity === "exact_arithmetic" || !!edges;
  const half = pitch / 2;
  const dot = singleRadius(pitch);
  const path = new Path2D();
  const singles = new Path2D();
  let anySingle = false;
  for (const r of rs) {
    const a = r.from - first;
    const b = r.to - first;
    if (edges) {
      // One flat stroke a bin, a pixel short of each end. Nothing joins two bins: a night's value does not turn into
      // the next night's at midnight, and a riser at the edge of the plot would read as a frame.
      for (let j = a; j <= b; j++) {
        if (Number.isNaN(py[j]!)) continue;
        const inset = Math.min(1, (edges[j + 1]! - edges[j]!) / 4);
        path.moveTo(edges[j]! + inset, py[j]!);
        path.lineTo(edges[j + 1]! - inset, py[j]!);
      }
    } else if (stepped) {
      path.moveTo(px[a]! - half, py[a]!);
      for (let j = a; j <= b; j++) {
        if (Number.isNaN(py[j]!)) continue;
        path.lineTo(px[j]! - half, py[j]!);
        path.lineTo(px[j]! + half, py[j]!);
      }
    } else if (a === b) {
      singles.moveTo(px[a]! + dot, py[a]!);
      singles.arc(px[a]!, py[a]!, dot, 0, Math.PI * 2);
      anySingle = true;
    } else {
      path.moveTo(px[a]!, py[a]!);
      for (let j = a + 1; j <= b; j++) if (!Number.isNaN(py[j]!)) path.lineTo(px[j]!, py[j]!);
    }
  }
  ctx.save();
  ctx.lineJoin = stepped ? "miter" : "round";
  ctx.lineCap = "round";
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.5;

  const markers = (minGap: number, draw: (p: Path2D, x: number, y: number) => void): Path2D => {
    const stride = Math.max(1, Math.ceil(minGap / Math.max(0.01, pitch)));
    const p = new Path2D();
    for (let j = 0; j < px.length; j++) {
      if ((j + first) % stride !== 0 || Number.isNaN(py[j]!)) continue;
      draw(p, px[j]!, py[j]!);
    }
    return p;
  };

  switch (maturity) {
    case "recorded_event":
      glow(ctx, path, color, env);
      ctx.stroke(path);
      break;
    case "device_estimate": {
      glow(ctx, path, color, env);
      ctx.stroke(path);
      // The halo: the same path as two rows of fine dots, one above and one below the line.
      ctx.save();
      ctx.strokeStyle = withAlpha(color, 0.62);
      ctx.lineWidth = 1.1;
      ctx.setLineDash([0.1, 3.4]);
      for (const dy of [-3.5, 3.5]) {
        ctx.save();
        ctx.translate(0, dy);
        ctx.stroke(path);
        ctx.restore();
      }
      ctx.restore();
      break;
    }
    case "exact_arithmetic":
      ctx.lineCap = "butt";
      ctx.stroke(path);
      break;
    case "calculated": {
      ctx.lineWidth = 1;
      ctx.strokeStyle = withAlpha(color, 0.8);
      ctx.stroke(path);
      const marks = markers(13, (p, x, y) => diamond(p, x, y, 3.6));
      ctx.fillStyle = env.ground;
      ctx.fill(marks);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.25;
      ctx.lineJoin = "miter";
      ctx.stroke(marks);
      break;
    }
    case "association":
      ctx.lineCap = "butt";
      ctx.setLineDash([6, 4]);
      ctx.stroke(path);
      break;
    case "experiment_result": {
      glow(ctx, path, color, env);
      ctx.stroke(path);
      ctx.fillStyle = color;
      ctx.fill(markers(16, (p, x, y) => star(p, x, y, 4.6)));
      break;
    }
    case "forecast":
      ctx.strokeStyle = withAlpha(color, 0.35);
      ctx.lineWidth = 2.4;
      ctx.setLineDash([0.1, 4.6]);
      ctx.stroke(path);
      break;
  }
  if (anySingle && !stepped) {
    ctx.setLineDash([]);
    ctx.fillStyle = maturity === "forecast" ? withAlpha(color, 0.35) : color;
    ctx.fill(singles);
  }
  ctx.restore();

  if (maturity === "experiment_result" && badge) {
    let j = px.length - 1;
    while (j >= 0 && (Number.isNaN(py[j]!) || px[j]! > g.plot.x + g.plot.w - 4)) j--;
    if (j >= 0) drawBadge(ctx, g, env, color, badge, px[j]!, py[j]!);
  }
}

function drawBadge(ctx: CanvasRenderingContext2D, g: Geometry, env: PaintEnv, color: string, text: string, x: number, y: number): void {
  ctx.save();
  ctx.font = canvasFont(11, 600);
  const w = Math.min(g.plot.w - 8, ctx.measureText(text).width + 30);
  const h = 20;
  // Above and to the left of the last point when there is room there, otherwise below it.
  const bx = clamp(x - w - 4, g.plot.x + 2, g.plot.x + g.plot.w - w - 2);
  const by = clamp(y - h - 12 >= g.plot.y ? y - h - 12 : y + 14, g.plot.y + 1, g.plot.y + g.plot.h - h - 2);
  ctx.beginPath();
  ctx.roundRect(bx, by, w, h, h / 2);
  ctx.fillStyle = env.ground;
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.stroke();
  const s = new Path2D();
  star(s, bx + 11, by + h / 2, 4.2);
  ctx.fillStyle = color;
  ctx.fill(s);
  ctx.fillStyle = env.palette.text1;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText(text, bx + 20, by + h / 2 + 0.5, w - 26);
  ctx.restore();
}

// ───────────────────────────────────────────────────────────── the painter

export function createTimePainter(opts: TimePainterOptions): TimePainter {
  const { layers, zone } = opts;
  const prepared = new Map<Layer, Prepared>();
  for (const layer of layers) {
    if (layer.kind !== "line" && layer.kind !== "bars") continue;
    const kind: ValueKind = layer.value ?? (layer.kind === "bars" ? "sum" : "mean");
    prepared.set(layer, {
      layer,
      kind,
      values: selectValues(layer.series, kind),
      maturity: layer.kind === "line" ? (layer.maturity ?? layer.series.maturity) : layer.series.maturity,
      label: layerLabel(layer),
    });
  }
  const primary = [...prepared.values()][0] ?? null;
  const hasBars = layers.some((l) => l.kind === "bars");
  /**
   * How many empty bins a layer's line crosses (`bridgeBins`): the space between two readings
   * a few minutes apart is the device's rhythm, not a gap. Only a line through the middles of
   * its bins does this; a stepped line and a whole bin's value belong to their bins.
   */
  const bridgeOf = (p: Prepared): number => (p.layer.kind === "line" && !p.layer.whole && p.maturity !== "exact_arithmetic" ? bridgeBins(p.layer.series.step) : 0);
  const unitOf = (p: Prepared | null): CanonicalUnit => opts.unit ?? p?.layer.series.unit ?? "none";
  const fmt = (v: number, p: Prepared | null = primary): string => (opts.format ? opts.format(v) : formatValue(v, unitOf(p)));
  /** A low and a high as one phrase, both ends written alike: "54–56 bpm", not "54–56 bpm" for one unit and "7.2k–9,812" for another. */
  const rangeFmt = (lo: number, hi: number): string => (opts.format ? (opts.format.range?.(lo, hi) ?? `${opts.format(lo)}${NDASH}${opts.format(hi)}`) : formatValueRange(lo, hi, unitOf(primary)));
  const axisFmt = (v: number): string => {
    if (opts.format) return (opts.format.axis ?? opts.format)(v);
    const unit = unitOf(primary);
    if (unit === "min") return formatDuration(v, { short: true });
    // Large counts share one unit down the axis: "5k", "10k", never "5,000" beside "10.0k".
    if (domain[1] >= 10_000 && (unit === "count" || unit === "kcal" || unit === "none")) {
      return v === 0 ? "0" : `${formatNumber(v / 1000, Number.isInteger(v / 1000) ? 0 : 1)}k`;
    }
    // A distance axis says its unit on every tick, because one lane is in metres and the next in kilometres.
    if (unit === "m") {
      if (domain[1] >= 1000) return v === 0 ? "0" : `${formatNumber(v / 1000, Number.isInteger(v / 1000) ? 0 : 1)}\u00a0km`;
      return formatValue(v, unit, { digits: domain[1] < 10 ? 2 : 0 });
    }
    return formatValue(v, unit, { bare: true });
  };
  const ladder = unitOf(primary) === "min" || unitOf(primary) === "clock" ? DURATION_LADDER : undefined;

  // The value axis is fitted to everything that will be drawn.
  let lo = Infinity;
  let hi = -Infinity;
  const see = (v: number) => {
    if (!Number.isFinite(v)) return;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  };
  for (const layer of layers) {
    if (layer.kind === "line" || layer.kind === "bars") {
      const p = prepared.get(layer)!;
      p.values.forEach(see);
      if (layer.kind === "line" && layer.envelope) {
        const s = layer.series;
        for (let i = 0; i < s.count.length; i++) {
          if (s.count[i] === 0) continue;
          see(s.min[i]!);
          see(s.max[i]!);
        }
      }
    } else if (layer.kind === "band") {
      for (const v of [layer.lo, layer.hi]) typeof v === "number" ? see(v) : v.forEach(see);
    } else if (layer.kind === "rule") {
      see(layer.value);
    } else if (layer.kind === "rings") {
      for (const pt of layer.points) see(pt.v);
    } else if (layer.kind === "fan") {
      layer.lo.forEach(see);
      layer.hi.forEach(see);
    }
  }
  const zero = opts.yDomain === "zero" || (opts.yDomain !== undefined && opts.yDomain !== "auto" ? false : hasBars);
  const domain: [number, number] = Array.isArray(opts.yDomain) ? [opts.yDomain[0], opts.yDomain[1]] : niceDomain(lo, hi, 5, zero, ladder);
  /** Nothing to fit an axis to: the domain is a placeholder, so no numbers are written on it. */
  const unfitted = !Array.isArray(opts.yDomain) && !Number.isFinite(lo);

  const gaps: TimeRange[] = [];
  // A space the line crosses is not hatched: the hatch starts where the line breaks.
  if (opts.hatchGaps !== false && primary) gaps.push(...emptySpans(primary.values, primary.layer.series, bridgeOf(primary) + 1));
  for (const layer of layers) if (layer.kind === "hatch") gaps.push(...layer.spans);

  const legend: LegendItem[] = [];
  for (const layer of layers) {
    if (layer.kind === "line") legend.push({ color: layer.color, shape: "line", label: layerLabel(layer), maturity: prepared.get(layer)!.maturity });
    else if (layer.kind === "bars") legend.push({ color: layer.color, shape: "bar", label: layerLabel(layer), maturity: prepared.get(layer)!.maturity });
    else if (layer.kind === "band") legend.push({ color: layer.color, shape: "band", label: layerLabel(layer) });
    else if (layer.kind === "rule") legend.push({ color: layer.color, shape: "rule", label: layerLabel(layer) });
    else if (layer.kind === "span" && layer.label) legend.push({ color: "text2", shape: "span", label: layer.label });
    else if (layer.kind === "rings") legend.push({ color: layer.color, shape: "ring", label: "unusual for you" });
    else if (layer.kind === "fan") legend.push({ color: "forecast", shape: "fan", label: layerLabel(layer), maturity: "forecast" });
    else if (layer.kind === "plan") legend.push({ color: "plan", shape: "plan", label: "planned" });
  }
  const firstLine = layers.find((l): l is LineLayer => l.kind === "line");
  const note = primary ? aggregationLabel(primary.layer.series.step, primary.kind, !!firstLine?.envelope && firstLine === primary.layer) : "";

  let ys: ValueScale = { d0: domain[0], d1: domain[1], y0: 1, y1: 0 };
  let yTicks: number[] = [];
  let xTicks: TimeTick[] = [];
  let bandLabels: { text: string; x: number; y: number; color: string }[] = [];

  // ── layers

  function paintLine(ctx: CanvasRenderingContext2D, g: Geometry, env: PaintEnv, layer: LineLayer): void {
    const p = prepared.get(layer)!;
    const s = layer.series;
    const n = s.count.length;
    const [i0, i1] = visibleBins(s, n, { start: g.scale.t0, end: g.scale.t1 });
    if (i1 < i0) return;
    const len = i1 - i0 + 1;
    const px = new Float64Array(len);
    const py = new Float64Array(len);
    for (let j = 0; j < len; j++) {
      px[j] = xOf(g.scale, binCenter(s, i0 + j));
      py[j] = yOf(ys, p.values[i0 + j]!);
    }
    const rs = runs(p.values, i0, i1, bridgeOf(p));
    const color = env.palette[layer.color];
    const pitch = s.step * g.scale.k;
    // A whole bin's value with few bins on screen: flat from the bin's start to its end.
    let edges: Float64Array | undefined;
    if (flatAcrossBins(layer.whole, s.step, { start: g.scale.t0, end: g.scale.t1 })) {
      edges = new Float64Array(len + 1);
      for (let j = 0; j <= len; j++) edges[j] = xOf(g.scale, binStart(s, i0 + j));
    }
    if (layer.envelope) {
      ctx.fillStyle = withAlpha(color, p.maturity === "forecast" ? 0.12 : 0.14);
      ctx.beginPath();
      for (const r of rs) {
        if (edges) {
          for (let i = r.from; i <= r.to; i++) {
            if (s.count[i]! > 0) ctx.rect(edges[i - i0]!, yOf(ys, s.max[i]!), edges[i - i0 + 1]! - edges[i - i0]!, yOf(ys, s.min[i]!) - yOf(ys, s.max[i]!));
          }
          continue;
        }
        if (r.from === r.to) {
          ctx.rect(px[r.from - i0]! - 0.75, yOf(ys, s.max[r.from]!), 1.5, yOf(ys, s.min[r.from]!) - yOf(ys, s.max[r.from]!));
          continue;
        }
        ctx.moveTo(px[r.from - i0]!, yOf(ys, s.max[r.from]!));
        for (let i = r.from + 1; i <= r.to; i++) if (s.count[i]! > 0) ctx.lineTo(px[i - i0]!, yOf(ys, s.max[i]!));
        for (let i = r.to; i >= r.from; i--) if (s.count[i]! > 0) ctx.lineTo(px[i - i0]!, yOf(ys, s.min[i]!));
        ctx.closePath();
      }
      ctx.fill();
    }
    strokeSeries(ctx, g, env, color, p.maturity, px, py, rs, i0, pitch, layer.label, edges);
  }

  function barRect(g: Geometry, s: { t0: number; step: number }, i: number, v: number, whole?: boolean): { x: number; y: number; w: number; h: number; r: number } {
    const pitch = s.step * g.scale.k;
    const gap = barGap(pitch, whole);
    const w = Math.max(1, pitch - gap);
    const x = xOf(g.scale, binStart(s, i)) + gap / 2;
    const base = yOf(ys, clamp(0, ys.d0, ys.d1));
    const y = yOf(ys, v);
    const top = Math.min(y, base - 1);
    return { x, y: top, w, h: Math.max(1, base - top), r: w >= 24 ? 4 : w >= 6 ? Math.min(3, w / 3) : 0 };
  }

  function paintBars(ctx: CanvasRenderingContext2D, g: Geometry, env: PaintEnv, layer: BarsLayer): void {
    const p = prepared.get(layer)!;
    const s = layer.series;
    const [i0, i1] = visibleBins(s, s.count.length, { start: g.scale.t0, end: g.scale.t1 });
    ctx.beginPath();
    for (let i = i0; i <= i1; i++) {
      const v = p.values[i]!;
      if (!Number.isFinite(v)) continue;
      const b = barRect(g, s, i, v, layer.whole);
      if (b.r > 0) ctx.roundRect(b.x, b.y, b.w, b.h, [b.r, b.r, 0, 0]);
      else ctx.rect(b.x, b.y, b.w, b.h);
    }
    ctx.fillStyle = withAlpha(env.palette[layer.color], 0.82);
    ctx.fill();
  }

  function paintBand(ctx: CanvasRenderingContext2D, g: Geometry, env: PaintEnv, layer: Extract<Layer, { kind: "band" }>): void {
    const color = env.palette[layer.color];
    const fill = withAlpha(color, 0.08);
    const edge = withAlpha(color, 0.26);
    let labelX = g.plot.x + 6;
    let labelY = NaN;
    ctx.lineWidth = 1;
    if (typeof layer.lo === "number" && typeof layer.hi === "number") {
      const top = yOf(ys, layer.hi);
      const bottom = yOf(ys, layer.lo);
      ctx.fillStyle = fill;
      ctx.fillRect(g.plot.x, top, g.plot.w, bottom - top);
      ctx.strokeStyle = edge;
      ctx.beginPath();
      for (const y of [top, bottom]) {
        ctx.moveTo(g.plot.x, crisp(y, g.dpr));
        ctx.lineTo(g.plot.x + g.plot.w, crisp(y, g.dpr));
      }
      ctx.stroke();
      labelY = top;
    } else {
      const ref = { t0: layer.t0 ?? primary?.layer.series.t0 ?? g.scale.t0, step: layer.step ?? primary?.layer.series.step ?? 86400, starts: layer.starts };
      const n = Math.max(typeof layer.lo === "number" ? 0 : layer.lo.length, typeof layer.hi === "number" ? 0 : layer.hi.length);
      const [i0, i1] = visibleBins(ref, n, { start: g.scale.t0, end: g.scale.t1 });
      const both = new Float64Array(Math.max(0, i1 - i0 + 1));
      for (let j = 0; j < both.length; j++) both[j] = bandAt(layer.lo, i0 + j) + bandAt(layer.hi, i0 + j);
      const half = (ref.step * g.scale.k) / 2;
      // A whole bin's range with few bins on screen: flat from the bin's start to its end, as its line or bar is.
      const flat = flatAcrossBins(layer.whole, ref.step, { start: g.scale.t0, end: g.scale.t1 });
      ctx.fillStyle = fill;
      ctx.strokeStyle = edge;
      for (const r of runs(both)) {
        const xa = flat ? xOf(g.scale, binStart(ref, i0 + r.from)) : xOf(g.scale, binCenter(ref, i0 + r.from)) - half;
        const xb = flat ? xOf(g.scale, binStart(ref, i0 + r.to + 1)) : xOf(g.scale, binCenter(ref, i0 + r.to)) + half;
        const upper = new Path2D();
        const lower = new Path2D();
        const area = new Path2D();
        upper.moveTo(xa, yOf(ys, bandAt(layer.hi, i0 + r.from)));
        lower.moveTo(xa, yOf(ys, bandAt(layer.lo, i0 + r.from)));
        area.moveTo(xa, yOf(ys, bandAt(layer.hi, i0 + r.from)));
        if (flat) {
          // Each edge steps at the bin's boundary; the area is one rectangle a bin.
          for (let j = r.from; j <= r.to; j++) {
            const x0 = xOf(g.scale, binStart(ref, i0 + j));
            const x1 = xOf(g.scale, binStart(ref, i0 + j + 1));
            const top = yOf(ys, bandAt(layer.hi, i0 + j));
            const bottom = yOf(ys, bandAt(layer.lo, i0 + j));
            upper.lineTo(x0, top);
            upper.lineTo(x1, top);
            lower.lineTo(x0, bottom);
            lower.lineTo(x1, bottom);
            area.rect(x0, top, x1 - x0, bottom - top);
          }
        } else {
          for (let j = r.from; j <= r.to; j++) {
            const x = xOf(g.scale, binCenter(ref, i0 + j));
            upper.lineTo(x, yOf(ys, bandAt(layer.hi, i0 + j)));
            lower.lineTo(x, yOf(ys, bandAt(layer.lo, i0 + j)));
            area.lineTo(x, yOf(ys, bandAt(layer.hi, i0 + j)));
          }
          upper.lineTo(xb, yOf(ys, bandAt(layer.hi, i0 + r.to)));
          lower.lineTo(xb, yOf(ys, bandAt(layer.lo, i0 + r.to)));
          area.lineTo(xb, yOf(ys, bandAt(layer.hi, i0 + r.to)));
          area.lineTo(xb, yOf(ys, bandAt(layer.lo, i0 + r.to)));
          for (let j = r.to; j >= r.from; j--) area.lineTo(xOf(g.scale, binCenter(ref, i0 + j)), yOf(ys, bandAt(layer.lo, i0 + j)));
          area.lineTo(xa, yOf(ys, bandAt(layer.lo, i0 + r.from)));
          area.closePath();
        }
        ctx.fill(area);
        ctx.stroke(upper);
        ctx.stroke(lower);
        if (Number.isNaN(labelY) && xb > g.plot.x + 60) {
          // Label the band where it first has room: at the left of the plot or of the run.
          const j = clamp(binAt(ref, g.scale.t0 + 40 / g.scale.k) - i0, r.from, r.to);
          labelX = Math.max(g.plot.x + 6, xa + 6);
          labelY = yOf(ys, bandAt(layer.hi, i0 + j));
        }
      }
    }
    if (!Number.isNaN(labelY) && layer.named !== false) {
      // Written after every layer is drawn, so a line or an envelope never covers the words.
      bandLabels.push({ text: layerLabel(layer), x: labelX, y: labelY - 6 < g.plot.y + 12 ? labelY + 15 : labelY - 6, color });
    }
  }

  function paintSpan(ctx: CanvasRenderingContext2D, g: Geometry, env: PaintEnv, layer: Extract<Layer, { kind: "span" }>): void {
    if (layer.range.end < g.scale.t0 || layer.range.start > g.scale.t1) return;
    const x0 = Math.max(g.plot.x, xOf(g.scale, layer.range.start));
    const x1 = Math.min(g.plot.x + g.plot.w, xOf(g.scale, layer.range.end));
    if (x1 - x0 < 2) return;
    ctx.fillStyle = withAlpha(env.palette.text1, env.night ? 0.055 : 0.045);
    ctx.beginPath();
    ctx.roundRect(x0, g.plot.y, x1 - x0, g.plot.h, 4);
    ctx.fill();
  }

  function paintRule(ctx: CanvasRenderingContext2D, g: Geometry, env: PaintEnv, layer: Extract<Layer, { kind: "rule" }>): void {
    if (!Number.isFinite(layer.value)) return;
    const color = env.palette[layer.color];
    const y = crisp(yOf(ys, layer.value), g.dpr);
    ctx.save();
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = withAlpha(color, 0.62);
    ctx.beginPath();
    ctx.moveTo(g.plot.x, y);
    ctx.lineTo(g.plot.x + g.plot.w, y);
    ctx.stroke();
    ctx.restore();
  }

  function paintBandLabels(ctx: CanvasRenderingContext2D, env: PaintEnv): void {
    ctx.font = canvasFont(11, 500);
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    for (const l of bandLabels) {
      // A patch of the surface behind the words keeps them readable over whatever is there.
      ctx.fillStyle = withAlpha(env.ground, 0.82);
      ctx.beginPath();
      ctx.roundRect(l.x - 4, l.y - 11, ctx.measureText(l.text).width + 8, 15, 4);
      ctx.fill();
      ctx.fillStyle = l.color;
      ctx.fillText(l.text, l.x, l.y);
    }
  }

  function paintRings(ctx: CanvasRenderingContext2D, g: Geometry, env: PaintEnv, layer: Extract<Layer, { kind: "rings" }>): void {
    const color = env.palette[layer.color];
    const path = new Path2D();
    for (const pt of layer.points) {
      if (pt.t < g.scale.t0 || pt.t > g.scale.t1 || !Number.isFinite(pt.v)) continue;
      const x = xOf(g.scale, pt.t);
      const y = yOf(ys, pt.v);
      path.moveTo(x + 4.5, y);
      path.arc(x, y, 4.5, 0, Math.PI * 2);
    }
    ctx.fillStyle = env.ground;
    ctx.fill(path);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.stroke(path);
  }

  function paintFan(ctx: CanvasRenderingContext2D, g: Geometry, env: PaintEnv, layer: Extract<Layer, { kind: "fan" }>): void {
    const n = Math.min(layer.t.length, layer.lo.length, layer.hi.length);
    if (n < 2) return;
    const color = env.palette.forecast;
    // Nested bands whose overlap runs smoothly from 12% at the edge to 35% at the centre.
    const bands: [number, number][] = [];
    let below = 0;
    for (let j = 0; j < 7; j++) {
      const target = 0.12 + (0.23 * j) / 6;
      bands.push([1 - j / 7.5, 1 - (1 - target) / (1 - below)]);
      below = target;
    }
    for (const [f, alpha] of bands) {
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const mid = layer.mid ? layer.mid[i]! : (layer.lo[i]! + layer.hi[i]!) / 2;
        const y = yOf(ys, mid + (layer.hi[i]! - mid) * f);
        const x = xOf(g.scale, layer.t[i]!);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      for (let i = n - 1; i >= 0; i--) {
        const mid = layer.mid ? layer.mid[i]! : (layer.lo[i]! + layer.hi[i]!) / 2;
        ctx.lineTo(xOf(g.scale, layer.t[i]!), yOf(ys, mid + (layer.lo[i]! - mid) * f));
      }
      ctx.closePath();
      ctx.fillStyle = withAlpha(color, alpha);
      ctx.fill();
    }
  }

  function paintPlan(ctx: CanvasRenderingContext2D, g: Geometry, env: PaintEnv, layer: Extract<Layer, { kind: "plan" }>): void {
    const color = env.palette.plan;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 4]);
    ctx.font = canvasFont(11, 500);
    ctx.fillStyle = color;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    for (const b of layer.blocks) {
      if (b.end < g.scale.t0 || b.start > g.scale.t1) continue;
      const x0 = xOf(g.scale, b.start);
      const x1 = xOf(g.scale, b.end);
      if (x1 - x0 < 3) continue;
      ctx.beginPath();
      ctx.roundRect(crisp(x0, g.dpr), crisp(g.plot.y + 3, g.dpr), x1 - x0 - 1, g.plot.h - 7, Math.min(6, (x1 - x0) / 3));
      ctx.stroke();
      if (b.label && ctx.measureText(b.label).width < x1 - x0 - 12) ctx.fillText(b.label, x0 + 7, g.plot.y + 18);
    }
    ctx.restore();
  }

  function paintEvents(ctx: CanvasRenderingContext2D, g: Geometry, env: PaintEnv, layer: Extract<Layer, { kind: "events" }>): void {
    ctx.fillStyle = env.palette.text2;
    const y = g.plot.y;
    for (const ev of layer.events) {
      if (ev.end < g.scale.t0 || ev.start > g.scale.t1) continue;
      const x0 = xOf(g.scale, ev.start);
      const x1 = xOf(g.scale, ev.end);
      ctx.beginPath();
      if (x1 - x0 >= 8) ctx.roundRect(x0, y, x1 - x0, 3, 1.5);
      else {
        ctx.moveTo(x0 - 3.5, y);
        ctx.lineTo(x0 + 3.5, y);
        ctx.lineTo(x0, y + 5.5);
        ctx.closePath();
      }
      ctx.fill();
    }
  }

  // ── the needle's view of the data

  function ringNear(t: number, tolerance: number): { layer: Extract<Layer, { kind: "rings" }>; point: { t: number; v: number; label?: string } } | null {
    let best: { layer: Extract<Layer, { kind: "rings" }>; point: { t: number; v: number; label?: string } } | null = null;
    let dist = tolerance;
    for (const layer of layers) {
      if (layer.kind !== "rings") continue;
      for (const point of layer.points) {
        const d = Math.abs(point.t - t);
        if (d <= dist) {
          dist = d;
          best = { layer, point };
        }
      }
    }
    return best;
  }

  const painter: TimePainter = {
    note,
    legend,
    domain,

    paint(ctx, g, env) {
      const p = env.palette;
      ys = { d0: domain[0], d1: domain[1], y0: g.plot.y + g.plot.h, y1: g.plot.y };
      yTicks = unfitted ? [] : distinctTicks(domain[0], domain[1], Math.max(2, Math.floor(g.plot.h / 40)), axisFmt, ladder);
      xTicks = timeTicks({ start: g.scale.t0, end: g.scale.t1 }, g.plot.w, zone, 76).ticks;

      ctx.strokeStyle = p.line;
      ctx.lineWidth = 1;
      ctx.beginPath();
      const baseY = crisp(g.plot.y + g.plot.h, g.dpr);
      ctx.moveTo(g.plot.x, baseY);
      ctx.lineTo(g.plot.x + g.plot.w, baseY);
      ctx.stroke();

      if (opts.yAxis !== false && g.plot.x >= 28) {
        ctx.font = canvasFont(11);
        ctx.fillStyle = p.text3;
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        for (const v of yTicks) ctx.fillText(axisFmt(v), g.plot.x - 8, yOf(ys, v) + 0.5, g.plot.x - 10);
      }

      ctx.save();
      ctx.beginPath();
      // A little past the baseline, so a dot or a line at the lowest value on the axis is drawn whole and not cut in half.
      ctx.rect(g.plot.x, 0, g.plot.w, g.plot.y + g.plot.h + 3);
      ctx.clip();
      bandLabels = [];
      for (const layer of layers) {
        if (layer.kind === "line") paintLine(ctx, g, env, layer);
        else if (layer.kind === "bars") paintBars(ctx, g, env, layer);
        else if (layer.kind === "band") paintBand(ctx, g, env, layer);
        else if (layer.kind === "rule") paintRule(ctx, g, env, layer);
        else if (layer.kind === "span") paintSpan(ctx, g, env, layer);
        else if (layer.kind === "rings") paintRings(ctx, g, env, layer);
        else if (layer.kind === "fan") paintFan(ctx, g, env, layer);
        else if (layer.kind === "plan") paintPlan(ctx, g, env, layer);
        else if (layer.kind === "events") paintEvents(ctx, g, env, layer);
      }
      paintBandLabels(ctx, env);
      ctx.restore();

      if (opts.xAxis !== false) paintTimeAxis(ctx, g, env, xTicks, g.plot.y + g.plot.h);
    },

    snapPoints(g) {
      if (!primary) {
        const fan = layers.find((l): l is Extract<Layer, { kind: "fan" }> => l.kind === "fan");
        if (!fan) return null;
        const xs = new Float64Array(fan.t.length);
        for (let i = 0; i < xs.length; i++) xs[i] = xOf(g.scale, fan.t[i]!) - g.plot.x;
        return { xs, ts: fan.t };
      }
      const s = primary.layer.series;
      const [i0, i1] = visibleBins(s, s.count.length, { start: g.scale.t0, end: g.scale.t1 });
      const xs: number[] = [];
      const ts: number[] = [];
      for (let i = i0; i <= i1; i++) {
        if (!Number.isFinite(primary.values[i]!)) continue;
        const t = binCenter(s, i);
        xs.push(xOf(g.scale, t) - g.plot.x);
        ts.push(t);
      }
      // A forecast continues the series: its points can be snapped to as well.
      for (const layer of layers) {
        if (layer.kind !== "fan") continue;
        for (let i = 0; i < layer.t.length; i++) {
          const t = layer.t[i]!;
          if (ts.length > 0 && t <= ts[ts.length - 1]!) continue;
          xs.push(xOf(g.scale, t) - g.plot.x);
          ts.push(t);
        }
      }
      return { xs: Float64Array.from(xs), ts: Float64Array.from(ts) };
    },

    snapMarkers(g): SnapPoints | null {
      const all: number[] = [];
      for (const layer of layers) {
        if (layer.kind === "rings") for (const pt of layer.points) all.push(pt.t);
        else if (layer.kind === "events") for (const ev of layer.events) all.push(ev.start);
      }
      if (all.length === 0) return null;
      const ts = Float64Array.from(all.filter((t) => t >= g.scale.t0 && t <= g.scale.t1)).sort();
      const xs = new Float64Array(ts.length);
      for (let i = 0; i < ts.length; i++) xs[i] = xOf(g.scale, ts[i]!) - g.plot.x;
      return { xs, ts };
    },

    hover(ctx, g, env, t, bloom, k) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(g.plot.x - 8, 0, g.plot.w + 16, g.plot.y + g.plot.h + 1);
      ctx.clip();
      for (const layer of layers) {
        if (layer.kind === "line") {
          const p = prepared.get(layer)!;
          const s = layer.series;
          const i = binAt(s, t);
          const v = i >= 0 && i < p.values.length ? p.values[i]! : NaN;
          if (!Number.isFinite(v)) continue;
          const color = env.palette[layer.color];
          const x = xOf(g.scale, binCenter(s, i));
          const y = yOf(ys, v);
          const pitch = s.step * g.scale.k;
          if (pitch >= 7) {
            // Neighbours stay visible at 60% so the hovered point reads as one of a row.
            ctx.fillStyle = withAlpha(color, 0.6 * k);
            ctx.beginPath();
            for (const d of [-2, -1, 1, 2]) {
              const nv = p.values[i + d];
              if (nv === undefined || !Number.isFinite(nv)) continue;
              const nx = xOf(g.scale, binCenter(s, i + d));
              ctx.moveTo(nx + 2, yOf(ys, nv));
              ctx.arc(nx, yOf(ys, nv), 2, 0, Math.PI * 2);
            }
            ctx.fill();
          }
          if (layer.envelope) {
            ctx.strokeStyle = withAlpha(color, 0.7);
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            const top = yOf(ys, s.max[i]!);
            const bottom = yOf(ys, s.min[i]!);
            ctx.moveTo(x - 3.5, top);
            ctx.lineTo(x + 3.5, top);
            ctx.moveTo(x - 3.5, bottom);
            ctx.lineTo(x + 3.5, bottom);
            ctx.stroke();
          }
          const r = 3 * bloom;
          ctx.beginPath();
          ctx.arc(x, y, r + 3, 0, Math.PI * 2);
          ctx.fillStyle = withAlpha(color, 0.22);
          ctx.fill();
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fillStyle = p.maturity === "calculated" || p.maturity === "forecast" ? env.ground : color;
          ctx.fill();
          ctx.strokeStyle = p.maturity === "calculated" || p.maturity === "forecast" ? color : env.ground;
          ctx.lineWidth = 1.5;
          ctx.stroke();
        } else if (layer.kind === "bars") {
          const p = prepared.get(layer)!;
          const s = layer.series;
          const i = binAt(s, t);
          const v = i >= 0 && i < p.values.length ? p.values[i]! : NaN;
          if (!Number.isFinite(v)) continue;
          const b = barRect(g, s, i, v, layer.whole);
          const grow = Math.min(2, (b.w * (bloom - 1)) / 2);
          ctx.beginPath();
          if (b.r > 0) ctx.roundRect(b.x - grow, b.y - grow, b.w + grow * 2, b.h + grow, [b.r + grow, b.r + grow, 0, 0]);
          else ctx.rect(b.x - grow, b.y - grow, b.w + grow * 2, b.h + grow);
          ctx.fillStyle = env.palette[layer.color];
          ctx.fill();
        } else if (layer.kind === "fan") {
          const n = layer.t.length;
          if (n === 0 || t < layer.t[0]! || t > layer.t[n - 1]!) continue;
          let j = 0;
          while (j + 1 < n && Math.abs(layer.t[j + 1]! - t) <= Math.abs(layer.t[j]! - t)) j++;
          const mid = layer.mid ? layer.mid[j]! : (layer.lo[j]! + layer.hi[j]!) / 2;
          const x = xOf(g.scale, layer.t[j]!);
          ctx.strokeStyle = withAlpha(env.palette.forecast, 0.8);
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(x - 3.5, yOf(ys, layer.hi[j]!));
          ctx.lineTo(x + 3.5, yOf(ys, layer.hi[j]!));
          ctx.moveTo(x - 3.5, yOf(ys, layer.lo[j]!));
          ctx.lineTo(x + 3.5, yOf(ys, layer.lo[j]!));
          ctx.stroke();
          ctx.setLineDash([1.5, 2.5]);
          ctx.beginPath();
          ctx.arc(x, yOf(ys, mid), 3 * bloom, 0, Math.PI * 2);
          ctx.fillStyle = env.ground;
          ctx.fill();
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
      const near = ringNear(t, 7 / g.scale.k);
      if (near) {
        const x = xOf(g.scale, near.point.t);
        const y = yOf(ys, near.point.v);
        ctx.beginPath();
        ctx.arc(x, y, 4.5 * bloom, 0, Math.PI * 2);
        ctx.fillStyle = env.ground;
        ctx.fill();
        ctx.strokeStyle = env.palette[near.layer.color];
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();
    },

    hoverSpan(t) {
      const bars = layers.find((l): l is BarsLayer => l.kind === "bars");
      if (!bars) return null;
      const i = binAt(bars.series, t);
      if (i < 0 || i >= bars.series.count.length) return null;
      return { start: binStart(bars.series, i), end: binStart(bars.series, i + 1) };
    },

    readout(t): Readout | null {
      const rows: ReadoutRow[] = [];
      const s0 = primary?.layer.series;
      const i0 = s0 ? binAt(s0, t) : -1;
      const inSeries = !!s0 && i0 >= 0 && i0 < s0.count.length;
      const title = s0 && inSeries ? binTitle(binStart(s0, i0), s0.step, zone) : s0 && s0.step >= 86400 ? binTitle(t - s0.step / 2, s0.step, zone) : formatInstant(t, zone);
      let key = title;
      for (const layer of layers) {
        if (layer.kind === "line" || layer.kind === "bars") {
          const p = prepared.get(layer)!;
          const s = layer.series;
          const i = binAt(s, t);
          if (i < 0 || i >= s.count.length) continue;
          const v = p.values[i]!;
          key += `|${i}`;
          const word = MATURITY[p.maturity].word;
          const base = { color: layer.color, shape: (layer.kind === "bars" ? "bar" : "line") as SwatchShape, label: p.label, maturity: p.maturity, mono: p.maturity === "exact_arithmetic" };
          if (!Number.isFinite(v)) {
            rows.push({ ...base, value: "No data" });
            continue;
          }
          const parts: string[] = [];
          if (layer.kind === "line" && layer.envelope) parts.push(`${fmt(s.min[i]!, p)}${NDASH}${fmt(s.max[i]!, p)}`);
          if (word && word !== "exact") parts.push(word);
          parts.push(formatOf(s.count[i]!, undefined, layer.countNoun ?? "sample"));
          rows.push({ ...base, value: fmt(v, p), note: parts.join(" · ") });
        } else if (layer.kind === "band") {
          const ref = { t0: layer.t0 ?? s0?.t0 ?? 0, step: layer.step ?? s0?.step ?? 86400, starts: layer.starts };
          const j = binAt(ref, t);
          const a = bandAt(layer.lo, j);
          const b = bandAt(layer.hi, j);
          if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
          key += `|b${j}`;
          rows.push({ color: layer.color, shape: "band", label: layerLabel(layer), value: rangeFmt(a, b) });
        } else if (layer.kind === "rule") {
          if (!Number.isFinite(layer.value)) continue;
          rows.push({ color: layer.color, shape: "rule", label: layerLabel(layer), value: fmt(layer.value) });
        } else if (layer.kind === "fan") {
          const n = layer.t.length;
          if (n === 0 || t < layer.t[0]! || t > layer.t[n - 1]!) continue;
          let j = 0;
          while (j + 1 < n && Math.abs(layer.t[j + 1]! - t) <= Math.abs(layer.t[j]! - t)) j++;
          key += `|f${j}`;
          rows.push({ color: "forecast", shape: "fan", label: layerLabel(layer), maturity: "forecast", value: rangeFmt(layer.lo[j]!, layer.hi[j]!), note: layer.mid ? `most likely ${fmt(layer.mid[j]!)}` : undefined });
        } else if (layer.kind === "plan") {
          for (const b of layer.blocks) {
            if (t < b.start || t >= b.end) continue;
            key += `|p${b.start}`;
            rows.push({ color: "plan", shape: "plan", label: b.label ?? "Planned", value: "planned" });
          }
        } else if (layer.kind === "events") {
          const slack = s0 ? s0.step / 2 : 0;
          for (const ev of layer.events) {
            if (t < ev.start - slack || t > Math.max(ev.end, ev.start) + slack) continue;
            key += `|e${ev.id}`;
            rows.push({ color: "text2", shape: "dot", label: ev.label, maturity: ev.maturity, value: "" });
          }
        }
      }
      const near = ringNear(t, s0 ? s0.step / 2 : 0);
      if (near) {
        key += `|r${near.point.t}`;
        rows.push({ color: near.layer.color, shape: "ring", label: near.point.label ?? "Unusual for you", value: fmt(near.point.v) });
      }
      for (const gap of gaps) {
        if (t >= gap.start && t < gap.end && !rows.some((r) => r.value === "No data")) rows.push({ color: "hatch", shape: "none", label: "No data here", value: "" });
      }
      if (rows.length === 0) return null;
      return { key, title, rows };
    },

    gridY() {
      return yTicks.map((v) => yOf(ys, v));
    },

    gridX(g) {
      return xTicks.map((tick) => xOf(g.scale, tick.t));
    },

    hatch(g) {
      const out: TimeRange[] = [];
      for (const gap of gaps) {
        if (gap.end <= g.scale.t0 || gap.start >= g.scale.t1) continue;
        if ((gap.end - gap.start) * g.scale.k < 5) continue;
        out.push(gap);
      }
      return out;
    },

    keyStep(g) {
      return primary ? primary.layer.series.step : (g.scale.t1 - g.scale.t0) / 100;
    },

    keySnap(t) {
      if (!primary) return t;
      const s = primary.layer.series;
      return binCenter(s, binAt(s, t));
    },
  };
  return painter;
}

/**
 * Tick marks and labels under a plot. Labels never overlap and never leave the canvas.
 * Returns the horizontal extent of each label drawn.
 */
export function paintTimeAxis(ctx: CanvasRenderingContext2D, g: Geometry, env: PaintEnv, ticks: TimeTick[], y: number): { x0: number; x1: number }[] {
  const boxes: { x0: number; x1: number }[] = [];
  const p = env.palette;
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = p.lineStrong;
  ctx.textBaseline = "top";
  ctx.textAlign = "center";
  ctx.beginPath();
  for (const tick of ticks) {
    const x = crisp(xOf(g.scale, tick.t), g.dpr);
    ctx.moveTo(x, y);
    ctx.lineTo(x, y + (tick.major ? 6 : 4));
  }
  ctx.stroke();
  let right = -Infinity;
  for (const tick of ticks) {
    ctx.font = canvasFont(11, tick.major ? 600 : 400);
    const w = ctx.measureText(tick.label).width;
    const x = clamp(xOf(g.scale, tick.t), w / 2 + 1, g.width - w / 2 - 1);
    if (x - w / 2 < right + 10) continue;
    ctx.fillStyle = tick.major ? p.text2 : p.text3;
    ctx.fillText(tick.label, x, y + 8);
    right = x + w / 2;
    boxes.push({ x0: x - w / 2, x1: right });
  }
  ctx.restore();
  return boxes;
}
