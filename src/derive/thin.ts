/**
 * Days with thin coverage, for the import receipt (PLAN.md 16.6, NOTES D15): days the watch
 * recorded heart rate in at least four fewer hours than it usually does. That catches a watch
 * left off during the day and a night it was charging, without flagging every day of a person
 * who wears no watch, or wears it only by day.
 *
 * "Usually" is the median of the day table's heart-rate coverage over the 28 days before with any
 * heart rate; a day needs 7 such days before it, and a usual of at least 16 hours (a watch worn
 * day and night most days), to be judged.
 * The export's own day is still in progress, so the last day judged is the one before it.
 */
import type { DayTable, IsoDate } from "../contracts/types";
import { isoDate, parseIsoDate } from "../util/tz";

/** Hours fewer than usual that make a day thin. */
export const THIN_HOURS = 4;
/** A usual below this many hours a day is not judged (the watch is not worn most of the day). */
export const THIN_USUAL_MIN_HOURS = 16;
const LOOKBACK = 28;
const MIN_HISTORY = 7;

export interface ThinOptions {
  /** Days to judge, inclusive (the receipt's affected days). */
  from: IsoDate;
  to: IsoDate;
  /** The export's local day; it and later days are not judged. */
  exportDay: number;
  /** Only days this many days before the export day or later. Default 90. */
  window?: number;
}

export function thinCoverageDays(days: DayTable, o: ThinOptions): IsoDate[] {
  const col = days.columns["cov.heart"];
  if (!col || days.dates.length === 0) return [];
  const first = parseIsoDate(days.dates[0]!);
  const d0 = Math.max(parseIsoDate(o.from), o.exportDay - (o.window ?? 90), first);
  const d1 = Math.min(parseIsoDate(o.to), o.exportDay - 1, first + days.dates.length - 1);
  const out: IsoDate[] = [];
  for (let day = d0; day <= d1; day++) {
    const r = day - first;
    const prior: number[] = [];
    for (let k = Math.max(0, r - LOOKBACK); k < r; k++) if (col[k]! > 0) prior.push(col[k]!);
    if (prior.length < MIN_HISTORY) continue;
    const usual = median(prior) * 24;
    if (usual < THIN_USUAL_MIN_HOURS) continue;
    const have = (col[r]! === col[r]! ? col[r]! : 0) * 24;
    if (usual - have >= THIN_HOURS - 1e-9) out.push(isoDate(day));
  }
  return out;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
