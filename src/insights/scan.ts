/**
 * What the insight lifecycle measures on one snapshot (NOTES I2, I3): a reader over the snapshot's
 * days with the evidence system's rules for which days count, the two estimates (a weekly change
 * against the usual weeks before it, and an outcome on days after an exposure against other days),
 * and the scan that finds new candidates.
 *
 * Which days count is the weekly facts' rule (src/evidence/facts.ts): a night recorded for less
 * than 60% of the time in bed is left out of night measures, and a day the watch was worn for less
 * than half of is left out of the measures that need it. Exposures use the engine's timing rule
 * (src/engine/methods/exposure.ts): a night measure is paired with the exposure on the day before,
 * a daytime measure with the same day.
 */
import type { CanonicalUnit, InsightEstimate, IsoDate } from "../contracts";
import { CHANGE_FLOORS, EngineData, isNightly, SHORT_NIGHT_MIN, WELL_RECORDED } from "../engine/data";
import { addLogColumns, type DayFrame, type FrameLog } from "../engine/frame";
import { exposureFor, type Exposure } from "../engine/methods/exposure";
import { HEADLINE_COLUMNS } from "../evidence/defs";
import { coverageColumnFor } from "../evidence/facts";
import { MAD_TO_SD, mad, mean, median } from "../util/num";
import { isoDate, isoWeekOf, weekStartOf } from "../util/tz";
import { compareWeeks, welch, type Difference } from "./stats";

/** Days an association is read over, ending on the snapshot's last complete day: the briefing's "last four months". */
export const WINDOW_DAYS = 120;
/** Days that decide whether a replicated insight still holds. */
export const RECENT_DAYS = 28;
/** At least this many days on each side, and exposed days in this many weeks, for an association to be tested. */
export const MIN_DAYS = 5;
export const MIN_WEEKS = 3;
/** A week counts when it has at least this many usable days. */
export const MIN_WEEK_DAYS = 3;
/** At least this many usual weeks before a change. */
export const MIN_USUAL_WEEKS = 3;
/** The measures watched for weekly changes: the briefing's headline measures, less the weekly workout total. */
export const CHANGE_COLUMNS = HEADLINE_COLUMNS.filter((c) => c !== "workout.count");
/** Outcomes an exposure is tested against, besides every rating in your log. */
export const ASSOC_OUTCOMES = ["sleep.asleep", "sleep.onset", "hrv.night", "hr.resting", "steps", "resp.night"];
/** The default threshold for a rating with no floor of its own, in points out of ten. */
export const RATING_FLOOR = 1.5;

/** A snapshot's days as the lifecycle reads them. Day numbers are local days in the display zone. */
export interface Reader {
  /** The last complete day: the day before the export. */
  through: number;
  first: number;
  has(column: string): boolean;
  /** The value when the day counts for this column (night and wear rules), else NaN. */
  value(column: string, day: number): number;
  label(column: string): string;
  unit(column: string): CanonicalUnit;
  columns(): string[];
  /** An exposure's timing rule against an outcome; null when the exposure cannot be read. */
  exposure(name: string, outcome: string): Exposure | null;
}

export function readerFromFrame(frame: DayFrame, through: number, logs: FrameLog[] = [], zone = "UTC"): Reader {
  const f = logs.length ? addLogColumns(frame, logs, zone) : frame;
  const first = f.firstDay;
  const n = f.dates.length;
  const data = n ? new EngineData(f, { lastDay: isoDate(Math.min(through, first + n - 1)) }) : null;
  const raw = (c: string, day: number) => {
    const col = f.columns[c];
    const r = day - first;
    return col && r >= 0 && r < n && day <= through ? col[r]! : NaN;
  };
  const cache = new Map<string, Exposure | null>();
  return {
    through,
    first,
    has: (c) => c in f.columns,
    value: (c, day) => {
      const v = raw(c, day);
      if (!Number.isFinite(v)) return NaN;
      const nightly = isNightly(c);
      if (nightly) return raw("cov.sleep", day) >= WELL_RECORDED ? v : NaN;
      const cov = coverageColumnFor(c, false);
      if (cov && cov in f.columns && !(raw(cov, day) >= 0.5)) return NaN;
      return v;
    },
    label: (c) => (c === "short_sleep" ? "A night under six hours asleep" : (f.info[c]?.label ?? c)),
    unit: (c) => f.info[c]?.unit ?? "none",
    columns: () => Object.keys(f.columns),
    exposure: (name, outcome) => {
      const k = `${name}|${outcome}`;
      if (!cache.has(k)) {
        let e: Exposure | null = null;
        try {
          if (data) e = exposureFor(data, name, outcome, [first, through], { shortMin: SHORT_NIGHT_MIN });
        } catch {
          e = null;
        }
        // a value after the last complete day is not part of this snapshot
        cache.set(k, e && { ...e, at: (day: number) => (e!.exposureDay(day) > through ? null : e!.at(day)) });
      }
      return cache.get(k)!;
    },
  };
}

/** The default threshold for a column: its meaningful-change floor, or 1.5 points for a rating. Null when it has none. */
export function defaultThreshold(column: string, unit: CanonicalUnit): number | null {
  const f = CHANGE_FLOORS[column];
  if (f !== undefined) return f;
  return unit === "score" ? RATING_FLOOR : null;
}

/** Complete calendar weeks (Monday to Sunday) inside [from, to]. */
export function completeWeeks(from: number, to: number): number {
  const first = weekStartOf(from) + (weekStartOf(from) < from ? 7 : 0);
  return first + 6 > to ? 0 : Math.floor((to - first + 1) / 7);
}

const toEstimate = (d: Difference, n: { a: number; b: number }, means: { a: number; b: number }, weeksSeen: number, days: number, from: number, to: number): InsightEstimate => ({
  estimate: d.estimate,
  low: d.low,
  high: d.high,
  p: d.p,
  pSameWay: d.pSameWay,
  n,
  means,
  weeksSeen,
  days,
  weeks: completeWeeks(from, to),
  from: isoDate(from),
  to: isoDate(to),
});

// ───────────────────────────────────────────────────────────── associations

/**
 * The outcome on days after the exposure minus other days, over [from, to] (days with an outcome
 * and a known exposure only). Null when either side has fewer than `MIN_DAYS` days.
 */
export function associationEstimate(r: Reader, exposure: string, outcome: string, from: number, to: number, dir: 1 | -1): InsightEstimate | null {
  const e = r.exposure(exposure, outcome);
  if (!e || !r.has(outcome)) return null;
  const a: number[] = [];
  const b: number[] = [];
  const weeks = new Set<number>();
  for (let day = Math.max(from, r.first); day <= Math.min(to, r.through); day++) {
    const y = r.value(outcome, day);
    if (!Number.isFinite(y)) continue;
    const x = e.at(day);
    if (x === null) continue;
    if (x) {
      a.push(y);
      weeks.add(weekStartOf(day));
    } else b.push(y);
  }
  if (a.length < MIN_DAYS || b.length < MIN_DAYS) return null;
  const d = welch(a, b, dir);
  return d && toEstimate(d, { a: a.length, b: b.length }, { a: mean(a), b: mean(b) }, weeks.size, a.length + b.length, Math.max(from, r.first), Math.min(to, r.through));
}

/** Exposures to scan: every tag you logged on at least `MIN_DAYS` days in the window, and short nights. */
export function exposuresOf(r: Reader, from: number): string[] {
  const out: string[] = [];
  for (const c of r.columns()) {
    if (!c.startsWith("log.") || r.unit(c) !== "count") continue;
    let n = 0;
    for (let d = from; d <= r.through; d++) if (r.value(c, d) > 0) n++;
    if (n >= MIN_DAYS) out.push(c);
  }
  out.sort();
  if (r.has("sleep.asleep")) out.push("short_sleep");
  return out;
}

/** Outcomes to test an exposure against: the usual measures and every rating in your log. */
export function outcomesFor(r: Reader, exposure: string): string[] {
  const ratings = r.columns().filter((c) => c.startsWith("log.") && r.unit(c) === "score").sort();
  return [...ASSOC_OUTCOMES, ...ratings].filter((o) => r.has(o) && o !== exposure && !(exposure === "short_sleep" && o.startsWith("sleep.")));
}

// ───────────────────────────────────────────────────────────── weekly changes

/** The usable days of a column in the week starting `monday`; empty unless the week is complete. */
function weekDays(r: Reader, column: string, monday: number): number[] {
  if (monday + 6 > r.through) return [];
  const v: number[] = [];
  for (let d = monday; d < monday + 7; d++) {
    const x = r.value(column, d);
    if (Number.isFinite(x)) v.push(x);
  }
  return v;
}

/** The mean of a column's usable days in the week starting `monday`; NaN unless the week is complete and has enough days. */
export function weekMean(r: Reader, column: string, monday: number): number {
  const v = weekDays(r, column, monday);
  return v.length >= MIN_WEEK_DAYS ? mean(v) : NaN;
}

/** The usual weeks before a change found in the week starting `found`: the weekly means of the `k` weeks before it, and the usual day-to-day spread. */
export function usualWeeks(r: Reader, column: string, found: number, k: number): { means: number[]; spread: number } {
  const means: number[] = [];
  const days: number[] = [];
  for (let i = k; i >= 1; i--) {
    const m = weekMean(r, column, found - 7 * i);
    if (Number.isFinite(m)) means.push(m);
    for (let d = found - 7 * i; d < found - 7 * i + 7; d++) {
      const x = r.value(column, d);
      if (Number.isFinite(x)) days.push(x);
    }
  }
  const spread = days.length >= 3 ? mad(days, median(days)) * MAD_TO_SD : NaN;
  return { means, spread };
}

/** The threshold of a weekly change: yours, else the larger of half the usual spread and the column's floor (the weekly facts' rule). */
export function changeThreshold(column: string, unit: CanonicalUnit, spread: number, custom: number | undefined): number {
  if (custom !== undefined) return custom;
  const floor = defaultThreshold(column, unit) ?? 0;
  return Math.max(Number.isFinite(spread) ? 0.5 * spread : 0, floor);
}

/**
 * The weeks from `from` to `to` (Mondays, inclusive) against the usual weeks before `found`. Null
 * without enough usual weeks or without a complete week in the range.
 */
export function changeEstimate(r: Reader, column: string, found: number, k: number, from: number, to: number, dir: 1 | -1, threshold: number): InsightEstimate | null {
  const usual = usualWeeks(r, column, found, k);
  if (usual.means.length < MIN_USUAL_WEEKS) return null;
  const base = mean(usual.means);
  const since: number[] = [];
  let seen = 0;
  let days = 0;
  for (let m = from; m <= to; m += 7) {
    const v = weekDays(r, column, m);
    if (v.length < MIN_WEEK_DAYS) continue;
    const w = mean(v);
    since.push(w);
    days += v.length;
    if (dir * (w - base) >= threshold) seen++;
  }
  if (!since.length) return null;
  const d = compareWeeks(since, usual.means, dir);
  return d && toEstimate(d, { a: since.length, b: usual.means.length }, { a: mean(since), b: base }, seen, days, from, to + 6);
}

/** The Monday of the newest complete week. */
export function newestMonday(r: Reader): number {
  const m = weekStartOf(r.through);
  return m + 6 <= r.through ? m : m - 7;
}

export function isoWeek(monday: number): string {
  const w = isoWeekOf(monday);
  return `${w.isoYear}-W${String(w.week).padStart(2, "0")}`;
}

export function dayOf(date: IsoDate): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}
