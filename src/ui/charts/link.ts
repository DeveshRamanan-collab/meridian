/**
 * What linked charts share: the visible window, the time needle and the range lens.
 *
 * One link per view. Every chart given the same link shows the same window, moves its needle
 * together and draws the same lens. Zoom and pan write `range`; they may run a little past
 * the ends of `extent` and are pulled back with `springs.soft` once the gesture stops (the
 * rubber band of PLAN.md 12.4). The arithmetic is exported on its own so it can be tested
 * without a DOM.
 */
import { signal, type Signal } from "@preact/signals";
import type { TimeRange, UtcSeconds } from "@/contracts";
import { springs } from "@/design/tokens";
import { DEFAULT_ZONE } from "@/ui/format";
import { spring, type Spring } from "@/ui/motion/spring";

export interface ChartLink {
  /** The visible window. Zoom and pan write it. */
  range: Signal<TimeRange>;
  /** The time needle; null when the pointer is away. */
  focus: Signal<UtcSeconds | null>;
  /** The range lens. */
  brush: Signal<TimeRange | null>;
  /** First to last data. Pan and zoom rubber-band at its ends. */
  extent: Signal<TimeRange>;
  /** IANA display zone. */
  zone: string;
}

export function createChartLink(init: { range: TimeRange; extent?: TimeRange; zone?: string }): ChartLink {
  return {
    range: signal({ ...init.range }),
    focus: signal<UtcSeconds | null>(null),
    brush: signal<TimeRange | null>(null),
    extent: signal({ ...(init.extent ?? init.range) }),
    zone: init.zone ?? DEFAULT_ZONE,
  };
}

/** The narrowest window a chart zooms to, in seconds. */
export const MIN_SPAN = 20 * 60;
/** How hard the rubber band resists: larger is stiffer. */
const RUBBER = 14;
/** The furthest a window may run past the data, as a fraction of its own width. */
const MAX_OVERSHOOT = 0.3;

export function spanOf(r: TimeRange): number {
  return r.end - r.start;
}

export function sameRange(a: TimeRange, b: TimeRange): boolean {
  return Math.abs(a.start - b.start) < 1e-6 && Math.abs(a.end - b.end) < 1e-6;
}

/** Where a window comes to rest: no wider than the data and inside it. */
export function clampRange(range: TimeRange, extent: TimeRange, minSpan = MIN_SPAN): TimeRange {
  const full = spanOf(extent);
  const span = Math.min(full, Math.max(Math.min(minSpan, full), spanOf(range)));
  const start = Math.min(Math.max(range.start, extent.start), extent.end - span);
  return { start, end: start + span };
}

/**
 * Zooms by `factor` (above 1 zooms in) keeping `anchor` at the same place on screen. Zooming
 * out past the full extent meets growing resistance instead of a hard stop.
 */
export function zoomAround(range: TimeRange, factor: number, anchor: UtcSeconds, extent: TimeRange, minSpan = MIN_SPAN): TimeRange {
  const span = spanOf(range);
  const full = spanOf(extent);
  if (!(span > 0) || !(factor > 0)) return range;
  let next = span / factor;
  next = Math.max(next, Math.min(minSpan, full));
  if (next > full) {
    const from = Math.max(full, span);
    const over = from / full - 1;
    next = Math.min(full * (1 + MAX_OVERSHOOT), from + Math.max(0, next - from) / (1 + over * RUBBER));
  }
  if (next > full) {
    const mid = (extent.start + extent.end) / 2;
    return { start: mid - next / 2, end: mid + next / 2 };
  }
  const f = Math.min(1, Math.max(0, (anchor - range.start) / span));
  const start = Math.min(Math.max(anchor - f * next, extent.start), extent.end - next);
  return { start, end: start + next };
}

/** Moves the window by `dt` seconds. Past an end of the data each step counts for less. */
export function panBy(range: TimeRange, dt: number, extent: TimeRange): TimeRange {
  const span = spanOf(range);
  const overLeft = Math.max(0, extent.start - range.start);
  const overRight = Math.max(0, range.end - extent.end);
  let step = dt;
  if (dt < 0 && overLeft > 0) step = dt / (1 + (overLeft / span) * RUBBER * 4);
  else if (dt > 0 && overRight > 0) step = dt / (1 + (overRight / span) * RUBBER * 4);
  const limit = span * MAX_OVERSHOOT;
  const start = Math.min(Math.max(range.start + step, extent.start - limit), extent.end - span + limit);
  return { start, end: start + span };
}

/** Moves the window just far enough for `t` to be visible, with a small margin. */
export function revealTime(range: TimeRange, t: UtcSeconds, extent: TimeRange): TimeRange {
  const span = spanOf(range);
  const margin = span * 0.06;
  let start = range.start;
  if (t < range.start + margin) start = t - margin;
  else if (t > range.end - margin) start = t + margin - span;
  else return range;
  return clampRange({ start, end: start + span }, extent, 0);
}

// ───────────────────────────────────────────────────────────── gestures on a link

interface LinkMotion {
  glide: Spring | null;
  timer: ReturnType<typeof setTimeout> | null;
}

const motion = new WeakMap<ChartLink, LinkMotion>();

function motionOf(link: ChartLink): LinkMotion {
  let m = motion.get(link);
  if (!m) {
    m = { glide: null, timer: null };
    motion.set(link, m);
  }
  return m;
}

function stopGlide(link: ChartLink): void {
  const m = motionOf(link);
  if (m.glide) {
    m.glide.dispose();
    m.glide = null;
  }
}

/** Animates the window to `target` with `springs.soft` (at once when motion is reduced). */
export function glideTo(link: ChartLink, target: TimeRange): void {
  stopGlide(link);
  const from = link.range.peek();
  if (sameRange(from, target)) return;
  const m = motionOf(link);
  const s = spring(
    0,
    springs.soft,
    (p) => {
      link.range.value = { start: from.start + (target.start - from.start) * p, end: from.end + (target.end - from.end) * p };
      if (p === 1 && m.glide === s) m.glide = null;
    },
    { restDelta: 0.0005 },
  );
  m.glide = s;
  s.set(1);
}

/** Pulls a window that ran past the data back inside it. */
export function settleLink(link: ChartLink): void {
  const m = motionOf(link);
  if (m.timer) {
    clearTimeout(m.timer);
    m.timer = null;
  }
  glideTo(link, clampRange(link.range.peek(), link.extent.peek()));
}

function settleSoon(link: ChartLink): void {
  const m = motionOf(link);
  if (m.timer) clearTimeout(m.timer);
  m.timer = setTimeout(() => {
    m.timer = null;
    settleLink(link);
  }, 140);
}

/** One step of a pinch: zoom around `anchor` (the middle of the window when omitted). */
export function zoomLink(link: ChartLink, factor: number, anchor?: UtcSeconds): void {
  stopGlide(link);
  const r = link.range.peek();
  link.range.value = zoomAround(r, factor, anchor ?? (r.start + r.end) / 2, link.extent.peek());
  settleSoon(link);
}

/** One step of a two-finger pan. */
export function panLink(link: ChartLink, dt: number): void {
  stopGlide(link);
  link.range.value = panBy(link.range.peek(), dt, link.extent.peek());
  settleSoon(link);
}

/** A keyboard or button zoom: glides to the new window. */
export function zoomLinkTo(link: ChartLink, factor: number, anchor?: UtcSeconds): void {
  const r = link.range.peek();
  const extent = link.extent.peek();
  glideTo(link, clampRange(zoomAround(r, factor, anchor ?? (r.start + r.end) / 2, extent), extent));
}

/** Shows everything from the first to the last data. */
export function fitLink(link: ChartLink): void {
  glideTo(link, { ...link.extent.peek() });
}

/** Zooms to a range, for the lens toolbar's "Zoom to". */
export function showRange(link: ChartLink, range: TimeRange): void {
  glideTo(link, clampRange(range, link.extent.peek()));
}

/** True when the window shows the whole extent. */
export function isFitted(link: ChartLink): boolean {
  return sameRange(link.range.value, link.extent.value);
}
