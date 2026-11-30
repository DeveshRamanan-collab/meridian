/**
 * The engine of one chart lane: sizing, the two canvases, the needle, the lens, zoom and
 * pan, the keyboard, and the readout card. It knows nothing about what a chart shows; a
 * `LanePainter` paints the data and answers questions about the moment under the needle.
 *
 * How it keeps scrubbing cheap (PLAN.md 12.3 and 26):
 *  - Two stacked canvases. The data canvas is repainted only when the window, the size, the
 *    theme or the painter changes. Moving the needle or the lens repaints only the overlay.
 *  - Hit-testing reads one entry of a per-pixel-column index built at the last data repaint.
 *  - Nothing runs while nothing changes: the lane subscribes to the shared frame loop when it
 *    is dirty and leaves it as soon as it has drawn.
 *  - The readout card is plain DOM written with `textContent`, touched only when the bin
 *    under the needle changes, and moved by a transform.
 */
import { effect } from "@preact/signals";
import type { TimeRange } from "@/contracts";
import { cssName } from "@/design/palette";
import { colors, pixelRatio, springs, theme, withAlpha, type Palette } from "@/design/tokens";
import { onFrame } from "@/ui/motion/frame";
import { spring } from "@/ui/motion/spring";
import { fitLink, panLink, revealTime, sameRange, zoomLink, zoomLinkTo, type ChartLink } from "./link";
import { MATURITY } from "./maturity";
import { trackProximity } from "./proximity";
import { clamp, crisp, makeTimeScale, tOf, xOf } from "./scale";
import { buildColumnIndex, snapToColumn, SNAP_PX, SNAP_TOUCH_PX } from "./series";
import type { Geometry, LanePainter, PaintEnv, Readout, SnapPoints } from "./types";

export interface LaneElements {
  /** The outer element of the chart: carries `data-near` for the controls. */
  root: HTMLElement;
  /** Receives pointer, wheel and key events; its size is the size of the canvases. */
  stage: HTMLElement;
  /** The focusable `role="img"` wrapper around the canvases. */
  plot: HTMLElement;
  data: HTMLCanvasElement;
  overlay: HTMLCanvasElement;
  hatch: HTMLElement;
  card: HTMLElement | null;
  lensbar: HTMLElement | null;
  live: HTMLElement | null;
}

export interface LanePad {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface LaneOptions {
  link: ChartLink;
  painter: LanePainter;
  pad: LanePad;
  /** The surface the chart sits on. */
  ground: keyof Palette;
  onRangeSettled?(range: TimeRange, widthPx: number): void;
  onPointClick?(t: number): void;
}

export interface Lane {
  update(next: LaneOptions): void;
  /** Draws now whatever is pending, instead of on the next frame. */
  flush(): void;
  dispose(): void;
}

const lanes = new Set<Lane>();

/** Draws every chart's pending work now. For measuring draw time and for tests. */
export function flushCharts(): void {
  for (const lane of lanes) lane.flush();
}

const MARKER_SNAP_PX = 14;
const HANDLE_PX = 7;

type Drag = { mode: "new" | "start" | "end" | "move"; anchor: number; grab: number; id: number };

export function createLane(el: LaneElements, initial: LaneOptions): Lane {
  let o = initial;
  let width = 0;
  let height = 0;
  let g: Geometry | null = null;
  let dirtyData = true;
  let dirtyOverlay = true;
  let stopFrame: (() => void) | null = null;
  let disposed = false;

  let inside = false;
  let keyboard = false;
  let touch = false;
  let pointerX: number | null = null;
  let pointerAlt = false;
  let drag: Drag | null = null;
  let press: { x: number; y: number } | null = null;
  let keyAnchor: number | null = null;
  let cursor = "";

  let points: SnapPoints | null = null;
  let pointIndex: Int32Array | null = null;
  let markers: SnapPoints | null = null;
  let markerIndex: Int32Array | null = null;

  let fast = false;
  let lastRange: TimeRange | null = null;
  let fastTimer: ReturnType<typeof setTimeout> | null = null;
  let settledTimer: ReturnType<typeof setTimeout> | null = null;
  let nearTimer: ReturnType<typeof setTimeout> | null = null;

  let cardKey = "";
  let cardOn = false;
  let cardW = 0;
  let cardMeasured = 0;
  let cardRows = -1;
  let hoverKey: number | null = null;
  let barOn = false;
  let barW = 0;
  let barH = 0;

  const dataCtx = el.data.getContext("2d");
  const overCtx = el.overlay.getContext("2d");

  const hoverK = spring(0, springs.snappy, invalidateOverlay);
  const bloom = spring(1, springs.snappy, invalidateOverlay);
  const cardX = spring(0, springs.soft, (x) => {
    if (el.card) el.card.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0)`;
  });

  const proximity = trackProximity(el.root, (near) => {
    if (nearTimer) clearTimeout(nearTimer);
    nearTimer = null;
    if (near) el.root.dataset.near = "1";
    else
      nearTimer = setTimeout(() => {
        delete el.root.dataset.near;
      }, 600);
  });

  // ── scheduling

  function schedule(): void {
    if (!stopFrame && !disposed) stopFrame = onFrame(frame);
  }

  function invalidateData(): void {
    dirtyData = true;
    schedule();
  }

  function invalidateOverlay(): void {
    dirtyOverlay = true;
    schedule();
  }

  function draw(): void {
    if (disposed) return;
    if (dirtyData) drawData();
    if (dirtyOverlay) drawOverlay();
  }

  function frame(): void {
    draw();
    if (!dirtyData && !dirtyOverlay && stopFrame) {
      stopFrame();
      stopFrame = null;
    }
  }

  function env(): PaintEnv {
    const palette = colors.value;
    return { palette, night: theme.value === "night", fast, zone: o.link.zone, ground: palette[o.ground] };
  }

  // ── the data canvas

  function drawData(): void {
    dirtyData = false;
    if (!dataCtx || width < 2 || height < 2) return;
    const dpr = pixelRatio.value;
    const W = Math.round(width * dpr);
    const H = Math.round(height * dpr);
    for (const c of [el.data, el.overlay]) {
      if (c.width !== W || c.height !== H) {
        c.width = W;
        c.height = H;
      }
    }
    const plot = {
      x: o.pad.left,
      y: o.pad.top,
      w: Math.max(1, width - o.pad.left - o.pad.right),
      h: Math.max(1, height - o.pad.top - o.pad.bottom),
    };
    g = { width, height, dpr, plot, scale: makeTimeScale(o.link.range.peek(), plot.x, plot.x + plot.w) };
    dataCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    dataCtx.clearRect(0, 0, width, height);
    o.painter.paint(dataCtx, g, env());
    points = o.painter.snapPoints?.(g) ?? null;
    pointIndex = points ? buildColumnIndex(points.xs, plot.w) : null;
    markers = o.painter.snapMarkers?.(g) ?? null;
    markerIndex = markers ? buildColumnIndex(markers.xs, plot.w) : null;
    placeHatch(g);
    // The window moved under a resting pointer: keep the needle under the pointer.
    if (inside && pointerX !== null && !drag && !keyboard) o.link.focus.value = timeAt(pointerX, pointerAlt);
    dirtyOverlay = true;
  }

  function placeHatch(geo: Geometry): void {
    const spans = o.painter.hatch?.(geo) ?? [];
    const s = el.hatch.style;
    s.left = `${geo.plot.x}px`;
    s.top = `${geo.plot.y}px`;
    s.width = `${geo.plot.w}px`;
    s.height = `${geo.plot.h}px`;
    const count = Math.min(spans.length, 48);
    while (el.hatch.childElementCount < count) {
      const d = document.createElement("div");
      d.className = "mc-hatch-span";
      el.hatch.appendChild(d);
    }
    for (let i = 0; i < el.hatch.childElementCount; i++) {
      const d = el.hatch.children[i] as HTMLElement;
      if (i >= count) {
        d.hidden = true;
        continue;
      }
      const a = clamp(xOf(geo.scale, spans[i]!.start) - geo.plot.x, 0, geo.plot.w);
      const b = clamp(xOf(geo.scale, spans[i]!.end) - geo.plot.x, 0, geo.plot.w);
      d.hidden = b - a < 1;
      d.style.transform = `translateX(${a.toFixed(2)}px)`;
      d.style.width = `${(b - a).toFixed(2)}px`;
    }
  }

  // ── the overlay canvas: gridlines, lens, needle, hovered marks

  function drawOverlay(): void {
    dirtyOverlay = false;
    if (!overCtx || !g) return;
    const ctx = overCtx;
    const { plot, dpr } = g;
    const e = env();
    const p = e.palette;
    const k = hoverK.value;
    const focus = o.link.focus.peek();
    const brush = o.link.brush.peek();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, g.width, g.height);
    const right = plot.x + plot.w;
    const bottom = plot.y + plot.h;

    if (k > 0.01) {
      ctx.globalAlpha = k;
      ctx.strokeStyle = p.line;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const y of o.painter.gridY?.(g) ?? []) {
        if (y < plot.y - 0.5 || y > bottom - 1) continue;
        ctx.moveTo(plot.x, crisp(y, dpr));
        ctx.lineTo(right, crisp(y, dpr));
      }
      for (const x of o.painter.gridX?.(g) ?? []) {
        if (x < plot.x + 1 || x > right - 1) continue;
        ctx.moveTo(crisp(x, dpr), plot.y);
        ctx.lineTo(crisp(x, dpr), bottom);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    const focusX = focus === null ? NaN : xOf(g.scale, focus);
    const focusIn = focusX >= plot.x - 0.5 && focusX <= right + 0.5;

    if (focus !== null && focusIn && k > 0.01) {
      const span = o.painter.hoverSpan?.(focus);
      if (span) {
        const a = clamp(xOf(g.scale, span.start), plot.x, right);
        const b = clamp(xOf(g.scale, span.end), plot.x, right);
        ctx.fillStyle = withAlpha(e.ground, 0.4 * k);
        ctx.fillRect(plot.x, plot.y - 1, a - plot.x, plot.h + 1);
        ctx.fillRect(b, plot.y - 1, right - b, plot.h + 1);
      }
    }

    if (brush) {
      const a = clamp(xOf(g.scale, brush.start), plot.x, right);
      const b = clamp(xOf(g.scale, brush.end), plot.x, right);
      if (b - a > 0.5) {
        ctx.fillStyle = p.select;
        ctx.fillRect(a, plot.y, b - a, plot.h);
        const sheen = ctx.createLinearGradient(0, plot.y, 0, bottom);
        sheen.addColorStop(0, withAlpha(p.focus, 0.16));
        sheen.addColorStop(0.45, withAlpha(p.focus, 0));
        ctx.fillStyle = sheen;
        ctx.fillRect(a, plot.y, b - a, plot.h);
        ctx.strokeStyle = withAlpha(p.focus, 0.85);
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (const [x, raw] of [
          [a, xOf(g.scale, brush.start)],
          [b, xOf(g.scale, brush.end)],
        ] as const) {
          if (raw < plot.x - 0.5 || raw > right + 0.5) continue;
          ctx.moveTo(crisp(x, dpr), plot.y);
          ctx.lineTo(crisp(x, dpr), bottom);
        }
        ctx.stroke();
        // The two handles.
        const hh = plot.h >= 40 ? 22 : 0;
        const hy = plot.y + (plot.h - hh) / 2;
        for (const [x, raw] of hh === 0 ? [] : ([
          [a, xOf(g.scale, brush.start)],
          [b, xOf(g.scale, brush.end)],
        ] as const)) {
          if (raw < plot.x - 0.5 || raw > right + 0.5) continue;
          ctx.beginPath();
          ctx.roundRect(crisp(x, dpr) - 3, hy, 6, hh, 3);
          ctx.fillStyle = p.focus;
          ctx.fill();
          ctx.strokeStyle = e.ground;
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
      }
    }

    if (focus !== null && focusIn) {
      ctx.strokeStyle = withAlpha(p.text1, 0.55);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(crisp(focusX, dpr), plot.y - 2);
      ctx.lineTo(crisp(focusX, dpr), bottom);
      ctx.stroke();
      o.painter.hover?.(ctx, g, e, focus, bloom.value, k);
    }

    placeCard(focus !== null && focusIn ? focus : null, focusX);
    placeLensbar(brush);
  }

  // ── the readout card

  function placeCard(focus: number | null, focusX: number): void {
    const card = el.card;
    if (!card || !g) return;
    const r = focus === null ? null : (o.painter.readout?.(focus) ?? null);
    if (!r) {
      if (cardOn) {
        card.classList.remove("is-on");
        cardOn = false;
      }
      return;
    }
    if (r.key !== cardKey) {
      cardKey = r.key;
      writeCard(card, r);
      // Reading the width forces a layout, so it is read again at once only when the rows change.
      if (r.rows.length !== cardRows) {
        cardRows = r.rows.length;
        cardMeasured = 0;
      }
      if (keyboard && el.live) {
        el.live.textContent = `${r.title}. ${r.rows.map((row) => [row.label, row.value, row.note].filter(Boolean).join(" ")).join("; ")}`;
      }
    }
    const now = performance.now();
    if (cardW === 0 || now - cardMeasured > 250) {
      cardW = card.offsetWidth;
      cardMeasured = now;
    }
    // Beside the needle; on the other side when there is no room.
    let x = focusX + 12;
    if (x + cardW > g.width - 2) x = focusX - 12 - cardW;
    x = Math.max(2, x);
    if (!cardOn) {
      cardX.jump(x);
      card.classList.add("is-on");
      cardOn = true;
    } else cardX.set(x);
  }

  function writeCard(card: HTMLElement, r: Readout): void {
    let title = card.firstElementChild as HTMLElement | null;
    if (!title) {
      title = document.createElement("div");
      title.className = "mc-card-title";
      card.appendChild(title);
    }
    title.textContent = r.title;
    for (let i = 0; i < r.rows.length; i++) {
      let row = card.children[i + 1] as HTMLElement | undefined;
      if (!row) {
        row = document.createElement("div");
        row.className = "mc-row";
        for (const cls of ["mc-swatch", "mc-row-label", "mc-glyph", "mc-row-value", "mc-row-note"]) {
          const s = document.createElement("span");
          s.className = cls;
          row.appendChild(s);
        }
        card.appendChild(row);
      }
      const d = r.rows[i]!;
      const [swatch, label, glyph, value, note] = row.children as unknown as HTMLElement[];
      row.hidden = false;
      row.style.setProperty("--tone", `var(${cssName(d.color)})`);
      swatch!.dataset.shape = d.shape;
      label!.textContent = d.label;
      // The glyph keeps its grid cell when a row has no evidence kind, so values stay in one column.
      if (d.maturity) {
        glyph!.dataset.m = d.maturity;
        glyph!.title = MATURITY[d.maturity].label;
      } else {
        delete glyph!.dataset.m;
        glyph!.removeAttribute("title");
      }
      value!.textContent = d.value;
      value!.classList.toggle("mono", !!d.mono);
      note!.textContent = d.note ?? "";
      note!.hidden = !d.note;
    }
    for (let i = r.rows.length + 1; i < card.children.length; i++) (card.children[i] as HTMLElement).hidden = true;
  }

  // ── the lens toolbar

  function placeLensbar(brush: TimeRange | null): void {
    const bar = el.lensbar;
    if (!bar || !g) return;
    if (!brush) {
      if (barOn) {
        bar.classList.remove("is-on");
        barOn = false;
      }
      return;
    }
    if (!barOn) {
      bar.classList.add("is-on");
      barOn = true;
      barW = bar.offsetWidth;
      barH = bar.offsetHeight;
    }
    const { plot } = g;
    const a = clamp(xOf(g.scale, brush.start), plot.x, plot.x + plot.w);
    const b = clamp(xOf(g.scale, brush.end), plot.x, plot.x + plot.w);
    const x = clamp((a + b) / 2 - barW / 2, 0, Math.max(0, g.width - barW));
    bar.style.transform = `translate3d(${x.toFixed(1)}px, ${(plot.y - barH - 6).toFixed(1)}px, 0)`;
  }

  // ── pointer

  function localX(e: { clientX: number }): number {
    return e.clientX - proximity.rect().left;
  }

  /** The time under `x`, snapped to the nearest mark unless `free` (Alt is held). */
  function timeAt(x: number, free: boolean): number {
    if (!g) return o.link.range.peek().start;
    const { plot } = g;
    const px = clamp(x, plot.x, plot.x + plot.w) - plot.x;
    if (!free) {
      const pi = points && pointIndex ? snapToColumn(pointIndex, points.xs, px, touch ? SNAP_TOUCH_PX : SNAP_PX) : -1;
      const mi = markers && markerIndex ? snapToColumn(markerIndex, markers.xs, px, MARKER_SNAP_PX) : -1;
      if (mi >= 0) {
        const dm = Math.abs(markers!.xs[mi]! - px);
        const dp = pi >= 0 ? Math.abs(points!.xs[pi]! - px) : Infinity;
        // A marker holds the needle a little longer than a point, but a clearly nearer point wins.
        if (dm <= dp + 3) return markers!.ts[mi]!;
      }
      if (pi >= 0) return points!.ts[pi]!;
    }
    return tOf(g.scale, px + plot.x);
  }

  function handleAt(x: number): "start" | "end" | "move" | null {
    const brush = o.link.brush.peek();
    if (!brush || !g) return null;
    const a = xOf(g.scale, brush.start);
    const b = xOf(g.scale, brush.end);
    if (Math.abs(x - a) <= HANDLE_PX && Math.abs(x - a) <= Math.abs(x - b)) return "start";
    if (Math.abs(x - b) <= HANDLE_PX) return "end";
    return x > a && x < b ? "move" : null;
  }

  function setCursor(next: string): void {
    if (next === cursor) return;
    cursor = next;
    el.stage.style.cursor = next;
  }

  function onPointerEnter(): void {
    inside = true;
    proximity.invalidate();
  }

  function onPointerMove(e: PointerEvent): void {
    if (!g) return;
    touch = e.pointerType === "touch";
    const x = localX(e);
    pointerX = x;
    pointerAlt = e.altKey;
    inside = true;
    if (drag) {
      dragTo(x, e.altKey);
      return;
    }
    const h = handleAt(x);
    setCursor(h === "start" || h === "end" ? "ew-resize" : h === "move" ? "grab" : e.shiftKey ? "crosshair" : "");
    o.link.focus.value = timeAt(x, e.altKey);
  }

  function onPointerLeave(): void {
    inside = false;
    pointerX = null;
    if (!drag && !keyboard) o.link.focus.value = null;
  }

  function onPointerDown(e: PointerEvent): void {
    if (!g || e.button !== 0) return;
    if (e.target instanceof Element && e.target.closest("button")) return;
    touch = e.pointerType === "touch";
    const x = localX(e);
    pointerX = x;
    const h = handleAt(x);
    const brush = o.link.brush.peek();
    if ((h === "start" || h === "end") && brush) drag = { mode: h, anchor: h === "start" ? brush.end : brush.start, grab: 0, id: e.pointerId };
    else if (e.shiftKey) {
      const t = timeAt(x, e.altKey);
      drag = { mode: "new", anchor: t, grab: 0, id: e.pointerId };
      o.link.brush.value = { start: t, end: t };
    } else if (h === "move" && brush) drag = { mode: "move", anchor: brush.end - brush.start, grab: tOf(g.scale, x) - brush.start, id: e.pointerId };
    else {
      press = { x: e.clientX, y: e.clientY };
      o.link.focus.value = timeAt(x, e.altKey);
      return;
    }
    e.preventDefault();
    el.stage.setPointerCapture(e.pointerId);
    setCursor(drag.mode === "move" ? "grabbing" : "ew-resize");
  }

  function dragTo(x: number, free: boolean): void {
    if (!drag || !g) return;
    const extent = o.link.extent.peek();
    if (drag.mode === "move") {
      const start = clamp(tOf(g.scale, x) - drag.grab, extent.start, extent.end - drag.anchor);
      o.link.brush.value = { start, end: start + drag.anchor };
      return;
    }
    const t = clamp(timeAt(x, free), extent.start, extent.end);
    o.link.brush.value = { start: Math.min(drag.anchor, t), end: Math.max(drag.anchor, t) };
    o.link.focus.value = t;
  }

  function onPointerUp(e: PointerEvent): void {
    if (drag) {
      if (el.stage.hasPointerCapture(drag.id)) el.stage.releasePointerCapture(drag.id);
      const brush = o.link.brush.peek();
      if (g && brush && (brush.end - brush.start) * g.scale.k < 3) o.link.brush.value = null;
      drag = null;
      setCursor("");
      if (!inside && !keyboard) o.link.focus.value = null;
      return;
    }
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 4) {
      const t = o.link.focus.peek();
      if (t !== null) o.onPointClick?.(t);
    }
    press = null;
  }

  function onWheel(e: WheelEvent): void {
    if (!g) return;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? g.plot.w : 1;
    if (e.ctrlKey) {
      // A trackpad pinch arrives as a wheel event with ctrlKey: zoom around the pointer's time.
      e.preventDefault();
      const x = clamp(localX(e), g.plot.x, g.plot.x + g.plot.w);
      zoomLink(o.link, Math.exp(-e.deltaY * unit * 0.012), tOf(g.scale, x));
    } else if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      e.preventDefault();
      panLink(o.link, (e.deltaX * unit) / g.scale.k);
    }
  }

  // ── keyboard

  function centreTime(): number {
    if (!g) return o.link.range.peek().start;
    return timeAt(g.plot.x + g.plot.w / 2, false);
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (!g || e.target !== el.plot || e.metaKey || e.ctrlKey) return;
    const link = o.link;
    const focus = link.focus.peek();
    const snap = (t: number) => (o.painter.keySnap ? o.painter.keySnap(t) : t);
    switch (e.key) {
      case "ArrowLeft":
      case "ArrowRight": {
        const dir = e.key === "ArrowLeft" ? -1 : 1;
        const step = o.painter.keyStep(g);
        const extent = link.extent.peek();
        const from = snap(focus ?? centreTime());
        const next = clamp(focus === null ? from : snap(from + dir * step), extent.start, extent.end - 1e-3);
        if (e.shiftKey) {
          if (keyAnchor === null) keyAnchor = from;
          const half = o.painter.keySnap ? step / 2 : 0;
          const a = Math.min(keyAnchor, next) - half;
          const b = Math.max(keyAnchor, next) + half;
          link.brush.value = b - a > 0 ? { start: a, end: b } : null;
        } else keyAnchor = null;
        link.focus.value = next;
        const shown = revealTime(link.range.peek(), next, extent);
        if (!sameRange(shown, link.range.peek())) link.range.value = shown;
        break;
      }
      case "+":
      case "=":
        zoomLinkTo(link, 1.6, focus ?? undefined);
        break;
      case "-":
      case "_":
        zoomLinkTo(link, 1 / 1.6, focus ?? undefined);
        break;
      case "0":
        fitLink(link);
        break;
      case "Escape":
        keyAnchor = null;
        if (link.brush.peek()) link.brush.value = null;
        else link.focus.value = null;
        break;
      case "Enter":
      case " ":
        if (focus !== null) o.onPointClick?.(focus);
        break;
      default:
        return;
    }
    e.preventDefault();
  }

  function onFocus(): void {
    keyboard = el.plot.matches(":focus-visible");
    if (keyboard && o.link.focus.peek() === null) o.link.focus.value = centreTime();
  }

  function onBlur(): void {
    keyboard = false;
    keyAnchor = null;
    if (!inside) o.link.focus.value = null;
  }

  // ── inputs

  function queueSettled(): void {
    if (settledTimer) clearTimeout(settledTimer);
    settledTimer = setTimeout(() => {
      settledTimer = null;
      if (g && !disposed) o.onRangeSettled?.(o.link.range.peek(), g.plot.w);
    }, 180);
  }

  let stopEffects: (() => void)[] = [];

  function bind(): void {
    for (const stop of stopEffects) stop();
    const link = o.link;
    lastRange = null;
    stopEffects = [
      effect(() => {
        const r = link.range.value;
        void colors.value;
        void pixelRatio.value;
        if (lastRange && !sameRange(lastRange, r)) {
          fast = true;
          if (fastTimer) clearTimeout(fastTimer);
          fastTimer = setTimeout(() => {
            fast = false;
            fastTimer = null;
            invalidateData();
          }, 160);
          queueSettled();
        }
        lastRange = r;
        invalidateData();
      }),
      effect(() => {
        const f = link.focus.value;
        void link.brush.value;
        hoverK.set(f === null ? 0 : 1);
        const key = f === null ? null : o.painter.keySnap ? o.painter.keySnap(f) : f;
        if (key !== hoverKey) {
          hoverKey = key;
          if (key !== null) {
            bloom.jump(1);
            bloom.set(1.6);
          }
        }
        invalidateOverlay();
      }),
    ];
  }

  const resize = new ResizeObserver((entries) => {
    const box = entries[0]?.contentRect;
    if (!box) return;
    proximity.invalidate();
    if (Math.abs(box.width - width) < 0.01 && Math.abs(box.height - height) < 0.01) return;
    width = box.width;
    height = box.height;
    invalidateData();
    queueSettled();
  });
  resize.observe(el.stage);

  el.stage.addEventListener("pointerenter", onPointerEnter);
  el.stage.addEventListener("pointermove", onPointerMove);
  el.stage.addEventListener("pointerleave", onPointerLeave);
  el.stage.addEventListener("pointerdown", onPointerDown);
  el.stage.addEventListener("pointerup", onPointerUp);
  el.stage.addEventListener("pointercancel", onPointerUp);
  el.stage.addEventListener("wheel", onWheel, { passive: false });
  el.stage.addEventListener("keydown", onKeyDown);
  el.plot.addEventListener("focus", onFocus);
  el.plot.addEventListener("blur", onBlur);
  bind();

  const lane: Lane = {
    update(next) {
      const relink = next.link !== o.link;
      const repaint = relink || next.painter !== o.painter || next.ground !== o.ground || next.pad.left !== o.pad.left || next.pad.right !== o.pad.right || next.pad.top !== o.pad.top || next.pad.bottom !== o.pad.bottom;
      o = next;
      if (relink) bind();
      if (repaint) {
        cardKey = "";
        invalidateData();
      }
    },
    flush: draw,
    dispose() {
      disposed = true;
      lanes.delete(lane);
      for (const stop of stopEffects) stop();
      if (stopFrame) stopFrame();
      stopFrame = null;
      resize.disconnect();
      proximity.dispose();
      hoverK.dispose();
      bloom.dispose();
      cardX.dispose();
      for (const t of [fastTimer, settledTimer, nearTimer]) if (t) clearTimeout(t);
      el.stage.removeEventListener("pointerenter", onPointerEnter);
      el.stage.removeEventListener("pointermove", onPointerMove);
      el.stage.removeEventListener("pointerleave", onPointerLeave);
      el.stage.removeEventListener("pointerdown", onPointerDown);
      el.stage.removeEventListener("pointerup", onPointerUp);
      el.stage.removeEventListener("pointercancel", onPointerUp);
      el.stage.removeEventListener("wheel", onWheel);
      el.stage.removeEventListener("keydown", onKeyDown);
      el.plot.removeEventListener("focus", onFocus);
      el.plot.removeEventListener("blur", onBlur);
    },
  };
  lanes.add(lane);
  return lane;
}
