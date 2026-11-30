/**
 * The comparison behind `vault.previewSettings` (PLAN.md 8 "Sleep date rule", A16): the same
 * days under today's settings and under the settings that would apply. Both cores supply the
 * two sides from their own derivation, so the preview and the applied result come from the
 * same code path and match exactly (F1 acceptance test 8).
 */
import type { IsoDate, SettingsPreview, SleepSession } from "../contracts/types";
import { isoDate, weekStartOf } from "../util/tz";
import { parseDateOrThrow } from "../util/format";

/** Columns compared when the caller names none: the sleep totals a date rule moves. */
export const PREVIEW_COLUMNS = ["sleep.asleep", "sleep.inbed", "sleep.naps", "sleep.nap_min"];

export interface PreviewSide {
  /** Every date from `from` to `to`, in order; both sides cover the same dates. */
  dates: IsoDate[];
  columns: Record<string, Float64Array>;
  /** Sleep sessions with naps. */
  sessions: SleepSession[];
  /** The local clock's offset from UTC at an instant, in minutes, as this side dates days. */
  offsetMinutes(t: number): number;
}

const same = (a: number, b: number) => (Number.isNaN(a) && Number.isNaN(b)) || a === b;

export function compareSides(
  before: PreviewSide,
  after: PreviewSide,
  o: { columns: string[]; firstWeekday: number },
): Pick<SettingsPreview, "sessions" | "days" | "weeks"> {
  const sessions: SettingsPreview["sessions"] = [];
  const key = (s: SleepSession) => `${s.start}|${s.end}`;
  const was = new Map(before.sessions.map((s) => [key(s), s]));
  const now = new Map(after.sessions.map((s) => [key(s), s]));
  for (const k of new Set([...was.keys(), ...now.keys()])) {
    const b = was.get(k);
    const a = now.get(k);
    if (b && a && b.date === a.date && b.kind === a.kind) continue;
    const s = (a ?? b)!;
    const side = a ? after : before;
    sessions.push({
      start: s.start,
      end: s.end,
      startOffsetMinutes: side.offsetMinutes(s.start),
      endOffsetMinutes: side.offsetMinutes(s.end),
      before: b ? { date: b.date, kind: b.kind } : null,
      after: a ? { date: a.date, kind: a.kind } : null,
    });
  }
  sessions.sort((x, y) => x.start - y.start || x.end - y.end);

  const days: SettingsPreview["days"] = [];
  const weekly = new Map<string, { before: number; after: number; anyB: boolean; anyA: boolean }>();
  for (let i = 0; i < after.dates.length; i++) {
    const date = after.dates[i]!;
    const week = isoDate(weekStartOf(parseDateOrThrow(date, "date"), o.firstWeekday));
    for (const c of o.columns) {
      const b = before.columns[c]?.[i] ?? NaN;
      const a = after.columns[c]?.[i] ?? NaN;
      if (!same(b, a)) days.push({ date, column: c, before: b, after: a });
      const wk = `${week}|${c}`;
      let w = weekly.get(wk);
      if (!w) weekly.set(wk, (w = { before: 0, after: 0, anyB: false, anyA: false }));
      if (Number.isFinite(b)) {
        w.before += b;
        w.anyB = true;
      }
      if (Number.isFinite(a)) {
        w.after += a;
        w.anyA = true;
      }
    }
  }
  const weeks: SettingsPreview["weeks"] = [];
  for (const [wk, w] of weekly) {
    const [weekStart, column] = [wk.slice(0, 10), wk.slice(11)];
    const b = w.anyB ? w.before : NaN;
    const a = w.anyA ? w.after : NaN;
    if (!same(b, a) && !(Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 1e-9)) weeks.push({ weekStart, column, before: b, after: a });
  }
  weeks.sort((x, y) => (x.weekStart < y.weekStart ? -1 : x.weekStart > y.weekStart ? 1 : o.columns.indexOf(x.column) - o.columns.indexOf(y.column)));
  return { sessions, days, weeks };
}
