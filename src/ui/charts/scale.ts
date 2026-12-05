/**
 * Scales for the chart kit: time to pixels, values to pixels, and "nice" value ticks.
 * Pure arithmetic with no DOM access, so it runs under Node for tests.
 */
import type { TimeRange } from "@/contracts";

/** Maps UTC seconds to CSS pixels along x. `k` is pixels per second. */
export interface TimeScale {
  t0: number;
  t1: number;
  x0: number;
  x1: number;
  k: number;
}

export function makeTimeScale(range: TimeRange, x0: number, x1: number): TimeScale {
  const span = Math.max(1e-9, range.end - range.start);
  return { t0: range.start, t1: range.end, x0, x1, k: (x1 - x0) / span };
}

export function xOf(s: TimeScale, t: number): number {
  return s.x0 + (t - s.t0) * s.k;
}

/** The inverse of `xOf`. */
export function tOf(s: TimeScale, x: number): number {
  return s.t0 + (x - s.x0) / s.k;
}

/** Maps values to CSS pixels along y. `y0` is the pixel of `d0` (the bottom), `y1` of `d1`. */
export interface ValueScale {
  d0: number;
  d1: number;
  y0: number;
  y1: number;
}

export function yOf(s: ValueScale, v: number): number {
  const span = s.d1 - s.d0 || 1;
  return s.y0 + ((v - s.d0) / span) * (s.y1 - s.y0);
}

export function vOf(s: ValueScale, y: number): number {
  const h = s.y1 - s.y0 || 1;
  return s.d0 + ((y - s.y0) / h) * (s.d1 - s.d0);
}

/** Steps that suit minutes: a quarter of an hour, half an hour, whole hours. */
export const DURATION_LADDER: readonly number[] = [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360, 720, 1440];

/**
 * A step of 1, 2 or 5 times a power of ten that gives about `count` intervals over `span`.
 * Given a `ladder`, the step is taken from it instead (durations read badly in tens).
 */
export function niceStep(span: number, count: number, ladder?: readonly number[]): number {
  if (!(span > 0) || !(count > 0)) return 1;
  const raw = span / count;
  if (ladder && ladder.length > 0) {
    for (const s of ladder) if (s >= raw / 1.4) return s;
    return ladder[ladder.length - 1]!;
  }
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const frac = raw / pow;
  const mult = frac < 1.5 ? 1 : frac < 3.5 ? 2 : frac < 7.5 ? 5 : 10;
  return mult * pow;
}

/** Tick values at multiples of a nice step inside [d0, d1]. */
export function niceTicks(d0: number, d1: number, count: number, ladder?: readonly number[]): number[] {
  if (!Number.isFinite(d0) || !Number.isFinite(d1) || d1 <= d0) return [];
  const step = niceStep(d1 - d0, Math.max(1, count), ladder);
  const out: number[] = [];
  const first = Math.ceil(d0 / step - 1e-9);
  const last = Math.floor(d1 / step + 1e-9);
  for (let i = first; i <= last; i++) out.push(+(i * step).toPrecision(12));
  return out;
}

/**
 * `niceTicks` whose labels are all different, and two of them at least where that can be had.
 *
 * Where the step is finer than the labels can say (57, 57.5 and 58 written as whole beats read
 * "57, 58, 58"), the step is coarsened until no two ticks read the same. Where the coarse step
 * leaves one tick (72 to 84 in tens has only 80), a finer step is tried, because one number
 * does not make a scale: the reader cannot tell how far a point is from it. A finer step that
 * gives more than one tick too many is thinned evenly. If no step gives two different labels,
 * the first tick of each label is kept.
 */
export function distinctTicks(d0: number, d1: number, count: number, label: (v: number) => string, ladder?: readonly number[]): number[] {
  const want = Math.max(1, Math.floor(count));
  const distinct = (ticks: number[]) => new Set(ticks.map(label)).size === ticks.length;
  let ticks: number[] = [];
  let found: number[] | null = null;
  for (let c = want; c >= 1; c--) {
    ticks = niceTicks(d0, d1, c, ladder);
    if (distinct(ticks)) {
      found = ticks;
      break;
    }
  }
  if (found && found.length >= 2) return found;
  for (let c = want + 1; c <= want + 8; c++) {
    const finer = niceTicks(d0, d1, c, ladder);
    if (finer.length < 2) continue;
    const every = Math.ceil(finer.length / (want + 1));
    const thinned = every > 1 ? finer.filter((_, i) => i % every === 0) : finer;
    if (thinned.length >= 2 && distinct(thinned)) return thinned;
  }
  if (found) return found;
  const seen = new Set<string>();
  return ticks.filter((v) => {
    const text = label(v);
    if (seen.has(text)) return false;
    seen.add(text);
    return true;
  });
}

/**
 * Widens [lo, hi] to multiples of a nice step, so the top and bottom gridlines sit on round
 * numbers. `zero` pins the bottom at zero (bars). A flat or empty input still gives a
 * usable domain.
 */
export function niceDomain(lo: number, hi: number, count = 4, zero = false, ladder?: readonly number[]): [number, number] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1];
  if (zero) lo = Math.min(0, lo);
  if (hi === lo) {
    const pad = Math.abs(hi) > 0 ? Math.abs(hi) * 0.1 : 1;
    lo = zero ? lo : lo - pad;
    hi += pad;
  }
  const step = niceStep(hi - lo, count, ladder);
  const d0 = Math.floor(lo / step + 1e-9) * step;
  const d1 = Math.ceil(hi / step - 1e-9) * step;
  return [+d0.toPrecision(12), +d1.toPrecision(12)];
}

/** `x` snapped to the centre of a device pixel, so a 1 px line is crisp at any pixel ratio. */
export function crisp(x: number, dpr: number): number {
  return (Math.floor(x * dpr) + 0.5) / dpr;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
