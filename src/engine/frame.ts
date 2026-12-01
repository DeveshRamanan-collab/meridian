/**
 * The day frame: the one table the engine and the evidence system read. It is the derived day
 * table (one row per local day in the display zone, NaN for no data, D7 and D10) plus columns
 * built from your own log (ratings and tags), keyed `log.<key>`.
 *
 * Plain data, no DOM: it runs in the engine worker and under Node for tests.
 */
import type { CanonicalUnit, DayTable, IsoDate, Maturity } from "../contracts/types";
import { isoDate, localDayOf, parseIsoDate, weekdayOf } from "../util/tz";

export interface FrameColumnInfo {
  label: string;
  unit: CanonicalUnit;
  maturity: Maturity;
}

export interface DayFrame {
  /** Local day number (days since 1970-01-01 in the display zone) of row 0. */
  firstDay: number;
  dates: IsoDate[];
  columns: Record<string, Float64Array>;
  info: Record<string, FrameColumnInfo>;
}

/** A log entry as the frame needs it: the contract's `LogEntry` and the generator's both map onto this. */
export interface FrameLog {
  /** When the entry refers to (UTC seconds); its local day is the row it lands on. */
  at: number;
  kind: string; // "rating", "tag", "symptom", …
  key: string;
  value: number | null;
}

export function frameFromDayTable(t: DayTable): DayFrame {
  const info: Record<string, FrameColumnInfo> = {};
  for (const c of t.info) info[c.id] = { label: c.label, unit: c.unit, maturity: c.maturity };
  return {
    firstDay: t.dates.length ? parseIsoDate(t.dates[0]!) : 0,
    dates: [...t.dates],
    columns: { ...t.columns },
    info,
  };
}

/** Labels of the ratings the Log asks for; any other rating or symptom is "<Key> (0–10)" with hyphens as spaces. */
export const RATING_LABELS: Record<string, string> = {
  fog: "Afternoon fog (0–10)",
  energy: "Energy (0–10)",
  mood: "Mood (0–10)",
  focus: "Focus (0–10)",
  alertness: "Alertness (0–10)",
  soreness: "Soreness (0–10)",
  appetite: "Appetite (0–10)",
  effort: "Effort (0–10)",
  "sleep-quality": "Sleep quality (0–10)",
};

/** "sleep-quality" → "Sleep quality": a log key as words. */
export function logKeyWords(key: string): string {
  const words = key.replace(/-/g, " ");
  return words ? `${words[0]!.toUpperCase()}${words.slice(1)}` : words;
}

/**
 * Adds `log.<key>` columns. Ratings and symptoms are the mean of the day's entries; tags count
 * the day's entries (their value when it is a number, else 1). A tag column is 0 on any day you
 * logged something else, and NaN on days with no log at all, so "no tag" reads as zero only when
 * you were logging (the same idea as D10).
 */
export function addLogColumns(frame: DayFrame, logs: FrameLog[], zone: string): DayFrame {
  const n = frame.dates.length;
  const sums = new Map<string, { kind: string; s: Float64Array; c: Float64Array }>();
  const logged = new Uint8Array(n);
  for (const e of logs) {
    const r = localDayOf(zone, e.at) - frame.firstDay;
    if (r < 0 || r >= n) continue;
    logged[r] = 1;
    if (e.kind !== "rating" && e.kind !== "symptom" && e.kind !== "tag") continue;
    const id = `log.${e.key}`;
    let acc = sums.get(id);
    if (!acc) sums.set(id, (acc = { kind: e.kind, s: new Float64Array(n), c: new Float64Array(n) }));
    const v = e.kind === "tag" ? (typeof e.value === "number" && Number.isFinite(e.value) ? e.value : 1) : e.value;
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    acc.s[r] += v;
    acc.c[r] += 1;
  }
  const columns = { ...frame.columns };
  const info = { ...frame.info };
  for (const [id, acc] of sums) {
    const col = new Float64Array(n).fill(NaN);
    for (let r = 0; r < n; r++) {
      if (acc.c[r]! > 0) col[r] = acc.kind === "tag" ? acc.s[r]! : acc.s[r]! / acc.c[r]!;
      else if (acc.kind === "tag" && logged[r]) col[r] = 0;
    }
    columns[id] = col;
    const key = id.slice(4);
    info[id] = {
      label: acc.kind === "tag" ? `${logKeyWords(key)} (tag)` : (RATING_LABELS[key] ?? `${logKeyWords(key)} (0–10)`),
      unit: acc.kind === "tag" ? "count" : "score",
      maturity: "recorded_event",
    };
  }
  return { ...frame, columns, info };
}

export function rowOfDate(frame: DayFrame, date: IsoDate): number {
  return parseIsoDate(date) - frame.firstDay;
}

export function dateOfRow(frame: DayFrame, r: number): IsoDate {
  return isoDate(frame.firstDay + r);
}

/** Monday = 0 … Sunday = 6. */
export function weekdayOfRow(frame: DayFrame, r: number): number {
  return weekdayOf(frame.firstDay + r);
}

/** A column, or a column of NaN when the frame does not have it. */
export function column(frame: DayFrame, id: string): Float64Array {
  return frame.columns[id] ?? new Float64Array(frame.dates.length).fill(NaN);
}

/**
 * Rows [r0, r1] (inclusive) of a window. `to` defaults to the last row, `from` to `defaultDays`
 * before `to`; both are clamped to the frame.
 */
export function windowRows(frame: DayFrame, from?: IsoDate, to?: IsoDate, defaultDays = 180): [number, number] {
  const last = frame.dates.length - 1;
  const r1 = Math.min(last, to ? rowOfDate(frame, to) : last);
  const r0 = Math.max(0, from ? rowOfDate(frame, from) : r1 - defaultDays + 1);
  return [r0, r1];
}
