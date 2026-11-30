/**
 * A time axis for a stack of linked lanes: tick labels at local-time steps, and the needle's
 * exact time on a small pill while a chart on the same link is being scrubbed.
 */
import { useMemo } from "preact/hooks";
import { canvasFont, type Palette } from "@/design/tokens";
import { formatInstant } from "@/ui/format";
import { Lane } from "./Lane";
import type { ChartLink } from "./link";
import { paintTimeAxis } from "./paint";
import { clamp, xOf } from "./scale";
import { timeTicks } from "./ticks";
import type { LanePainter } from "./types";

export interface TimeAxisProps {
  link: ChartLink;
  gutter?: number;
  class?: string;
  ground?: keyof Palette;
}

function createAxisPainter(zone: string): LanePainter {
  let labels: { x0: number; x1: number }[] = [];
  return {
    paint(ctx, g, env) {
      const ticks = timeTicks({ start: g.scale.t0, end: g.scale.t1 }, g.plot.w, zone, 76).ticks;
      labels = paintTimeAxis(ctx, g, env, ticks, g.plot.y);
    },
    hover(ctx, g, env, t) {
      const text = formatInstant(t, zone);
      ctx.font = canvasFont(11, 600);
      const w = ctx.measureText(text).width + 14;
      const x = clamp(xOf(g.scale, t) - w / 2, 1, g.width - w - 1);
      // A tick label the pill would cut in half is covered whole.
      ctx.fillStyle = env.ground;
      for (const l of labels) if (l.x1 > x - 4 && l.x0 < x + w + 4) ctx.fillRect(l.x0 - 2, g.plot.y + 6, l.x1 - l.x0 + 4, 18);
      ctx.beginPath();
      ctx.roundRect(x, g.plot.y + 3, w, 19, 6);
      ctx.fillStyle = env.ground;
      ctx.fill();
      ctx.fillStyle = env.palette.bgFloat;
      ctx.fill();
      ctx.strokeStyle = env.palette.lineStrong;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = env.palette.text1;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text, x + w / 2, g.plot.y + 13);
    },
    keyStep(g) {
      return (g.scale.t1 - g.scale.t0) / 100;
    },
  };
}

export function TimeAxis(props: TimeAxisProps) {
  const painter = useMemo(() => createAxisPainter(props.link.zone), [props.link.zone]);
  return (
    <Lane
      link={props.link}
      painter={painter}
      height={26}
      pad={{ left: props.gutter ?? 44, right: 10, top: 0, bottom: 0 }}
      ariaLabel="Time axis"
      card="none"
      ground={props.ground}
      class={props.class}
    />
  );
}
