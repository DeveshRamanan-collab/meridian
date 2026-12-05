/**
 * Reading a `SeriesSlice` for drawing: which number a bin shows, where a line must break,
 * which spans are empty, and the per-pixel-column index that makes hit-testing a single
 * array read. Nothing here computes a statistic beyond `sum / count` for a bin's own mean,
 * which the contract stores as two columns. Pure: no DOM access.
 */
import type { SeriesSlice, TimeRange } from "@/contracts";

export type ValueKind = "mean" | "last" | "sum" | "min" | "max";

/** The value of bin `i`, or NaN when the bin is out of range or has no samples. */
export function binValue(s: SeriesSlice, i: number, kind: ValueKind): number {
  if (i < 0 || i >= s.count.length) return NaN;
  const n = s.count[i]!;
  if (n === 0) return NaN;
  switch (kind) {
    case "mean":
      return s.sum[i]! / n;
    case "sum":
      return s.sum[i]!;
    case "min":
      return s.min[i]!;
    case "max":
      return s.max[i]!;
    case "last":
      return s.last[i]!;
  }
}

/** One value per bin, NaN for empty bins. */
export function selectValues(s: SeriesSlice, kind: ValueKind): Float64Array {
  const out = new Float64Array(s.count.length);
  for (let i = 0; i < out.length; i++) out[i] = binValue(s, i, kind);
  return out;
}

/**
 * Where bins sit in time. `starts`, when given, is the UTC start of each bin and wins over
 * `t0 + i * step`: local days and weeks are not all the same length (a daylight-saving day
 * has 23 or 25 hours). Outside `starts` the bins continue at the nominal `step`.
 */
export interface Bins {
  t0: number;
  step: number;
  starts?: ArrayLike<number>;
}

/** Index of the bin that contains `t`. May lie outside the slice. */
export function binAt(s: Bins, t: number): number {
  const st = s.starts;
  if (!st || st.length === 0) return Math.floor((t - s.t0) / s.step);
  const n = st.length;
  if (t < st[0]!) return Math.floor((t - st[0]!) / s.step);
  if (t >= st[n - 1]!) return n - 1 + Math.floor((t - st[n - 1]!) / s.step);
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (st[mid]! <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function binStart(s: Bins, i: number): number {
  const st = s.starts;
  if (!st || st.length === 0) return s.t0 + i * s.step;
  const n = st.length;
  if (i < 0) return st[0]! + i * s.step;
  if (i < n) return st[i]!;
  return st[n - 1]! + (i - n + 1) * s.step;
}

/** Marks are drawn at the middle of their bin. */
export function binCenter(s: Bins, i: number): number {
  return (binStart(s, i) + binStart(s, i + 1)) / 2;
}

/**
 * Fewer bins than this on screen, and a value that belongs to its whole bin is drawn flat across
 * the bin. A week of days (seven bins) keeps its line through the middles of the days.
 */
export const WHOLE_BIN_LIMIT = 4;

/**
 * Whether a layer marked `whole` is drawn as flat steps for the time on screen. One night's
 * sleep onset is a fact about its day, not a point at noon: with one or two days on screen a line
 * between two noons reads as a change during the day, and the points it joins may be off screen.
 */
export function flatAcrossBins(whole: boolean | undefined, step: number, range: TimeRange): boolean {
  if (!whole || !(step > 0)) return false;
  return (range.end - range.start) / step < WHOLE_BIN_LIMIT;
}

/** The widest gap between the bars of two whole bins, in CSS pixels. */
export const WHOLE_BAR_GAP = 40;

/**
 * The space between two neighbouring bars whose bins are `pitch` pixels wide. Narrow bars sit
 * almost shoulder to shoulder; wide ones get air between them, growing smoothly with the pitch.
 * A whole bin's bar (a day's total with one day on screen) stops at `WHOLE_BAR_GAP`, so the bar
 * covers its day and does not end at clock times that mean nothing.
 */
export function barGap(pitch: number, whole = false): number {
  const gap = Math.max(pitch >= 8 ? 2 : pitch >= 4 ? 1 : 0, Math.round(pitch * 0.3 - 4));
  return whole ? Math.min(gap, WHOLE_BAR_GAP) : gap;
}

/**
 * The radius of the dot for a value with no neighbour to join a line to, in CSS pixels. Two such
 * dots are always at least two bins apart, so a dot may be as wide as its bin's pitch allows:
 * 1.5 px where bins are packed (the weight of the line), up to 2.5 px where there is room, so a
 * metric recorded a few times a day (HRV, blood oxygen) can be seen at the Day zoom.
 */
export function singleRadius(pitch: number): number {
  if (!Number.isFinite(pitch)) return 1.5;
  return Math.min(2.5, Math.max(1.5, pitch * 0.9));
}

/**
 * The same for a sparkline, which is a fraction of a lane's height: from the weight of its line
 * (0.75 px) to 1.25 px, always smaller than the dot that marks its last value.
 */
export function sparkDotRadius(pitch: number): number {
  if (!Number.isFinite(pitch)) return 0.75;
  return Math.min(1.25, Math.max(0.75, pitch * 0.45));
}

/** A stretch of bins joined by one line: `from` and `to` are bin indexes, both included. */
export interface Run {
  from: number;
  to: number;
}

/**
 * How long a space between two readings can be and still be the device's own rhythm, in
 * seconds of empty bins. A watch takes a background heart-rate reading every five to ten
 * minutes, so in five-minute bins one or two empty bins between two readings are how the
 * metric is recorded, not a hole in the record.
 */
export const BRIDGE_SECONDS = 600;
/** The most empty bins a line may cross, whatever the bin. */
export const MAX_BRIDGE = 2;

/**
 * How many consecutive empty bins a line crosses at this bin width: two at five minutes, none
 * from ten minutes up. An empty hour or an empty day is always a gap. A drawing rule only:
 * the empty bins stay empty in the readout and in the table.
 */
export function bridgeBins(step: number): number {
  if (!(step > 0)) return 0;
  return Math.min(MAX_BRIDGE, Math.floor(BRIDGE_SECONDS / step));
}

/**
 * Splits bins [i0, i1] into runs of drawable values. A bin whose value is not finite (count 0
 * or NaN) ends the run, so a line is never drawn across missing data. `maxBridge` is how many
 * consecutive empty bins a run may step over: 0 by default, and never more than `MAX_BRIDGE`
 * (see `bridgeBins`).
 */
export function runs(values: ArrayLike<number>, i0 = 0, i1 = values.length - 1, maxBridge = 0): Run[] {
  const bridge = Math.max(0, Math.min(MAX_BRIDGE, Math.floor(maxBridge)));
  const out: Run[] = [];
  const lo = Math.max(0, i0);
  const hi = Math.min(values.length - 1, i1);
  let from = -1;
  let lastGood = -1;
  for (let i = lo; i <= hi; i++) {
    if (Number.isFinite(values[i]!)) {
      if (from < 0) from = i;
      else if (i - lastGood - 1 > bridge) {
        out.push({ from, to: lastGood });
        from = i;
      }
      lastGood = i;
    }
  }
  if (from >= 0) out.push({ from, to: lastGood });
  return out;
}

/** Spans of at least `minBins` consecutive empty bins, as time ranges: where the hatch goes. */
export function emptySpans(values: ArrayLike<number>, bins: Bins, minBins = 1): TimeRange[] {
  const out: TimeRange[] = [];
  let start = -1;
  for (let i = 0; i <= values.length; i++) {
    const empty = i < values.length && !Number.isFinite(values[i]!);
    if (empty && start < 0) start = i;
    else if (!empty && start >= 0) {
      if (i - start >= minBins) out.push({ start: binStart(bins, start), end: binStart(bins, i) });
      start = -1;
    }
  }
  return out;
}

/**
 * The per-pixel-column index. `xs` are the x positions of the points that can be hit, in
 * pixels from the left edge of the plot and sorted ascending; the result has one entry per
 * pixel column holding the position in `xs` of the nearest point, or -1 when there are none.
 * Built once per redraw in O(columns + points); a hit-test afterwards is one array read.
 */
export function buildColumnIndex(xs: ArrayLike<number>, width: number): Int32Array {
  const w = Math.max(0, Math.ceil(width));
  const out = new Int32Array(w);
  const n = xs.length;
  if (n === 0) {
    out.fill(-1);
    return out;
  }
  let k = 0;
  for (let c = 0; c < w; c++) {
    const x = c + 0.5;
    while (k + 1 < n && Math.abs(xs[k + 1]! - x) <= Math.abs(xs[k]! - x)) k++;
    out[c] = k;
  }
  return out;
}

/**
 * The point nearest to `x` (pixels from the left edge of the plot) if it is within
 * `threshold` pixels, else -1. Reads one entry of the index and one of `xs`.
 */
export function snapToColumn(index: Int32Array, xs: ArrayLike<number>, x: number, threshold: number): number {
  if (index.length === 0) return -1;
  const c = Math.max(0, Math.min(index.length - 1, Math.floor(x)));
  const k = index[c]!;
  if (k < 0) return -1;
  return Math.abs(xs[k]! - x) <= threshold ? k : -1;
}

/** Snap distances of PLAN.md 12.3: 10 px for a pointer, 14 px for touch and for markers. */
export const SNAP_PX = 10;
export const SNAP_TOUCH_PX = 14;

function plural(n: number, unit: string): string {
  return `${n}-${unit} bins`;
}

/** "1-hour bins", "5-minute bins", "1-day bins", "1-week bins". */
export function describeStep(step: number): string {
  if (step % 604800 === 0) return plural(step / 604800, "week");
  if (step % 86400 === 0) return plural(step / 86400, "day");
  if (step % 3600 === 0) return plural(step / 3600, "hour");
  if (step % 60 === 0) return plural(step / 60, "minute");
  return plural(step, "second");
}

const kindWords: Record<ValueKind, string> = { mean: "mean", sum: "total", last: "last value", min: "lowest", max: "highest" };

/** The aggregation in use, written small in a corner: "1-hour bins, mean, min–max envelope". */
export function aggregationLabel(step: number, kind: ValueKind, envelope = false): string {
  return `${describeStep(step)}, ${kindWords[kind]}${envelope ? ", min–max envelope" : ""}`;
}

/** The first and last bin whose centre can be seen in `range`, widened by one bin each side. */
export function visibleBins(s: Bins, n: number, range: TimeRange): [number, number] {
  const i0 = Math.max(0, binAt(s, range.start) - 1);
  const i1 = Math.min(n - 1, binAt(s, range.end) + 1);
  return [i0, i1];
}
