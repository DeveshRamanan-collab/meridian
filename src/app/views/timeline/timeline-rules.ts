/**
 * Timeline: which lanes a lens shows, how a lane is drawn, which level of the series
 * pyramid fits the window, and how much to ask the core for. Pure: no DOM, no core calls,
 * and no statistics (every number on a lane is a bin the core returned).
 */
import type { BaselineBand, MetricFamily, MetricId, MetricInfo, SeriesSlice, TimeRange } from "@/contracts";
import { marksMissingDays } from "@/app/charts/day-series";
import { formatPercent } from "@/ui/format";

// ───────────────────────────────────────────────────────────── lenses

export type LensId = "mine" | "sleep" | "heart" | "movement" | "body" | "environment" | "logs";

export interface Lens {
  id: LensId;
  label: string;
  /** Families whose metrics the lens shows. Empty for "mine", which is whatever you arranged. */
  families: MetricFamily[];
  /** Metrics that lead the lens when the vault has them, in this order. */
  first: MetricId[];
}

/** A lane that is not one metric: the night-by-night sleep stages. */
export const STAGES_LANE = "lane:sleep.stages";

/**
 * The sleep intervals as they were recorded: in bed, core, deep, REM and awake, one after
 * another. Binned as one series they are a count of intervals, not minutes asleep, so they are
 * never a lane of their own: the stages lane draws them night by night, and time asleep is a
 * metric the core works out.
 */
export const RAW_SLEEP = "sleep";

/** The metrics that can each be a lane. */
export function laneMetrics(metrics: readonly MetricInfo[]): MetricInfo[] {
  return metrics.filter((m) => m.id !== RAW_SLEEP);
}

/** True when the vault has sleep recordings, so the stages lane has nights to draw. */
export function hasSleep(metrics: readonly MetricInfo[]): boolean {
  return metrics.some((m) => (m.id === RAW_SLEEP || m.id.startsWith(RAW_SLEEP + ".")) && m.first != null && m.last != null);
}

export const LENSES: Lens[] = [
  { id: "mine", label: "My lanes", families: [], first: ["sleep.asleep", "hr.resting", "hrv.sdnn", "steps", "log.energy"] },
  { id: "sleep", label: "Sleep", families: ["sleep"], first: ["sleep.asleep", "sleep.onset", "sleep.wake", "sleep.efficiency", "sleep.deep", "sleep.rem"] },
  { id: "heart", label: "Heart", families: ["heart", "breathing"], first: ["hr", "hr.resting", "hrv.sdnn", "resp", "spo2", "vo2max"] },
  { id: "movement", label: "Movement", families: ["activity", "workouts"], first: ["steps", "energy.active", "exercise.min", "distance", "flights"] },
  { id: "body", label: "Body and mobility", families: ["body", "mobility"], first: ["weight", "bodyfat", "walk.speed", "walk.step_length"] },
  { id: "environment", label: "Environment", families: ["environment"], first: ["daylight.min", "audio.env"] },
  { id: "logs", label: "Logs", families: ["logs", "nutrition", "mind", "reproductive"], first: ["log.energy", "log.fog", "log.mood", "log.caffeine", "log.alcohol"] },
];

export function isLens(v: unknown): v is LensId {
  return typeof v === "string" && LENSES.some((l) => l.id === v);
}

/** The most lanes a lens opens with. More can be added by hand. */
export const LENS_LANES = 6;

/**
 * The lanes a lens opens with: its leading metrics that the vault has, then the rest of its
 * families by how completely they were recorded. Metrics with no records are left out. The
 * Sleep lens starts with the stages lane when there are nights to draw.
 */
export function lensLanes(lens: LensId, metrics: readonly MetricInfo[], max = LENS_LANES): string[] {
  const def = LENSES.find((l) => l.id === lens) ?? LENSES[0]!;
  const have = new Map(laneMetrics(metrics).filter((m) => m.first != null && m.last != null).map((m) => [m.id, m]));
  const out: string[] = lens === "sleep" && hasSleep(metrics) ? [STAGES_LANE] : [];
  for (const id of def.first) if (have.has(id) && out.length < max) out.push(id);
  const rest = [...have.values()].filter((m) => def.families.includes(m.family) && !out.includes(m.id)).sort((a, b) => b.coverage90 - a.coverage90);
  for (const m of rest) if (out.length < max) out.push(m.id);
  return out;
}

// ───────────────────────────────────────────────────────────── arranging lanes

export function addLane(lanes: readonly string[], id: string): string[] {
  return lanes.includes(id) ? [...lanes] : [...lanes, id];
}

export function removeLane(lanes: readonly string[], id: string): string[] {
  return lanes.filter((l) => l !== id);
}

/** Move a lane up (-1) or down (+1); a move past either end returns the list unchanged. */
export function moveLane(lanes: readonly string[], id: string, by: -1 | 1): string[] {
  const i = lanes.indexOf(id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= lanes.length) return [...lanes];
  const next = [...lanes];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

/** Put `ids` at the top, in their order, adding any that are missing (PLAN.md 9.3: the selected metrics lead). */
export function raiseLanes(lanes: readonly string[], ids: readonly string[]): string[] {
  const top = [...new Set(ids)];
  return [...top, ...lanes.filter((l) => !top.includes(l))];
}

/** Lanes that still exist in this snapshot. A lane kept from before for the raw sleep intervals is dropped. */
export function knownLanes(lanes: readonly string[], metrics: readonly MetricInfo[]): string[] {
  const ids = new Set(laneMetrics(metrics).map((m) => m.id));
  return lanes.filter((l) => l === STAGES_LANE || ids.has(l));
}

/**
 * The lanes that metrics chosen on another screen lead with. The raw sleep intervals lead
 * with the stages lane, which is how they are drawn; a metric the vault does not have is left out.
 */
export function wantedLanes(wanted: readonly string[], metrics: readonly MetricInfo[]): string[] {
  const ids = new Set(laneMetrics(metrics).map((m) => m.id));
  const out = wanted.map((id) => (id === RAW_SLEEP && hasSleep(metrics) ? STAGES_LANE : id)).filter((id) => id === STAGES_LANE || ids.has(id));
  return [...new Set(out)];
}

// ───────────────────────────────────────────────────────────── drawing a lane

/**
 * How a lane writes its values, where the unit alone does not say. A share of a whole is kept
 * as a bare ratio (sleep efficiency is 0.92, with the unit "none" and "%" as the unit to show
 * it in); written as it is kept, every tick of its axis read "0.9". It is written as a
 * percentage, with a decimal only where a value needs one.
 */
export function laneFormat(m: Pick<MetricInfo, "unit" | "displayUnits">): ((v: number) => string) | undefined {
  if (m.unit !== "none" || m.displayUnits[0] !== "%") return undefined;
  return (v) => formatPercent(v, Number.isInteger(Math.round(v * 1000) / 10) ? 0 : 1);
}

export interface LaneSpec {
  draw: "bars" | "line";
  value: "sum" | "mean";
  /** Fill from each bin's lowest to highest sample, so a short peak survives a wide bin. */
  envelope: boolean;
}

/**
 * How a metric is drawn. Things that add up over time (steps, minutes asleep, cups) are a bar
 * per bin showing the bin's total. Readings (heart rate, weight) are a line through each bin's
 * mean with the lowest-to-highest envelope behind it. A once-a-day derived value or rating is
 * a plain line.
 */
export function laneSpec(m: Pick<MetricInfo, "kind" | "unit">): LaneSpec {
  if (m.kind === "cumulative" || m.kind === "interval" || m.kind === "category") return { draw: "bars", value: "sum", envelope: false };
  if (m.kind === "derived" || m.unit === "score" || m.unit === "clock") return { draw: "line", value: "mean", envelope: false };
  return { draw: "line", value: "mean", envelope: true };
}

/**
 * True when fewer than a quarter of the bins hold a sample: a reading taken once a night,
 * looked at in five-minute bins. Such a lane is drawn as separate points without hatching
 * every bin between them, because the spaces are how the metric is recorded, not something
 * missing. A drawing choice only: no figure on screen comes from it.
 */
export function isSparse(count: ArrayLike<number>): boolean {
  if (count.length === 0) return false;
  let filled = 0;
  for (let i = 0; i < count.length; i++) if (count[i]! > 0) filled++;
  return filled / count.length < 0.25;
}

/**
 * Whether a line lane hatches its empty bins as "nothing recorded". In bins finer than a day
 * the test is `isSparse`. In day and week bins a missing bin is marked only where at least half
 * the bins hold a value: a weigh-in twice a week leaves most days empty, and hatching them all
 * would cover the lane and say nothing. A drawing choice only.
 */
export function hatchesGaps(step: number, count: ArrayLike<number>): boolean {
  return step >= 86400 ? marksMissingDays(count) : !isSparse(count);
}

/**
 * True when the slice covers all of the time on screen and holds no sample in it: the lane then
 * says that nothing was recorded, instead of showing an empty plot that looks broken. A slice
 * that does not reach both ends of the screen (one still loading, or the edge of what was
 * imported) answers false, because what lies outside it is not known. A check of presence only:
 * no figure on screen comes from it.
 */
export function nothingOnScreen(s: Pick<SeriesSlice, "t0" | "step" | "count" | "starts">, range: TimeRange): boolean {
  const n = s.count.length;
  if (n === 0 || !(range.end > range.start)) return false;
  const startOf = (i: number) => (s.starts && i < s.starts.length ? s.starts[i]! : s.starts && s.starts.length > 0 ? s.starts[s.starts.length - 1]! + (i - s.starts.length + 1) * s.step : s.t0 + i * s.step);
  if (startOf(0) > range.start || startOf(n) < range.end) return false;
  for (let i = 0; i < n; i++) {
    if (s.count[i]! > 0 && startOf(i + 1) > range.start && startOf(i) < range.end) return false;
  }
  return true;
}

// ───────────────────────────────────────────────────────────── your usual range

/**
 * The step a lane's usual range is asked at: the lane's own, when that is a day or a week.
 * Finer bins have none, because a daily normal stretched across hours would hide the daily
 * rhythm (the core refuses it for the same reason).
 */
export function bandStep(step: number): 86400 | 604800 | null {
  return step === 86400 || step === 604800 ? step : null;
}

/**
 * Whether a band the core returned can be drawn behind a series: the same metric, snapshot
 * and step. Each is placed by its own bin starts, so the two need not cover the same range.
 */
export function bandFits(band: BaselineBand | null | undefined, series: Pick<SeriesSlice, "metric" | "snapshot" | "step">): band is BaselineBand {
  return !!band && band.metric === series.metric && band.snapshot === series.snapshot && band.step === series.step;
}

/** True when at least one bin has a band to draw. Early history has none. */
export function bandShows(band: Pick<BaselineBand, "low" | "high">): boolean {
  for (let i = 0; i < band.low.length; i++) if (Number.isFinite(band.low[i]!) && Number.isFinite(band.high[i]!)) return true;
  return false;
}

/** The band's name beside the needle and in the lane's table. Short, so the range itself is never cut off. */
export const BAND_LABEL = "Usual range";

export interface BandKey {
  /** What the lane's label says under the unit. */
  label: string;
  /** How the band was made, in the core's own words, and when it is drawn. */
  tip: string;
  /** False when the lane has no band in this window: the label then says why. */
  drawn: boolean;
}

/**
 * What a lane says about its usual range, or null where it says nothing: at bins finer than a
 * day, and while the band has not been read. The description is the core's (`band.words`);
 * the page adds only when the band is drawn.
 */
export function bandKey(step: number, band: BaselineBand | null | undefined, failed = false): BandKey | null {
  if (bandStep(step) === null) return null;
  if (failed) return { label: "Usual range not available", tip: "The usual range for this lane could not be worked out. The lane itself is complete.", drawn: false };
  if (!band) return null;
  const when = "It is drawn when a lane shows days or weeks.";
  if (!bandShows(band)) return { label: "No usual range yet", tip: `${band.words} Nothing in this window has that much history before it. ${when}`, drawn: false };
  return { label: "Usual range", tip: `${band.words} ${when}`, drawn: true };
}

// ───────────────────────────────────────────────────────────── the pyramid level

/** The narrowest a bin may be drawn, in pixels: bars need room for a gap, a line does not. */
export function minBinPx(spec: LaneSpec): number {
  return spec.draw === "bars" ? 5 : 2.5;
}

/**
 * The finest level the metric has whose bins are still at least `minPx` wide on screen, or
 * its coarsest level when even that is narrower. `resolutions` are seconds per bin.
 */
export function pickStep(span: number, widthPx: number, resolutions: readonly number[], minPx: number): number {
  const levels = [...resolutions].filter((r) => r > 0).sort((a, b) => a - b);
  if (levels.length === 0) return 86400;
  if (!(span > 0) || !(widthPx > 0)) return levels[levels.length - 1]!;
  for (const step of levels) if ((widthPx * step) / span >= minPx) return step;
  return levels[levels.length - 1]!;
}

/** The most bins asked for in one read. */
export const MAX_BINS = 6000;

/**
 * What to ask the core for when the window shows `range`: the window and about as much again
 * on each side, snapped outward to a coarse grid so that panning a little or nudging the zoom
 * asks for the same slice and is answered from the cache. Never more than `MAX_BINS` bins,
 * never outside the data.
 */
export function fetchRange(range: TimeRange, step: number, extent: TimeRange): TimeRange {
  const span = Math.max(step, range.end - range.start);
  // Round the span up to a power of two of the step, so nearby zoom levels share a grid.
  const cells = Math.pow(2, Math.ceil(Math.log2(span / step)));
  const grid = Math.max(step, (cells * step) / 2);
  let start = Math.floor((range.start - span / 2) / grid) * grid;
  let end = Math.ceil((range.end + span / 2) / grid) * grid;
  if ((end - start) / step > MAX_BINS) {
    const mid = (range.start + range.end) / 2;
    start = Math.floor((mid - (MAX_BINS * step) / 2) / step) * step;
    end = start + MAX_BINS * step;
  }
  // The core cuts days and weeks in the display zone, so the ends only need to cover the data.
  start = Math.max(start, Math.floor(extent.start / step) * step - step);
  end = Math.min(end, Math.ceil(extent.end / step) * step + step);
  return end > start ? { start, end } : { start: extent.start, end: extent.end };
}

// ───────────────────────────────────────────────────────────── the window

export type SpanId = "day" | "week" | "month" | "quarter" | "year" | "all";

export const SPANS: { id: SpanId; label: string; seconds: number | null }[] = [
  { id: "day", label: "Day", seconds: 86400 },
  { id: "week", label: "Week", seconds: 7 * 86400 },
  { id: "month", label: "Month", seconds: 30 * 86400 },
  { id: "quarter", label: "3 months", seconds: 91 * 86400 },
  { id: "year", label: "Year", seconds: 365 * 86400 },
  { id: "all", label: "All", seconds: null },
];

/**
 * A window of a preset length that keeps `anchor` (the needle, or the middle of the current
 * window) at the same place on screen, pulled inside the data. "All" is the whole data.
 */
export function spanRange(id: SpanId, range: TimeRange, extent: TimeRange, anchor?: number): TimeRange {
  const preset = SPANS.find((s) => s.id === id);
  const full = extent.end - extent.start;
  if (!preset || preset.seconds === null || preset.seconds >= full) return { ...extent };
  const cur = range.end - range.start;
  const at = anchor ?? (range.start + range.end) / 2;
  const f = cur > 0 ? Math.min(1, Math.max(0, (at - range.start) / cur)) : 0.5;
  const start = Math.min(Math.max(at - f * preset.seconds, extent.start), extent.end - preset.seconds);
  return { start, end: start + preset.seconds };
}

/** The preset the window is showing, within 2%, or null between presets. */
export function activeSpan(range: TimeRange, extent: TimeRange): SpanId | null {
  const span = range.end - range.start;
  const full = extent.end - extent.start;
  if (full > 0 && Math.abs(span - full) / full < 0.02) return "all";
  for (const s of SPANS) if (s.seconds !== null && Math.abs(span - s.seconds) / s.seconds < 0.02) return s.id;
  return null;
}

/**
 * The window the Timeline opens on: `weeks` weeks ending with the week on screen, so the week
 * is seen with what led up to it. Pulled inside the data.
 */
export function openingRange(week: TimeRange, extent: TimeRange, weeks = 6): TimeRange {
  const span = Math.min(weeks * 7 * 86400, extent.end - extent.start);
  const end = Math.min(Math.max(week.end, extent.start + span), extent.end);
  return { start: end - span, end };
}

/** A selected range with a little room on each side, for "all lanes zoom to the range". */
export function aroundRange(range: TimeRange, extent: TimeRange, margin = 0.15): TimeRange {
  const span = range.end - range.start;
  const pad = span * margin;
  const start = Math.max(extent.start, range.start - pad);
  const end = Math.min(extent.end, range.end + pad);
  return end > start ? { start, end } : { ...extent };
}

/** True when `inner` lies wholly inside `outer`. */
export function contains(outer: TimeRange, inner: TimeRange): boolean {
  return inner.start >= outer.start && inner.end <= outer.end;
}

/** "38 days", "6 hours", "2 years": the length of the window in the largest unit that reads well. */
export function spanWords(seconds: number): string {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (seconds >= 2 * 365 * 86400) return plural(Math.round((seconds / (365 * 86400)) * 10) / 10, "year");
  if (seconds >= 2 * 86400) return plural(Math.round(seconds / 86400), "day");
  if (seconds >= 2 * 3600) return plural(Math.round(seconds / 3600), "hour");
  return plural(Math.max(1, Math.round(seconds / 60)), "minute");
}

/** The widest window in which sleep stages are drawn night by night. */
export const STAGES_MAX_SPAN = 120 * 86400;
