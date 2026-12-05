/**
 * Plan time (`PlanMinute`, contracts/planner.ts): wall-clock minutes from 00:00 on the plan
 * week's Monday in the plan's zone. Elapsed time between two plan minutes goes through the zone,
 * so a night across a daylight-saving change has its real length. Plain TypeScript, no DOM.
 */
import type { IsoWeek, PlanMinute, UtcSeconds } from "../contracts";
import { formatClock, parseIsoWeek } from "../util/format";
import { civilFromDays, daysFromCivil, isoDate, localToUtc, offsetAt, weekStartOf } from "../util/tz";

export const PLAN_MINUTE_MIN = -1440;
export const PLAN_MINUTE_MAX = 11520;
export const WEEK_MINUTES = 10080;

/** The day number of an ISO week's Monday, or null for a malformed week. */
export function mondayOf(week: IsoWeek): number | null {
  const w = parseIsoWeek(week);
  if (!w) return null;
  return weekStartOf(daysFromCivil(w.year, 1, 4)) + (w.week - 1) * 7;
}

/** The instant a plan minute names. */
export function planUtc(zone: string, monday: number, m: PlanMinute): UtcSeconds {
  const day = monday + Math.floor(m / 1440);
  const mod = ((m % 1440) + 1440) % 1440;
  const c = civilFromDays(day);
  return localToUtc(zone, c.year, c.month, c.day, Math.floor(mod / 60), mod % 60);
}

/** Real minutes from `a` to `b` (negative when `b` is earlier). */
export function elapsed(zone: string, monday: number, a: PlanMinute, b: PlanMinute): number {
  return Math.round((planUtc(zone, monday, b) - planUtc(zone, monday, a)) / 60);
}

/** The plan day (0 = Monday, may be −1 or 7) that contains minute `m`. */
export function dayIndex(m: PlanMinute): number {
  return Math.floor(m / 1440);
}

/** Wall-clock minutes since local midnight of an instant in `zone`. */
export function localMinuteOfDay(zone: string, t: UtcSeconds): number {
  const local = t + offsetAt(zone, t);
  return Math.floor((((local % 86400) + 86400) % 86400) / 60);
}

/** The ISO date of plan day `i`. */
export function planDate(monday: number, i: number): string {
  return isoDate(monday + i);
}

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** "Tue 12:15 am" for a plan minute (the day the wall clock is on), on the 12-hour clock as the screens write it (NOTES V15). */
export function planClock(m: PlanMinute): string {
  const i = dayIndex(m);
  const day = DAYS[((i % 7) + 7) % 7]!;
  return `${day} ${formatClock(m - i * 1440)}`;
}

/** "Thu 10:00 am–11:30 am" for two plan minutes; the end's day is said only when it is another day. */
export function planSpan(start: PlanMinute, end: PlanMinute): string {
  return dayIndex(start) === dayIndex(end) ? `${planClock(start)}–${formatClock(end - dayIndex(end) * 1440)}` : `${planClock(start)}–${planClock(end)}`;
}

/** "45 min", "3 h 00 min", "52 h 30 min": exact, with minutes always shown once there are hours. */
export function planDuration(min: number): string {
  const m = Math.round(Math.abs(min));
  const h = Math.floor(m / 60);
  const r = m % 60;
  return h === 0 ? `${r} min` : `${h} h ${String(r).padStart(2, "0")} min`;
}

/** "+3 h 00 min", "−45 min", "no change". */
export function planChange(min: number): string {
  if (Math.round(min) === 0) return "no change";
  return `${min > 0 ? "+" : "−"}${planDuration(min)}`;
}
