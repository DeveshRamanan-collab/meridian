/**
 * Sleep as stage ribbons.
 *
 * Linked to a view (`link` given), it has two faces chosen by how far the view is zoomed:
 *  - many nights: one column per night, placed at the night's real time, reading downwards
 *    from the evening to the morning on a clock axis, coloured by stage;
 *  - a few days (a day is at least 180 px wide): the classic hypnogram, a row per stage on
 *    the real time axis with thin connectors between stages.
 * `variant="night"` is the one-night hypnogram on its own time axis from bedtime to waking.
 *
 * Stage minutes, onset and wake times in the readout are the session's own fields; nothing
 * is recomputed here. Stages are a device estimate (PLAN.md 11.5) and are marked as one.
 */
import { useMemo } from "preact/hooks";
import type { SleepInterval, SleepSession, SleepStage, TimeRange } from "@/contracts";
import { canvasFont, withAlpha, type Palette } from "@/design/tokens";
import { DEFAULT_ZONE, formatClock, formatDay, formatDuration, formatInstant } from "@/ui/format";
import { dayStartUtc, parseIsoDate } from "@/util/tz";
import { DataTable } from "./ChartTable";
import { Lane } from "./Lane";
import { createChartLink, type ChartLink } from "./link";
import { paintTimeAxis } from "./paint";
import { clamp, crisp, xOf } from "./scale";
import { tableFromSessions } from "./table";
import { timeTicks, type TimeTick } from "./ticks";
import type { Geometry, LanePainter, PaintEnv, Readout, ReadoutRow, SnapPoints } from "./types";

export interface HypnogramProps {
  /** Omit for a night on its own time axis. */
  link?: ChartLink;
  sessions: SleepSession[];
  height?: number;
  /** "auto" follows the zoom of the link; "night" is the one-night hypnogram. */
  variant?: "auto" | "night";
  zone?: string;
  title?: string;
  ariaLabel?: string;
  summary?: string;
  gutter?: number;
  xAxis?: boolean;
  class?: string;
  table?: boolean;
  onTableChange?(on: boolean): void;
  ground?: keyof Palette;
}

interface StageStyle {
  label: string;
  color: keyof Palette;
  alpha: number;
  /** Row in the hypnogram, top to bottom; -1 is not drawn as a ribbon. */
  row: number;
}

export const STAGES: Record<SleepStage, StageStyle> = {
  awake: { label: "Awake", color: "watch", alpha: 0.95, row: 0 },
  rem: { label: "REM", color: "mind", alpha: 0.92, row: 1 },
  core: { label: "Core", color: "sleep", alpha: 0.6, row: 2 },
  asleep: { label: "Asleep", color: "sleep", alpha: 0.6, row: 2 },
  deep: { label: "Deep", color: "sleep", alpha: 1, row: 3 },
  in_bed: { label: "In bed", color: "text3", alpha: 0.22, row: -1 },
};

const ROWS: SleepStage[] = ["awake", "rem", "core", "deep"];
const DRAW_ORDER: SleepStage[] = ["in_bed", "asleep", "core", "deep", "rem", "awake"];
const ROWS_FROM_PX_PER_DAY = 180;

interface Night {
  s: SleepSession;
  mid: number;
  /** Local midnight at the start of the night's date: the zero of its clock axis. */
  day0: number;
}

function createHypnogramPainter(sessions: SleepSession[], zone: string, forceRows: boolean, xAxis: boolean): LanePainter & { clock: [number, number] } {
  const nights: Night[] = sessions
    .filter((s) => s.end > s.start)
    .map((s) => ({ s, mid: (s.start + s.end) / 2, day0: dayStartUtc(zone, parseIsoDate(s.date)) }))
    .sort((a, b) => a.mid - b.mid);

  // The clock axis is fitted to the main sleeps: whole hours around the earliest bedtime and the latest waking.
  let c0 = Infinity;
  let c1 = -Infinity;
  for (const n of nights) {
    if (n.s.kind === "nap") continue;
    c0 = Math.min(c0, Math.floor((n.s.start - n.day0) / 3600));
    c1 = Math.max(c1, Math.ceil((n.s.end - n.day0) / 3600));
  }
  if (!Number.isFinite(c0)) [c0, c1] = [-3, 9];
  c0 = clamp(c0, -12, 0);
  c1 = clamp(c1, c0 + 6, 16);
  let clockTicks: number[] = [];

  let rows = forceRows;
  let colW = 4;
  let k = 1;
  let xTicks: TimeTick[] = [];

  const clockY = (g: Geometry, hours: number) => g.plot.y + ((hours - c0) / (c1 - c0)) * g.plot.h;
  const rowBox = (g: Geometry, row: number) => {
    const h = g.plot.h / ROWS.length;
    return { y: g.plot.y + row * h + h * 0.17, h: h * 0.66 };
  };

  function nearest(t: number, within: number): Night | null {
    let best: Night | null = null;
    let dist = within;
    for (const n of nights) {
      if (rows ? t < n.s.start || t > n.s.end : n.s.kind === "nap") continue;
      const d = rows ? 0 : Math.abs(n.mid - t);
      if (d <= dist) {
        dist = d;
        best = n;
      }
    }
    return best;
  }

  function intervalAt(n: Night, t: number): SleepInterval | null {
    let best: SleepInterval | null = null;
    for (const iv of n.s.intervals) {
      if (t < iv.start || t >= iv.end) continue;
      if (!best || STAGES[iv.stage].row > STAGES[best.stage].row || best.stage === "in_bed") best = iv;
    }
    return best;
  }

  function paintColumns(ctx: CanvasRenderingContext2D, g: Geometry, env: PaintEnv): void {
    const visible = nights.filter((n) => n.s.kind !== "nap" && n.s.end >= g.scale.t0 - 86400 && n.s.start <= g.scale.t1 + 86400);
    for (const stage of DRAW_ORDER) {
      const st = STAGES[stage];
      ctx.beginPath();
      for (const n of visible) {
        const x = xOf(g.scale, n.mid) - colW / 2;
        if (stage === "in_bed") {
          // The whole time in bed is a faint track, so wakeful stretches read as breaks in the colour.
          const y0 = clockY(g, (n.s.start - n.day0) / 3600);
          const y1 = clockY(g, (n.s.end - n.day0) / 3600);
          ctx.rect(x, y0, colW, y1 - y0);
          continue;
        }
        for (const iv of n.s.intervals) {
          if (iv.stage !== stage) continue;
          const y0 = clockY(g, (iv.start - n.day0) / 3600);
          const y1 = clockY(g, (iv.end - n.day0) / 3600);
          ctx.rect(x, y0, colW, Math.max(0.75, y1 - y0));
        }
      }
      ctx.fillStyle = withAlpha(env.palette[st.color], st.alpha);
      ctx.fill();
    }
  }

  function paintRows(ctx: CanvasRenderingContext2D, g: Geometry, env: PaintEnv): void {
    const p = env.palette;
    ctx.strokeStyle = p.line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let r = 1; r < ROWS.length; r++) {
      const y = crisp(g.plot.y + (r * g.plot.h) / ROWS.length, g.dpr);
      ctx.moveTo(g.plot.x, y);
      ctx.lineTo(g.plot.x + g.plot.w, y);
    }
    ctx.stroke();
    const visible = nights.filter((n) => n.s.end >= g.scale.t0 && n.s.start <= g.scale.t1);
    // Connectors first, so ribbons sit on top of them.
    ctx.strokeStyle = withAlpha(p.text3, 0.5);
    ctx.beginPath();
    for (const n of visible) {
      const staged = n.s.intervals.filter((iv) => STAGES[iv.stage].row >= 0).sort((a, b) => a.start - b.start);
      for (let i = 1; i < staged.length; i++) {
        const a = staged[i - 1]!;
        const b = staged[i]!;
        const ra = STAGES[a.stage].row;
        const rb = STAGES[b.stage].row;
        if (ra === rb || b.start - a.end > 120) continue;
        const x = crisp(xOf(g.scale, b.start), g.dpr);
        const ya = rowBox(g, ra);
        const yb = rowBox(g, rb);
        ctx.moveTo(x, Math.min(ya.y, yb.y) + ya.h / 2);
        ctx.lineTo(x, Math.max(ya.y, yb.y) + ya.h / 2);
      }
    }
    ctx.stroke();
    for (const stage of DRAW_ORDER) {
      const st = STAGES[stage];
      if (st.row < 0) continue;
      const box = rowBox(g, st.row);
      ctx.beginPath();
      for (const n of visible) {
        for (const iv of n.s.intervals) {
          if (iv.stage !== stage) continue;
          const x0 = xOf(g.scale, iv.start);
          const w = Math.max(1, xOf(g.scale, iv.end) - x0);
          ctx.roundRect(x0, box.y, w, box.h, Math.min(3, w / 2));
        }
      }
      ctx.fillStyle = withAlpha(p[st.color], st.alpha);
      ctx.fill();
    }
  }

  return {
    clock: [c0, c1],

    paint(ctx, g, env) {
      const p = env.palette;
      k = g.scale.k;
      const pxPerDay = 86400 * k;
      rows = forceRows || pxPerDay >= ROWS_FROM_PX_PER_DAY;
      colW = clamp(pxPerDay * 0.62, 1.5, 16);
      xTicks = timeTicks({ start: g.scale.t0, end: g.scale.t1 }, g.plot.w, zone, 76).ticks;
      const every = (g.plot.h / (c1 - c0)) * 2 >= 22 ? 2 : (g.plot.h / (c1 - c0)) * 3 >= 20 ? 3 : 6;
      clockTicks = [];
      for (let h = Math.ceil(c0 / every) * every; h <= c1; h += every) clockTicks.push(h);

      if (g.plot.x >= 28) {
        ctx.font = canvasFont(11);
        ctx.fillStyle = p.text3;
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        if (rows) {
          ROWS.forEach((stage, r) => {
            const box = rowBox(g, r);
            ctx.fillText(STAGES[stage].label, g.plot.x - 8, box.y + box.h / 2 + 0.5, g.plot.x - 10);
          });
        } else {
          for (const h of clockTicks) {
            const y = clamp(clockY(g, h), g.plot.y + 5, g.plot.y + g.plot.h - 5);
            ctx.fillText(formatClock(h * 60, { compact: true }), g.plot.x - 8, y + 0.5, g.plot.x - 10);
          }
        }
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(g.plot.x, g.plot.y, g.plot.w, g.plot.h);
      ctx.clip();
      if (rows) paintRows(ctx, g, env);
      else paintColumns(ctx, g, env);
      ctx.restore();
      if (xAxis) {
        ctx.strokeStyle = p.line;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(g.plot.x, crisp(g.plot.y + g.plot.h, g.dpr));
        ctx.lineTo(g.plot.x + g.plot.w, crisp(g.plot.y + g.plot.h, g.dpr));
        ctx.stroke();
        paintTimeAxis(ctx, g, env, xTicks, g.plot.y + g.plot.h);
      }
    },

    snapPoints(g): SnapPoints | null {
      if (rows) return null;
      const seen = nights.filter((n) => n.s.kind !== "nap" && n.mid >= g.scale.t0 && n.mid <= g.scale.t1);
      const xs = new Float64Array(seen.length);
      const ts = new Float64Array(seen.length);
      seen.forEach((n, i) => {
        xs[i] = xOf(g.scale, n.mid) - g.plot.x;
        ts[i] = n.mid;
      });
      return { xs, ts };
    },

    hover(ctx, g, env, t, bloom) {
      const n = nearest(t, 12 * 3600);
      if (!n) return;
      ctx.strokeStyle = env.palette.text1;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      if (rows) {
        const iv = intervalAt(n, t);
        if (!iv || STAGES[iv.stage].row < 0) return;
        const box = rowBox(g, STAGES[iv.stage].row);
        const grow = (bloom - 1) * 4;
        const x0 = xOf(g.scale, iv.start);
        const w = Math.max(1, xOf(g.scale, iv.end) - x0);
        ctx.roundRect(x0 - grow, box.y - grow, w + grow * 2, box.h + grow * 2, 3 + grow);
      } else {
        const grow = 1 + (bloom - 1) * 2.5;
        const x = xOf(g.scale, n.mid) - colW / 2;
        const y0 = clockY(g, (n.s.start - n.day0) / 3600);
        const y1 = clockY(g, (n.s.end - n.day0) / 3600);
        ctx.roundRect(x - grow, y0 - grow, colW + grow * 2, y1 - y0 + grow * 2, 2);
      }
      ctx.stroke();
    },

    hoverSpan(t): TimeRange | null {
      if (rows) return null;
      const n = nearest(t, 12 * 3600);
      if (!n) return null;
      const half = (colW / 2 + 3) / k;
      return { start: n.mid - half, end: n.mid + half };
    },

    readout(t): Readout | null {
      const n = nearest(t, 12 * 3600);
      if (!n) return rows ? null : { key: `none${Math.floor(t / 43200)}`, title: formatInstant(t, zone).split(",")[0] ?? "", rows: [{ color: "hatch", shape: "none", label: "No sleep recorded", value: "" }] };
      const s = n.s;
      const out: ReadoutRow[] = [];
      if (rows) {
        const iv = intervalAt(n, t);
        if (iv) {
          const st = STAGES[iv.stage];
          out.push({
            color: st.color,
            shape: "bar",
            label: st.label,
            maturity: iv.stage === "in_bed" ? "recorded_event" : "device_estimate",
            value: formatDuration((iv.end - iv.start) / 60),
            note: `${formatInstant(iv.start, zone, { date: false })}–${formatInstant(iv.end, zone, { date: false })} · estimate`,
          });
        }
        out.push({ color: "sleep", shape: "none", label: "Asleep this night", value: formatDuration(s.asleepMin) });
        return { key: `${s.id}|${iv ? iv.start : "x"}|${Math.floor(t / 60)}`, title: formatInstant(t, zone), rows: out };
      }
      out.push({ color: "sleep", shape: "bar", label: "Asleep", value: formatDuration(s.asleepMin), note: `${formatClock(s.onsetClock)}–${formatClock(s.wakeClock)}` });
      for (const stage of ["deep", "core", "rem", "awake"] as const) {
        const min = s.stagesMin[stage];
        if (min === undefined) continue;
        out.push({ color: STAGES[stage].color, shape: "bar", label: STAGES[stage].label, maturity: "device_estimate", value: formatDuration(min) });
      }
      return { key: s.id, title: `Night to ${formatDay(s.date)}`, rows: out };
    },

    gridY(g) {
      if (rows) return [];
      return clockTicks.map((h) => clockY(g, h));
    },

    gridX(g) {
      return xTicks.map((tick) => xOf(g.scale, tick.t));
    },

    hatch(g) {
      // Days with no session at all: hatch from six hours after one night to six before the next.
      const out: TimeRange[] = [];
      const main = nights.filter((n) => n.s.kind !== "nap");
      for (let i = 1; i < main.length; i++) {
        const a = main[i - 1]!.s.end + 6 * 3600;
        const b = main[i]!.s.start - 6 * 3600;
        if (b - a < 20 * 3600 || b <= g.scale.t0 || a >= g.scale.t1) continue;
        out.push({ start: a, end: b });
      }
      return out;
    },

    keyStep() {
      return rows ? 300 : 86400;
    },
  };
}

export function Hypnogram(props: HypnogramProps) {
  const { sessions } = props;
  const zone = props.zone ?? props.link?.zone ?? DEFAULT_ZONE;
  const night = props.variant === "night" || !props.link;
  // A night on its own: the axis runs from bedtime to waking, widened to whole half hours.
  const own = useMemo(() => {
    let start = Infinity;
    let end = -Infinity;
    for (const s of sessions) {
      start = Math.min(start, s.start);
      end = Math.max(end, s.end);
    }
    if (!Number.isFinite(start)) [start, end] = [0, 8 * 3600];
    const range = { start: Math.floor(start / 1800) * 1800 - 900, end: Math.ceil(end / 1800) * 1800 + 900 };
    return createChartLink({ range, zone });
  }, [sessions, zone]);
  const link = night ? own : props.link!;
  const xAxis = props.xAxis ?? night;
  const painter = useMemo(() => createHypnogramPainter(sessions, zone, night, xAxis), [sessions, zone, night, xAxis]);
  const height = props.height ?? (night ? 148 : 120);
  const title = props.title ?? "Sleep";
  return (
    <Lane
      link={link}
      painter={painter}
      height={height}
      pad={{ left: props.gutter ?? 44, right: 10, top: 6, bottom: xAxis ? 24 : 4 }}
      ariaLabel={props.ariaLabel ?? (night ? "Sleep stages through one night" : "Sleep stages, one ribbon per night")}
      summary={props.summary}
      title={title}
      legend={[
        { color: "sleep", shape: "bar", label: "deep" },
        { color: "sleep", shape: "band", label: "core" },
        { color: "mind", shape: "bar", label: "REM" },
        { color: "watch", shape: "bar", label: "awake", maturity: "device_estimate" },
      ]}
      note={night ? undefined : "one ribbon per night, evening at the top"}
      ground={props.ground}
      class={props.class}
      table={props.table}
      onTableChange={props.onTableChange}
      renderTable={() => <DataTable data={tableFromSessions(sessions, { range: night ? undefined : link.range.value })} caption={`${title}, as a table`} height={height} />}
    />
  );
}
