/**
 * The coverage map (A81): one column per day, one row per hour, shaded by how many samples
 * that hour holds. An hour with nothing recorded is hatched, never drawn as "low", so a
 * night with the watch off reads as absence. The counts are the core's (`query.coverage`);
 * this component only places and shades them.
 *
 * Pointer or arrow keys move a cursor; what is under it is written out in words below.
 */
import { effect } from "@preact/signals";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { IsoDate } from "@/contracts";
import { canvasFont, colors, pixelRatio, withAlpha, type FamilyColor } from "@/design/tokens";
import { formatClock, formatDay, formatInt } from "@/ui/format";
import { toneStyle } from "@/ui/kit";
import { busiest, cellAt, shade } from "./evidence-rules";

const GUTTER = 46;
const AXIS = 22;
const ROW = 10;
const PLOT_H = ROW * 24;

export interface CoverageGridProps {
  /** Samples per hour per day: `hours[day * 24 + hour]`. */
  hours: ArrayLike<number>;
  days: IsoDate[];
  color: FamilyColor;
  /** What is being counted, for the readout: "Heart rate". */
  label: string;
  /** Per-source counts in the same layout, named, for the readout. */
  parts?: { label: string; hours: ArrayLike<number> }[];
}

function hourWords(hour: number): string {
  return `${formatClock(hour * 60, { compact: true })} to ${formatClock(((hour + 1) % 24) * 60, { compact: true })}`;
}

export function CoverageGrid(props: CoverageGridProps) {
  const { hours, days, color } = props;
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [cursor, setCursor] = useState<{ day: number; hour: number } | null>(null);
  const max = useMemo(() => busiest(hours), [hours]);
  const n = days.length;

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => setWidth(Math.floor(el.clientWidth));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const cv = canvas.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx || width <= GUTTER + 20 || n === 0) return;
    return effect(() => {
      const dpr = pixelRatio.value;
      const palette = colors.value;
      const h = PLOT_H + AXIS;
      cv.width = Math.round(width * dpr);
      cv.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, h);
      const plotW = width - GUTTER;
      const pitch = plotW / n;
      const gap = pitch >= 6 ? 1 : 0;

      // Hours with nothing recorded: a fine hatch, drawn once behind everything and left showing.
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(GUTTER, 0, plotW, PLOT_H, 6);
      ctx.clip();
      ctx.strokeStyle = palette.hatch;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = -PLOT_H; x < plotW; x += 6) {
        ctx.moveTo(GUTTER + x, PLOT_H);
        ctx.lineTo(GUTTER + x + PLOT_H, 0);
      }
      ctx.stroke();

      // Recorded hours cover the hatch with the ground colour, then take the metric's colour.
      const ground = palette.bg2;
      const tint = palette[color];
      for (let d = 0; d < n; d++) {
        const x = GUTTER + d * pitch;
        for (let hr = 0; hr < 24; hr++) {
          const s = shade(cellAt(hours, d, hr), max);
          if (s === 0) continue;
          ctx.fillStyle = ground;
          ctx.fillRect(x, hr * ROW, pitch, ROW);
          ctx.fillStyle = withAlpha(tint, s);
          ctx.fillRect(x + gap / 2, hr * ROW + (gap ? 0.5 : 0), pitch - gap, ROW - (gap ? 1 : 0));
        }
      }
      ctx.restore();

      // The cursor: a ring around the hour under the pointer or the keys.
      if (cursor && cursor.day < n) {
        ctx.strokeStyle = palette.text1;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(GUTTER + cursor.day * pitch + 0.75, cursor.hour * ROW + 0.75, Math.max(3, pitch - 1.5), ROW - 1.5);
      }

      // Hours down the side, days along the bottom (Mondays, thinned until they fit).
      ctx.fillStyle = palette.text3;
      ctx.font = canvasFont(11);
      ctx.textBaseline = "middle";
      ctx.textAlign = "right";
      for (const hr of [0, 6, 12, 18]) ctx.fillText(formatClock(hr * 60, { compact: true }), GUTTER - 8, hr * ROW + ROW / 2);
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      const every = Math.max(1, Math.ceil(64 / (pitch * 7)));
      let seen = 0;
      for (let d = 0; d < n; d++) {
        if (new Date(days[d]! + "T00:00:00Z").getUTCDay() !== 1) continue;
        if (seen++ % every !== 0) continue;
        const x = GUTTER + d * pitch;
        if (x + 40 > width) break;
        ctx.fillStyle = palette.lineStrong;
        ctx.fillRect(x, PLOT_H + 2, 1, 4);
        ctx.fillStyle = palette.text3;
        ctx.fillText(formatDay(days[d]!, { weekday: false }), x + 4, PLOT_H + 6);
      }
    });
  }, [hours, days, color, width, max, n, cursor?.day, cursor?.hour]);

  const at = (e: MouseEvent): { day: number; hour: number } | null => {
    const el = canvas.current;
    if (!el || n === 0) return null;
    const box = el.getBoundingClientRect();
    const x = e.clientX - box.left - GUTTER;
    const y = e.clientY - box.top;
    if (x < 0 || y < 0 || y >= PLOT_H || x >= box.width - GUTTER) return null;
    return { day: Math.min(n - 1, Math.floor((x / (box.width - GUTTER)) * n)), hour: Math.floor(y / ROW) };
  };

  const onKey = (e: KeyboardEvent) => {
    const cur = cursor ?? { day: n - 1, hour: 12 };
    const step: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const move = step[e.key];
    if (move) {
      e.preventDefault();
      setCursor({ day: Math.max(0, Math.min(n - 1, cur.day + move[0])), hour: Math.max(0, Math.min(23, cur.hour + move[1])) });
    } else if (e.key === "Home") {
      e.preventDefault();
      setCursor({ day: 0, hour: cur.hour });
    } else if (e.key === "End") {
      e.preventDefault();
      setCursor({ day: n - 1, hour: cur.hour });
    } else if (e.key === "Escape" && cursor) {
      setCursor(null);
    }
  };

  let readout = "Point at an hour, or use the arrow keys, to read it.";
  if (cursor && cursor.day < n) {
    const count = cellAt(hours, cursor.day, cursor.hour);
    const where = `${formatDay(days[cursor.day]!, { weekday: true })}, ${hourWords(cursor.hour)}`;
    const split = (props.parts ?? []).map((p) => ({ label: p.label, count: cellAt(p.hours, cursor.day, cursor.hour) })).filter((p) => p.count > 0);
    readout = count > 0 ? `${where}: ${formatInt(count)} ${count === 1 ? "sample" : "samples"}${split.length > 1 ? ` (${split.map((p) => `${p.label} ${formatInt(p.count)}`).join(", ")})` : split.length === 1 ? `, all from ${split[0]!.label}` : ""}.` : `${where}: nothing recorded.`;
  }

  return (
    <div class="cov-grid" ref={wrap}>
      <canvas
        ref={canvas}
        class="cov-grid-canvas"
        style={{ width: "100%", height: `${PLOT_H + AXIS}px` }}
        tabIndex={0}
        role="img"
        aria-label={`${props.label}: samples in each hour of each day, ${n ? `${formatDay(days[0]!, { weekday: false })} to ${formatDay(days[n - 1]!, { weekday: false })}` : "no days"}. Arrow keys read one hour at a time.`}
        aria-describedby="cov-grid-readout"
        onMouseMove={(e) => setCursor(at(e))}
        onMouseLeave={() => setCursor(null)}
        onKeyDown={onKey}
      />
      <div class="cov-grid-foot">
        <p id="cov-grid-readout" class="t-12 c-2 num" role="status">
          {readout}
        </p>
        <p class="cov-grid-legend t-12 c-3" aria-hidden="true">
          <span class="cov-swatch hatch" /> nothing recorded
          <span class="cov-ramp" style={toneStyle(color)} /> more samples in the hour
        </p>
      </div>
    </div>
  );
}
