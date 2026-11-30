/**
 * Time zone arithmetic for Meridian.
 *
 * Apple Health exports write every date with the phone's offset at export time (NOTES.md E1),
 * so Meridian stores UTC seconds and rebuilds local time from the display zone's own rules.
 * This module is the only place that does that. It has no DOM or Node dependency: it asks
 * `Intl.DateTimeFormat` for a zone's offset, caches the zone's transitions, and answers every
 * later question with a binary search.
 *
 * Conventions: instants are UTC seconds (may be fractional); offsets are seconds east of UTC
 * (Sydney in summer is +39600); a "day number" is the count of days from 1970-01-01 to a civil
 * (calendar) date, independent of any zone; weekdays run Monday = 0 to Sunday = 6.
 */

const TABLE_FROM = Date.UTC(1990, 0, 1) / 1000;
const TABLE_TO = Date.UTC(2046, 0, 1) / 1000;

interface ZoneTable {
  /** UTC second at which offsets[i] starts to apply. starts[0] is -Infinity in effect. */
  starts: Float64Array;
  offsets: Int32Array;
  format: Intl.DateTimeFormat;
}

const tables = new Map<string, ZoneTable>();

function makeFormat(zone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  });
}

/** The zone's offset at an instant, computed directly (slow path). */
function rawOffset(format: Intl.DateTimeFormat, utcSec: number): number {
  const whole = Math.floor(utcSec);
  let y = 0;
  let mo = 0;
  let d = 0;
  let h = 0;
  let mi = 0;
  let s = 0;
  for (const part of format.formatToParts(whole * 1000)) {
    switch (part.type) {
      case "year":
        y = +part.value;
        break;
      case "month":
        mo = +part.value;
        break;
      case "day":
        d = +part.value;
        break;
      case "hour":
        h = +part.value % 24;
        break;
      case "minute":
        mi = +part.value;
        break;
      case "second":
        s = +part.value;
        break;
    }
  }
  return Date.UTC(y, mo - 1, d, h, mi, s) / 1000 - whole;
}

function buildTable(zone: string): ZoneTable {
  const format = makeFormat(zone); // throws RangeError for an unknown zone
  const starts: number[] = [TABLE_FROM];
  const offsets: number[] = [rawOffset(format, TABLE_FROM)];
  const STEP = 10 * 86400;
  let prevT = TABLE_FROM;
  let prevO = offsets[0]!;
  for (let t = TABLE_FROM + STEP; t <= TABLE_TO; t += STEP) {
    const o = rawOffset(format, t);
    if (o !== prevO) {
      // Find the first second with the new offset. (Two transitions inside ten days do not
      // occur in any current zone; if one ever did, the search still lands on a real one.)
      let lo = prevT;
      let hi = t;
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        if (rawOffset(format, mid) === prevO) lo = mid;
        else hi = mid;
      }
      starts.push(hi);
      offsets.push(rawOffset(format, hi));
      prevO = offsets[offsets.length - 1]!;
    }
    prevT = t;
  }
  return { starts: Float64Array.from(starts), offsets: Int32Array.from(offsets), format };
}

function table(zone: string): ZoneTable {
  let t = tables.get(zone);
  if (!t) {
    t = buildTable(zone);
    tables.set(zone, t);
  }
  return t;
}

/** True when `zone` is an IANA zone name this runtime knows. */
export function isValidZone(zone: string): boolean {
  try {
    table(zone);
    return true;
  } catch {
    return false;
  }
}

/** Seconds east of UTC that `zone` observes at the instant `utcSec`. */
export function offsetAt(zone: string, utcSec: number): number {
  const t = table(zone);
  if (utcSec < TABLE_FROM || utcSec >= TABLE_TO) return rawOffset(t.format, utcSec);
  const starts = t.starts;
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= utcSec) lo = mid;
    else hi = mid - 1;
  }
  return t.offsets[lo]!;
}

/**
 * Offsets for a run of instants that mostly move forward (sorted samples): remembers the
 * interval the last answer came from, so each later call inside it costs two comparisons.
 */
export class ZoneCursor {
  private from = Infinity;
  private to = -Infinity;
  private off = 0;
  private readonly t: ZoneTable;

  constructor(readonly zone: string) {
    this.t = table(zone);
  }

  /** Seconds east of UTC in force at `utcSec`. */
  offset(utcSec: number): number {
    if (utcSec >= this.from && utcSec < this.to) return this.off;
    const { starts, offsets } = this.t;
    if (utcSec < TABLE_FROM || utcSec >= TABLE_TO) {
      this.from = Infinity;
      this.to = -Infinity;
      return rawOffset(this.t.format, utcSec);
    }
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= utcSec) lo = mid;
      else hi = mid - 1;
    }
    this.from = starts[lo]!;
    this.to = lo + 1 < starts.length ? starts[lo + 1]! : TABLE_TO;
    this.off = offsets[lo]!;
    return this.off;
  }

  /** The local day number containing `utcSec`. */
  day(utcSec: number): number {
    return Math.floor((utcSec + this.offset(utcSec)) / 86400);
  }

  /** Wall-clock seconds since local midnight at `utcSec`. */
  secondOfDay(utcSec: number): number {
    const local = utcSec + this.offset(utcSec);
    return local - Math.floor(local / 86400) * 86400;
  }
}

/** The instants at which `zone` changes offset inside [fromUtc, toUtc), oldest first. */
export function transitionsBetween(
  zone: string,
  fromUtc: number,
  toUtc: number,
): { at: number; before: number; after: number }[] {
  const t = table(zone);
  const out: { at: number; before: number; after: number }[] = [];
  for (let i = 1; i < t.starts.length; i++) {
    const at = t.starts[i]!;
    if (at >= fromUtc && at < toUtc) out.push({ at, before: t.offsets[i - 1]!, after: t.offsets[i]! });
  }
  return out;
}

/** Days from 1970-01-01 to the civil date y-m-d (month 1 to 12). Proleptic Gregorian. */
export function daysFromCivil(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

export interface CivilDate {
  year: number;
  month: number;
  day: number;
}

/** The civil date that is `n` days after 1970-01-01. */
export function civilFromDays(n: number): CivilDate {
  const z = n + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  return { year: yoe + era * 400 + (month <= 2 ? 1 : 0), month, day };
}

/** Monday = 0 … Sunday = 6 for a day number. */
export function weekdayOf(dayNumber: number): number {
  return (((dayNumber + 3) % 7) + 7) % 7; // 1970-01-01 was a Thursday
}

/** ISO 8601 week-numbering year and week (weeks start on Monday). */
export function isoWeekOf(dayNumber: number): { isoYear: number; week: number } {
  const thursday = dayNumber - weekdayOf(dayNumber) + 3;
  const isoYear = civilFromDays(thursday).year;
  const jan4 = daysFromCivil(isoYear, 1, 4);
  const week1Monday = jan4 - weekdayOf(jan4);
  return { isoYear, week: Math.floor((thursday - week1Monday) / 7) + 1 };
}

/** The day number of the Monday that starts the week containing `dayNumber`. */
export function weekStartOf(dayNumber: number, firstWeekday = 0): number {
  return dayNumber - ((weekdayOf(dayNumber) - firstWeekday + 7) % 7);
}

/** "2026-11-29" for a day number. */
export function isoDate(dayNumber: number): string {
  const c = civilFromDays(dayNumber);
  return `${String(c.year).padStart(4, "0")}-${pad2(c.month)}-${pad2(c.day)}`;
}

/** The day number for "YYYY-MM-DD"; NaN if the text is not a date. */
export function parseIsoDate(text: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return NaN;
  return daysFromCivil(+m[1]!, +m[2]!, +m[3]!);
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * The instant at which the wall clock in `zone` reads the given local date and time.
 * A local time that occurs twice (clocks going back) resolves to the first occurrence;
 * one that never occurs (clocks going forward) resolves to the same distance past the gap.
 */
export function localToUtc(zone: string, y: number, mo: number, d: number, h = 0, mi = 0, s = 0): number {
  const wall = daysFromCivil(y, mo, d) * 86400 + h * 3600 + mi * 60 + s;
  const before = offsetAt(zone, wall - 86400 - 50400);
  const after = offsetAt(zone, wall + 86400 + 50400);
  const a = wall - before;
  if (before === after) return a;
  const b = wall - after;
  const aValid = offsetAt(zone, a) === before;
  const bValid = offsetAt(zone, b) === after;
  if (aValid && bValid) return Math.min(a, b);
  if (aValid) return a;
  if (bValid) return b;
  return a; // inside a gap: keep the offset from before the change
}

/** The local calendar day (as a day number) that contains `utcSec` in `zone`. */
export function localDayOf(zone: string, utcSec: number): number {
  return Math.floor((utcSec + offsetAt(zone, utcSec)) / 86400);
}

/** The first instant of local day `dayNumber` in `zone`. */
export function dayStartUtc(zone: string, dayNumber: number): number {
  const c = civilFromDays(dayNumber);
  return localToUtc(zone, c.year, c.month, c.day);
}

/** Length of local day `dayNumber` in seconds: 82800, 86400 or 90000 around daylight saving. */
export function dayLengthSeconds(zone: string, dayNumber: number): number {
  return dayStartUtc(zone, dayNumber + 1) - dayStartUtc(zone, dayNumber);
}

export interface LocalTime extends CivilDate {
  hour: number;
  minute: number;
  second: number;
  /** Monday = 0 … Sunday = 6. */
  weekday: number;
  dayNumber: number;
  /** Seconds since local midnight on the wall clock (not elapsed seconds). */
  secondOfDay: number;
  /** Seconds east of UTC in force at this instant. */
  offset: number;
}

/** Wall-clock fields for an instant in `zone`. */
export function utcToLocal(zone: string, utcSec: number): LocalTime {
  const offset = offsetAt(zone, utcSec);
  const local = Math.floor(utcSec) + offset;
  const dayNumber = Math.floor(local / 86400);
  const secondOfDay = local - dayNumber * 86400;
  const c = civilFromDays(dayNumber);
  return {
    year: c.year,
    month: c.month,
    day: c.day,
    hour: Math.floor(secondOfDay / 3600),
    minute: Math.floor((secondOfDay % 3600) / 60),
    second: secondOfDay % 60,
    weekday: weekdayOf(dayNumber),
    dayNumber,
    secondOfDay,
    offset,
  };
}

/** "+1100" for 39600. */
export function formatOffset(offsetSec: number): string {
  const sign = offsetSec < 0 ? "-" : "+";
  const abs = Math.abs(offsetSec);
  return `${sign}${pad2(Math.floor(abs / 3600))}${pad2(Math.floor((abs % 3600) / 60))}`;
}

/** Apple's export date format, "2026-11-29 07:14:23 +1100", for an instant shown at a fixed offset. */
export function formatAppleDate(utcSec: number, offsetSec: number): string {
  const local = Math.floor(utcSec) + offsetSec;
  const dayNumber = Math.floor(local / 86400);
  const sod = local - dayNumber * 86400;
  const c = civilFromDays(dayNumber);
  return `${String(c.year).padStart(4, "0")}-${pad2(c.month)}-${pad2(c.day)} ${pad2(Math.floor(sod / 3600))}:${pad2(
    Math.floor((sod % 3600) / 60),
  )}:${pad2(sod % 60)} ${formatOffset(offsetSec)}`;
}

/** Parses Apple's export date format to UTC seconds and the written offset; null if malformed. */
export function parseAppleDate(text: string): { utc: number; offset: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/.exec(text);
  if (!m) return null;
  const offset = (m[7] === "-" ? -1 : 1) * (+m[8]! * 3600 + +m[9]! * 60);
  const wall = daysFromCivil(+m[1]!, +m[2]!, +m[3]!) * 86400 + +m[4]! * 3600 + +m[5]! * 60 + +m[6]!;
  return { utc: wall - offset, offset };
}
