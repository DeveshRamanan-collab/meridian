/**
 * Time-axis ticks at local wall-clock steps, from one minute to 25 years.
 *
 * Ticks sit where a person expects them ("2 pm", "Mon 24", "Nov", "2026") in the display
 * zone, so on a daylight-saving day the 23 or 25 real hours are spaced as they happened and
 * no label is invented for a wall-clock time that never occurred. Pure: no DOM access.
 */
import type { TimeRange, UtcSeconds } from "@/contracts";
import { formatClock, formatDay } from "@/ui/format";
import { civilFromDays, dayStartUtc, daysFromCivil, isoDate, localDayOf, localToUtc, utcToLocal, weekdayOf } from "@/util/tz";

export type TickUnit = "minute" | "hour" | "day" | "week" | "month" | "year";

export interface TimeTick {
  t: UtcSeconds;
  label: string;
  /** A boundary one level up: midnight among hours, the first of a month among days, January among months. */
  major: boolean;
}

export interface TimeTicks {
  unit: TickUnit;
  every: number;
  ticks: TimeTick[];
}

interface Step {
  unit: TickUnit;
  every: number;
  seconds: number; // nominal length, used only to choose the step
}

const MIN = 60;
const HOUR = 3600;
const DAY = 86400;

const STEPS: Step[] = [
  { unit: "minute", every: 1, seconds: MIN },
  { unit: "minute", every: 5, seconds: 5 * MIN },
  { unit: "minute", every: 15, seconds: 15 * MIN },
  { unit: "minute", every: 30, seconds: 30 * MIN },
  { unit: "hour", every: 1, seconds: HOUR },
  { unit: "hour", every: 3, seconds: 3 * HOUR },
  { unit: "hour", every: 6, seconds: 6 * HOUR },
  { unit: "hour", every: 12, seconds: 12 * HOUR },
  { unit: "day", every: 1, seconds: DAY },
  { unit: "day", every: 2, seconds: 2 * DAY },
  { unit: "week", every: 1, seconds: 7 * DAY },
  { unit: "week", every: 2, seconds: 14 * DAY },
  { unit: "month", every: 1, seconds: 30.44 * DAY },
  { unit: "month", every: 3, seconds: 91.3 * DAY },
  { unit: "month", every: 6, seconds: 182.6 * DAY },
  { unit: "year", every: 1, seconds: 365.25 * DAY },
  { unit: "year", every: 2, seconds: 730.5 * DAY },
  { unit: "year", every: 5, seconds: 1826 * DAY },
  { unit: "year", every: 10, seconds: 3652 * DAY },
  { unit: "year", every: 25, seconds: 9131 * DAY },
];

/** The finest step whose ticks are at least `minSpacingPx` apart. */
export function chooseStep(range: TimeRange, widthPx: number, minSpacingPx = 68): { unit: TickUnit; every: number } {
  const span = Math.max(1, range.end - range.start);
  const pxPerSecond = Math.max(1e-12, widthPx) / span;
  for (const s of STEPS) {
    if (s.seconds * pxPerSecond >= minSpacingPx) return { unit: s.unit, every: s.every };
  }
  const last = STEPS[STEPS.length - 1]!;
  return { unit: last.unit, every: last.every };
}

/** "Mon 24": the weekday and the day of the month. */
function weekdayAndDay(dayNumber: number): string {
  return formatDay(isoDate(dayNumber)).split(" ").slice(0, 2).join(" ");
}

/** "24 Nov". */
function dayAndMonth(dayNumber: number): string {
  return formatDay(isoDate(dayNumber), { weekday: false });
}

/** "Nov". */
function monthName(dayNumber: number): string {
  return dayAndMonth(dayNumber).split(" ")[1] ?? "";
}

/**
 * Ticks for `range` drawn `widthPx` wide in `zone`. Ticks are strictly increasing and lie
 * inside the range (both ends included).
 */
export function timeTicks(range: TimeRange, widthPx: number, zone: string, minSpacingPx = 68): TimeTicks {
  const { unit, every } = chooseStep(range, widthPx, minSpacingPx);
  const ticks: TimeTick[] = [];
  if (!(range.end > range.start) || !(widthPx > 0)) return { unit, every, ticks };
  const firstDay = localDayOf(zone, range.start);
  const lastDay = localDayOf(zone, range.end);
  let last = -Infinity;
  const push = (t: number, label: string, major: boolean) => {
    if (t <= last || t < range.start || t > range.end) return;
    last = t;
    ticks.push({ t, label, major });
  };

  if (unit === "minute" || unit === "hour") {
    const stepSec = unit === "minute" ? every * MIN : every * HOUR;
    for (let d = firstDay; d <= lastDay; d++) {
      const c = civilFromDays(d);
      for (let s = 0; s < DAY; s += stepSec) {
        // The wall clock decides where a tick goes; the label is read back from the instant,
        // so a time skipped by the clocks going forward is never written.
        const t = localToUtc(zone, c.year, c.month, c.day, Math.floor(s / HOUR), Math.floor((s % HOUR) / MIN));
        if (t <= last) continue;
        const l = utcToLocal(zone, t);
        if (l.secondOfDay === 0) push(t, weekdayAndDay(l.dayNumber), true);
        else push(t, formatClock(l.hour * 60 + l.minute, { compact: true }), false);
      }
    }
  } else if (unit === "day") {
    for (let d = firstDay; d <= lastDay; d++) {
      if (every > 1 && ((d % every) + every) % every !== 0) continue;
      const first = civilFromDays(d).day === 1;
      push(dayStartUtc(zone, d), first ? dayAndMonth(d) : weekdayAndDay(d), first);
    }
  } else if (unit === "week") {
    for (let d = firstDay - weekdayOf(firstDay); d <= lastDay; d += 7) {
      if (every > 1 && Math.floor(d / 7) % every !== 0) continue;
      push(dayStartUtc(zone, d), dayAndMonth(d), false);
    }
  } else if (unit === "month") {
    const a = civilFromDays(firstDay);
    const b = civilFromDays(lastDay);
    for (let y = a.year, m = a.month; y < b.year || (y === b.year && m <= b.month); m === 12 ? (y++, (m = 1)) : m++) {
      if ((m - 1) % every !== 0) continue;
      const d = daysFromCivil(y, m, 1);
      push(dayStartUtc(zone, d), m === 1 ? String(y) : monthName(d), m === 1);
    }
  } else {
    const y0 = civilFromDays(firstDay).year;
    const y1 = civilFromDays(lastDay).year;
    for (let y = y0; y <= y1; y++) {
      if (y % every !== 0) continue;
      push(dayStartUtc(zone, daysFromCivil(y, 1, 1)), String(y), false);
    }
  }
  return { unit, every, ticks };
}
