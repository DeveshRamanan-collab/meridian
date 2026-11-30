/**
 * Loading placeholders shaped like the data that is coming (PLAN.md 12.5): a line chart
 * skeleton looks like a line, a sleep skeleton like a hypnogram, never a grey box. A slow
 * 1.6 s shimmer passes over them. Shown only when a result takes longer than 120 ms.
 */
import type { JSX } from "preact";

type Shape = "text" | "line" | "block" | "chart" | "hypnogram" | "bars" | "number";

// Fixed shapes, so a skeleton never flickers between renders.
const BAR_HEIGHTS = [0.52, 0.74, 0.4, 0.88, 0.63, 0.47, 0.7, 0.58, 0.82, 0.36, 0.66, 0.5, 0.77, 0.6];
const STAGES = [0.2, 0.5, 0.8, 0.5, 0.2, 0.5, 0.95, 0.5, 0.2, 0.5, 0.8, 0.2, 0.5, 0.95, 0.5, 0.2];

export function Skeleton(props: { shape?: Shape; width?: number | string; height?: number | string; lines?: number; label?: string; class?: string }) {
  const shape = props.shape ?? "line";
  const style: JSX.CSSProperties = {};
  if (props.width != null) style.width = typeof props.width === "number" ? `${props.width}px` : props.width;
  if (props.height != null) style.height = typeof props.height === "number" ? `${props.height}px` : props.height;
  const base = "skel skel-" + shape + (props.class ? " " + props.class : "");
  const a11y = { role: "status" as const, "aria-label": props.label ?? "Loading" };

  if (shape === "text") {
    const n = props.lines ?? 3;
    return (
      <div class={base} style={style} {...a11y}>
        {Array.from({ length: n }, (_, i) => (
          <span key={i} class="skel-bit" style={{ width: i === n - 1 ? "62%" : i % 2 ? "94%" : "100%" }} />
        ))}
      </div>
    );
  }
  if (shape === "chart") {
    return (
      <div class={base} style={style} {...a11y}>
        <svg viewBox="0 0 300 80" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 52 C 22 40, 38 60, 60 46 S 96 22, 120 34 S 160 62, 184 44 S 226 18, 250 30 S 284 46, 300 36" />
        </svg>
      </div>
    );
  }
  if (shape === "hypnogram") {
    return (
      <div class={base} style={style} {...a11y}>
        {STAGES.map((h, i) => (
          <span key={i} class="skel-bit" style={{ top: `${(1 - h) * 100}%`, left: `${(i / STAGES.length) * 100}%`, width: `${100 / STAGES.length}%` }} />
        ))}
      </div>
    );
  }
  if (shape === "bars") {
    return (
      <div class={base} style={style} {...a11y}>
        {BAR_HEIGHTS.map((h, i) => (
          <span key={i} class="skel-bit" style={{ height: `${h * 100}%` }} />
        ))}
      </div>
    );
  }
  return <div class={base + " skel-bit"} style={style} {...a11y} />;
}
