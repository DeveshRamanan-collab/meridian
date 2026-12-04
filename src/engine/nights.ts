/**
 * What the sleep methods share (PLAN.md 19.13): exact interval arithmetic on a night's recorded
 * intervals, the planner's night convention turned into instants, and each night's value against
 * your own usual range from the nights before it (PLAN.md 19.1, 19.4). Plain data, no DOM.
 */
import type { IsoDate, SleepSession, SleepStage } from "../contracts/types";
import { robustSummary } from "./stats/robust";
import { civilFromDays, localToUtc, parseIsoDate } from "../util/tz";

/** Stages that count as asleep (the same set as derive's sessions, NOTES D3). */
export const ASLEEP_STAGES: ReadonlySet<SleepStage> = new Set(["asleep", "core", "deep", "rem"]);

/** Half-open intervals [start, end) in seconds. */
export type Span = [number, number];

/** Sorted, non-overlapping union of intervals; empty ones are dropped. */
export function unionSpans(list: Span[]): Span[] {
  const sorted = list.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out: Span[] = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** Total length of a union (seconds). */
export function spanSeconds(list: Span[]): number {
  let s = 0;
  for (const [a, b] of unionSpans(list)) s += b - a;
  return s;
}

/** `a` minus `b`, both unions; the result is a union. */
export function subtractSpans(a: Span[], b: Span[]): Span[] {
  const A = unionSpans(a);
  const B = unionSpans(b);
  const out: Span[] = [];
  let j = 0;
  for (const [s0, e0] of A) {
    let s = s0;
    while (j < B.length && B[j]![1] <= s) j++;
    let k = j;
    while (k < B.length && B[k]![0] < e0) {
      const [bs, be] = B[k]!;
      if (bs > s) out.push([s, Math.min(bs, e0)]);
      s = Math.max(s, be);
      if (s >= e0) break;
      k++;
    }
    if (s < e0) out.push([s, e0]);
  }
  return out;
}

/** `a` ∩ `b`, both unions. */
export function intersectSpans(a: Span[], b: Span[]): Span[] {
  const A = unionSpans(a);
  const B = unionSpans(b);
  const out: Span[] = [];
  let i = 0;
  let j = 0;
  while (i < A.length && j < B.length) {
    const s = Math.max(A[i]![0], B[j]![0]);
    const e = Math.min(A[i]![1], B[j]![1]);
    if (e > s) out.push([s, e]);
    if (A[i]![1] < B[j]![1]) i++;
    else j++;
  }
  return out;
}

/**
 * A night's recorded layers: asleep (every asleep stage), awake (recorded awake, minus any time
 * also recorded asleep), and the sessions' time in bed as derive measured it.
 */
export interface NightLayers {
  asleep: Span[];
  awake: Span[];
  inBedMin: number;
  /** The main session (or the longest split one when no main session ended that day). */
  main: SleepSession;
}

/** Main and split sessions by wake date (naps are separate episodes, A16). */
export function nightSessions(sessions: SleepSession[]): Map<IsoDate, SleepSession[]> {
  const out = new Map<IsoDate, SleepSession[]>();
  for (const s of sessions) {
    if (s.kind === "nap") continue;
    let list = out.get(s.date);
    if (!list) out.set(s.date, (list = []));
    list.push(s);
  }
  return out;
}

export function nightLayers(list: SleepSession[]): NightLayers {
  const asleep = unionSpans(list.flatMap((s) => s.intervals.filter((iv) => ASLEEP_STAGES.has(iv.stage)).map((iv): Span => [iv.start, iv.end])));
  const awakeRaw = list.flatMap((s) => s.intervals.filter((iv) => iv.stage === "awake").map((iv): Span => [iv.start, iv.end]));
  const awake = subtractSpans(awakeRaw, asleep);
  const inBedMin = list.reduce((t, s) => t + (s.inBedMin ?? 0), 0);
  const main = list.find((s) => s.kind === "main") ?? list.reduce((a, b) => ((b.asleepMin ?? 0) > (a.asleepMin ?? 0) ? b : a));
  return { asleep, awake, inBedMin, main };
}

/** The instant the display zone's wall clock reads `minute` minutes after the midnight that starts local day `day` (minute may exceed 1440). */
export function wallInstant(zone: string, day: number, minute: number): number {
  const extra = Math.floor(minute / 1440);
  const m = minute - extra * 1440;
  const c = civilFromDays(day + extra);
  return localToUtc(zone, c.year, c.month, c.day, Math.floor(m / 60), m % 60);
}

/** A planned night (planner convention: bedtime from the evening's midnight, wake from the wake day's) as instants. */
export function plannedSpan(zone: string, date: IsoDate, bedtime: number, wake: number): Span {
  const day = parseIsoDate(date);
  return [wallInstant(zone, day - 1, bedtime), wallInstant(zone, day, wake)];
}

// ───────────────────────────────────────────────────────────── your usual range, night by night

/** A night's value against the nights before it. */
export interface NightRange {
  value: number;
  /** Median and robust spread (1.4826 × MAD) of the window's nights with a value. */
  median: number;
  spread: number;
  /** (value − median) / spread. */
  z: number;
  /** Nights with a value in the window. */
  n: number;
}

/**
 * Each day's value against the `windowDays` days before it (the day itself is never in its own
 * window), like the baseline band (NOTES D13): the median and the robust spread of the window's
 * values. A day needs a value and at least `minNights` (default a third of the window, at least
 * 7) earlier values; otherwise null.
 */
export function rangeBefore(s: (day: number) => number, day: number, windowDays: number, minNights = Math.max(7, Math.round(windowDays / 3))): NightRange | null {
  const value = s(day);
  if (!Number.isFinite(value)) return null;
  const prior: number[] = [];
  for (let d = day - windowDays; d < day; d++) {
    const v = s(d);
    if (Number.isFinite(v)) prior.push(v);
  }
  if (prior.length < minNights) return null;
  const r = robustSummary(prior);
  if (!(r.spread > 0)) return null;
  return { value, median: r.median, spread: r.spread, z: (value - r.median) / r.spread, n: r.n };
}
