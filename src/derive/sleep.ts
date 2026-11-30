/**
 * Sleep sessions (PLAN.md 16.7, 18, 19.13; A11, A16; NOTES.md D3).
 *
 * 1. Intervals are split into the sleep layer (asleep, core, deep, REM, awake) and the bed
 *    layer (in bed). Each source's sleep-layer intervals join into sessions when the gap between
 *    them is under 60 minutes.
 * 2. Sessions from different sources that overlap in time form a cluster. Each cluster keeps the
 *    sessions of its highest-priority source only: one primary source per night, others only
 *    where the primary recorded nothing.
 * 3. A session shorter than 3 hours that starts between 9 am and 8 pm local time is a nap (all
 *    configurable). Naps belong to the date they start. Other sessions belong to the local date
 *    of waking (or of starting, under the start-date rule). On each date the non-nap session with
 *    the most sleep is the main one; any others are split sleep.
 * 4. Per session: time asleep (every asleep stage), stage minutes, time in bed, awakenings, wake
 *    after sleep onset, efficiency, onset, wake and midpoint clock times.
 *
 * Time in bed is the session's span (first to last recorded interval of any stage, since the
 * watch records time awake in bed) joined with any in-bed intervals that overlap it. A gap of a
 * minute or more between sleep intervals after sleep onset counts as an awakening, and its length
 * counts toward wake after sleep onset, the same as a recorded awake interval.
 */

import type { IsoDate, SleepStage } from "../contracts/types";
import { isoDate } from "../util/tz";
import { DayClock } from "./clock";
import type { Samples } from "./samples";

export interface SleepRules {
  zone: string;
  /** Local days; defaults to the home zone's calendar. */
  clock?: DayClock;
  dateRule: "wake_date" | "start_date";
  /** Naps start at or after this many minutes past local midnight… */
  napEarliestMin: number;
  /** …and before this many. */
  napLatestMin: number;
  napMaxHours: number;
  /** Intervals closer than this join one session. */
  joinGapMin: number;
}

export const DEFAULT_SLEEP_RULES: Omit<SleepRules, "zone"> = {
  dateRule: "wake_date",
  napEarliestMin: 9 * 60,
  napLatestMin: 20 * 60,
  napMaxHours: 3,
  joinGapMin: 60,
};

/** Apple's category values (and the numeric codes of older exports) → stages. */
export function stageOf(value: string): SleepStage | null {
  switch (value.replace(/^HKCategoryValueSleepAnalysis/, "")) {
    case "InBed":
    case "0":
      return "in_bed";
    case "Asleep":
    case "AsleepUnspecified":
    case "1":
      return "asleep";
    case "Awake":
    case "2":
      return "awake";
    case "AsleepCore":
    case "3":
      return "core";
    case "AsleepDeep":
    case "4":
      return "deep";
    case "AsleepREM":
    case "5":
      return "rem";
    default:
      return null;
  }
}

const ASLEEP: ReadonlySet<SleepStage> = new Set(["asleep", "core", "deep", "rem"]);

export interface Interval {
  start: number;
  end: number;
  stage: SleepStage;
  /** Source index. */
  src: number;
}

/** A built session, with source indices; `toContract` turns it into the contract shape. */
export interface Session {
  date: IsoDate;
  dayNumber: number;
  kind: "main" | "nap" | "split";
  start: number;
  end: number;
  onset: number;
  wake: number;
  inBedMin: number;
  asleepMin: number;
  stagesMin: Partial<Record<SleepStage, number>>;
  awakenings: number;
  wasoMin: number;
  efficiency: number;
  onsetClock: number;
  wakeClock: number;
  src: number;
  intervals: Interval[];
  /** Sources whose overlapping sessions this one replaced (the inspector shows them). */
  overridden: number[];
}

/** Length of the union of intervals, in seconds. */
function unionSeconds(list: { start: number; end: number }[]): number {
  if (list.length === 0) return 0;
  const sorted = [...list].sort((a, b) => a.start - b.start);
  let total = 0;
  let s = sorted[0]!.start;
  let e = sorted[0]!.end;
  for (let k = 1; k < sorted.length; k++) {
    const x = sorted[k]!;
    if (x.start > e) {
      total += e - s;
      s = x.start;
      e = x.end;
    } else if (x.end > e) e = x.end;
  }
  return total + (e - s);
}

/** Merges touching or overlapping intervals. */
function merged(list: { start: number; end: number }[]): { start: number; end: number }[] {
  const sorted = [...list].sort((a, b) => a.start - b.start);
  const out: { start: number; end: number }[] = [];
  for (const x of sorted) {
    const last = out[out.length - 1];
    if (last && x.start <= last.end) last.end = Math.max(last.end, x.end);
    else out.push({ start: x.start, end: x.end });
  }
  return out;
}

export function buildSleep(s: Samples, rank: ArrayLike<number>, rules: SleepRules): Session[] {
  const sleepLayer = new Map<number, Interval[]>();
  const bed: Interval[] = [];
  for (let i = 0; i < s.n; i++) {
    const stage = stageOf(s.values[s.cat[i]!]!);
    if (!stage || !(s.t1[i]! > s.t0[i]!)) continue;
    const iv: Interval = { start: s.t0[i]!, end: s.t1[i]!, stage, src: s.src[i]! };
    if (stage === "in_bed") bed.push(iv);
    else {
      let list = sleepLayer.get(iv.src);
      if (!list) sleepLayer.set(iv.src, (list = []));
      list.push(iv);
    }
  }

  // 1. Per-source sessions.
  const gap = rules.joinGapMin * 60;
  interface Raw {
    src: number;
    start: number;
    end: number;
    intervals: Interval[];
  }
  const raws: Raw[] = [];
  for (const [src, list] of sleepLayer) {
    list.sort((a, b) => a.start - b.start || a.end - b.end);
    let cur: Raw | null = null;
    for (const iv of list) {
      if (cur && iv.start - cur.end < gap) {
        cur.intervals.push(iv);
        if (iv.end > cur.end) cur.end = iv.end;
      } else {
        if (cur) raws.push(cur);
        cur = { src, start: iv.start, end: iv.end, intervals: [iv] };
      }
    }
    if (cur) raws.push(cur);
  }
  // A session with no asleep interval (awake only) is not sleep.
  const withSleep = raws.filter((r) => r.intervals.some((iv) => ASLEEP.has(iv.stage)));

  // 2. Clusters of overlapping sessions across sources; keep the best source in each.
  withSleep.sort((a, b) => a.start - b.start);
  const chosen: { raw: Raw; overridden: number[] }[] = [];
  for (let k = 0; k < withSleep.length; ) {
    let end = withSleep[k]!.end;
    let j = k + 1;
    while (j < withSleep.length && withSleep[j]!.start < end) {
      end = Math.max(end, withSleep[j]!.end);
      j++;
    }
    const cluster = withSleep.slice(k, j);
    const best = cluster.reduce((a, b) => (rank[b.src]! < rank[a.src]! ? b : a)).src;
    const others = [...new Set(cluster.filter((r) => r.src !== best).map((r) => r.src))];
    for (const r of cluster) if (r.src === best) chosen.push({ raw: r, overridden: others });
    k = j;
  }

  // 3 and 4. Classify, date and measure.
  const cursor = rules.clock ?? new DayClock(rules.zone);
  bed.sort((a, b) => a.start - b.start);
  const sessions: Session[] = [];
  for (const { raw, overridden } of chosen) {
    const sleeps = raw.intervals.filter((iv) => ASLEEP.has(iv.stage));
    const onset = Math.min(...sleeps.map((iv) => iv.start));
    const wake = Math.max(...sleeps.map((iv) => iv.end));
    const startSod = cursor.secondOfDay(raw.start) / 60;
    const spanH = (raw.end - raw.start) / 3600;
    const isNap = spanH < rules.napMaxHours && startSod >= rules.napEarliestMin && startSod < rules.napLatestMin;
    const dayNumber = isNap || rules.dateRule === "start_date" ? cursor.day(raw.start) : cursor.day(raw.end);

    const stagesMin: Partial<Record<SleepStage, number>> = {};
    for (const st of ["asleep", "core", "deep", "rem", "awake"] as const) {
      const sec = unionSeconds(raw.intervals.filter((iv) => iv.stage === st));
      if (sec > 0) stagesMin[st] = sec / 60;
    }
    const asleepMin = unionSeconds(sleeps) / 60;
    const bedHere = bed.filter((b) => b.end > raw.start - gap && b.start < raw.end + gap);
    if (bedHere.length > 0) stagesMin.in_bed = unionSeconds(bedHere) / 60;
    const inBedMin = unionSeconds([{ start: raw.start, end: raw.end }, ...bedHere]) / 60;

    // Awakenings and wake after sleep onset, inside [onset, wake].
    const sleepRuns = merged(sleeps);
    const awakeRuns = merged(raw.intervals.filter((iv) => iv.stage === "awake"))
      .map((r) => ({ start: Math.max(r.start, onset), end: Math.min(r.end, wake) }))
      .filter((r) => r.end > r.start);
    const gaps: { start: number; end: number }[] = [];
    for (let k = 1; k < sleepRuns.length; k++) gaps.push({ start: sleepRuns[k - 1]!.end, end: sleepRuns[k]!.start });
    // A gap covered by an awake interval is that awake bout, not a second one.
    const bouts = merged([...awakeRuns, ...gaps.filter((g) => g.end - g.start >= 60)]);
    const awakenings = bouts.length;
    const wasoMin = unionSeconds(bouts) / 60;

    // Clock times: wall-clock minutes from the midnight that starts the evening's day (the day
    // before the wake date for overnight sleep, the nap's own day for naps); may exceed 1440.
    const anchorDay = isNap ? cursor.day(raw.start) : cursor.day(raw.end) - 1;
    const clock = (t: number) => (cursor.day(t) - anchorDay) * 1440 + cursor.secondOfDay(t) / 60;

    sessions.push({
      date: isoDate(dayNumber),
      dayNumber,
      kind: isNap ? "nap" : "main",
      start: raw.start,
      end: raw.end,
      onset,
      wake,
      inBedMin,
      asleepMin,
      stagesMin,
      awakenings,
      wasoMin,
      efficiency: inBedMin > 0 ? asleepMin / inBedMin : NaN,
      onsetClock: clock(onset),
      wakeClock: clock(wake),
      src: raw.src,
      intervals: raw.intervals,
      overridden,
    });
  }

  // Main versus split: per date, the non-nap session with the most sleep is the main one.
  const byDate = new Map<number, Session[]>();
  for (const x of sessions) {
    if (x.kind === "nap") continue;
    let list = byDate.get(x.dayNumber);
    if (!list) byDate.set(x.dayNumber, (list = []));
    list.push(x);
  }
  for (const list of byDate.values()) {
    if (list.length < 2) continue;
    const main = list.reduce((a, b) => (b.asleepMin > a.asleepMin ? b : a));
    for (const x of list) if (x !== main) x.kind = "split";
  }
  sessions.sort((a, b) => a.start - b.start);
  return sessions;
}

/** Stable event ids: one main session per date, then numbered splits and naps. */
export function sessionIds(sessions: Session[]): string[] {
  const seen = new Map<string, number>();
  return sessions.map((x) => {
    const base = x.kind === "nap" ? `ev:nap:${x.date}` : x.kind === "split" ? `ev:sleep:${x.date}:split` : `ev:sleep:${x.date}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n === 0 ? base : `${base}:${n + 1}`;
  });
}
