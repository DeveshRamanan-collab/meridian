/**
 * Body, a measure's trend, drawn: each day with a value, the fitted line through them, and
 * what the core carries on into the coming weeks inside the band single days would mostly
 * fall in. The sentences under the chart are the core's and say the same thing in words, so
 * the picture itself is hidden from a screen reader.
 */
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { cssName } from "@/design/palette";
import type { FamilyColor } from "@/design/tokens";
import { trendDrawing, type TrendView, type TrendWords } from "./trend-rules";

export const TREND_HEIGHT = 132;
/** The width assumed until the chart has been measured. */
const FIRST_WIDTH = 320;

/** The width of the box the chart sits in, followed as the window changes size. */
function useWidth(): [ref: { current: HTMLDivElement | null }, width: number] {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(FIRST_WIDTH);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const w = Math.round(el.clientWidth);
      if (w > 0) setWidth(w);
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const seen = new ResizeObserver(read);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  return [ref, width];
}

export interface TrendChartProps {
  view: TrendView;
  tone: FamilyColor;
  words: TrendWords;
}

export function TrendChart(props: TrendChartProps) {
  const [box, width] = useWidth();
  const d = useMemo(() => trendDrawing(props.view, { width, height: TREND_HEIGHT }, props.words), [props.view, width, props.words]);
  const clear = props.view.line ? props.view.line.clear : null;
  return (
    <div class="bt-box" ref={box} style={`--tone: var(${cssName(props.tone)}); height: ${TREND_HEIGHT}px`} data-dense={d?.dense ? "" : undefined} data-clear={clear === null ? undefined : clear ? "yes" : "no"} data-carried={d?.ahead ? (props.view.level !== null ? "level" : "line") : undefined}>
      {d ? (
        <svg class="bt" width={d.width} height={d.height} viewBox={`0 0 ${d.width} ${d.height}`} aria-hidden="true" focusable="false">
          {d.now !== null ? <rect class="bt-zone" x={d.now} y={d.plot.top} width={Math.max(0, d.plot.right - d.now)} height={d.plot.bottom - d.plot.top} /> : null}
          {d.yTicks.map((t) => (
            <g key={t.at}>
              <line class="bt-grid" x1={d.plot.left} x2={d.plot.right} y1={t.y} y2={t.y} />
              <text class="bt-tick num" x={d.plot.left - 8} y={t.y} dy="0.35em" text-anchor="end">
                {t.words}
              </text>
            </g>
          ))}
          {d.band ? <path class="bt-band" d={d.band} /> : null}
          {d.now !== null ? <line class="bt-now" x1={d.now} x2={d.now} y1={d.plot.top} y2={d.plot.bottom} /> : null}
          {d.join ? <path class="bt-join" d={d.join} /> : null}
          {d.dots.map((p, i) => (
            <circle key={i} class="bt-dot" cx={p.x} cy={p.y} r={d.dotRadius} />
          ))}
          {d.later.map((p, i) => (
            <circle key={i} class="bt-later" cx={p.x} cy={p.y} r={Math.max(1.8, d.dotRadius)} />
          ))}
          {d.level ? <line class="bt-level" x1={d.level.x1} x2={d.level.x2} y1={d.level.y} y2={d.level.y} /> : null}
          {d.line ? <line class="bt-line" x1={d.line.x1} y1={d.line.y1} x2={d.line.x2} y2={d.line.y2} pathLength={clear ? 1 : undefined} /> : null}
          {d.ahead ? <path class="bt-ahead" d={d.ahead} /> : null}
          {d.end ? (
            <>
              <circle class="bt-end-dot" cx={d.end.x} cy={d.end.y} r="3" />
              <text class="bt-end num" x={d.end.x + 2} y={d.end.y + (d.end.above ? -9 : 18)} text-anchor="end">
                {d.end.words}
              </text>
            </>
          ) : null}
          {d.xTicks.map((t) => (
            <text key={t.at} class="bt-tick num" x={t.x} y={d.height - 4} text-anchor={t.anchor}>
              {t.words}
            </text>
          ))}
        </svg>
      ) : null}
    </div>
  );
}
