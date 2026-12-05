/**
 * A tiny line for a tile or a table cell: no axes and no interaction. A value that is not a
 * number leaves a real gap, the last value gets a dot, and an optional band shows "your
 * normal" at 8%. It redraws only when its inputs, the theme or the pixel ratio change.
 */
import { effect } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { colors, pixelRatio, withAlpha, type Palette } from "@/design/tokens";
import { runs, sparkDotRadius } from "./series";
import type { ColorKey } from "./types";
import "./charts.css";

export interface SparklineProps {
  values: ArrayLike<number>;
  color: ColorKey;
  band?: { lo: number; hi: number };
  width?: number;
  height?: number;
  ariaLabel?: string;
  /** The surface behind it, for the ring around the last-value dot. */
  ground?: keyof Palette;
  class?: string;
}

export function drawSparkline(ctx: CanvasRenderingContext2D, w: number, h: number, values: ArrayLike<number>, color: string, ground: string, band?: { lo: number; hi: number }): void {
  ctx.clearRect(0, 0, w, h);
  const n = values.length;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = values[i]!;
    if (!Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (band) {
    lo = Math.min(lo, band.lo);
    hi = Math.max(hi, band.hi);
  }
  if (!Number.isFinite(lo)) return;
  if (hi === lo) {
    hi += 1;
    lo -= 1;
  }
  const pad = 3.5;
  const x = (i: number) => (n <= 1 ? w / 2 : pad + (i / (n - 1)) * (w - pad * 2));
  const y = (v: number) => h - pad - ((v - lo) / (hi - lo)) * (h - pad * 2);
  if (band) {
    ctx.fillStyle = withAlpha(color, 0.08);
    ctx.fillRect(0, y(band.hi), w, y(band.lo) - y(band.hi));
  }
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.5;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  let last = -1;
  // A value with no neighbour is a dot: as large as the space between two values allows, so a
  // weigh-in twice a week reads as points and not as specks.
  const dot = sparkDotRadius(n <= 1 ? w : (w - pad * 2) / (n - 1));
  const dots = new Path2D();
  ctx.beginPath();
  for (const r of runs(values)) {
    last = r.to;
    if (r.from === r.to) {
      dots.moveTo(x(r.from) + dot, y(values[r.from]!));
      dots.arc(x(r.from), y(values[r.from]!), dot, 0, Math.PI * 2);
      continue;
    }
    ctx.moveTo(x(r.from), y(values[r.from]!));
    for (let i = r.from + 1; i <= r.to; i++) ctx.lineTo(x(i), y(values[i]!));
  }
  ctx.stroke();
  ctx.fill(dots);
  if (last >= 0) {
    ctx.beginPath();
    ctx.arc(x(last), y(values[last]!), 2.75, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = ground;
    ctx.lineWidth = 1.25;
    ctx.stroke();
  }
}

export function Sparkline(props: SparklineProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const width = props.width ?? 96;
  const height = props.height ?? 28;
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    return effect(() => {
      const dpr = pixelRatio.value;
      const palette = colors.value;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawSparkline(ctx, width, height, props.values, palette[props.color], palette[props.ground ?? "bg2"], props.band);
    });
  }, [props.values, props.color, props.band, props.ground, width, height]);
  return <canvas ref={ref} class={"mc-spark" + (props.class ? ` ${props.class}` : "")} style={`width: ${width}px; height: ${height}px`} role="img" aria-label={props.ariaLabel ?? "Trend"} />;
}
