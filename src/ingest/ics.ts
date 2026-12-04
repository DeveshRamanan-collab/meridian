/**
 * Calendar files (RFC 5545, the `.ics` a calendar app exports) for What if?'s calendar input
 * (PLAN.md 21.7, X3; NOTES L11). Only what a week's plan needs is read: each event's title,
 * location, start and end (with its time zone, or all day), and the repeats classes and shifts
 * use (daily and weekly, with interval, weekdays, count, until, excluded dates and moved
 * occurrences). Everything in the file is untrusted text: titles and locations are kept as plain
 * strings, capped and stripped of control characters, and never interpreted. Plain TypeScript,
 * no DOM.
 */
import { civilFromDays, daysFromCivil, isValidZone, localToUtc, offsetAt, weekdayOf } from "../util/tz";

/** Larger files are refused: a year of a busy calendar is well under 1 MB. */
export const ICS_MAX_CHARS = 10_000_000;
export const ICS_MAX_EVENTS = 50_000;
const TEXT_MAX = 200;
/** A repeat is expanded at most this many times. */
const MAX_OCCURRENCES = 5_000;

/** A repeat Meridian expands. Weekdays are 0 = Monday to 6 = Sunday. */
export interface RepeatRule {
  freq: "DAILY" | "WEEKLY";
  interval: number;
  byDay: number[] | null;
  count: number | null;
  /** The last instant an occurrence may start (UTC seconds), inclusive. */
  until: number | null;
}

/**
 * One event or repeating series. Times are wall clock in `zone` (a day number and seconds into
 * it), so a weekly class keeps its time across a daylight-saving change; `zone` null means
 * "floating": read in the plan's zone.
 */
export interface CalendarSeries {
  uid: string | null;
  title: string;
  location: string;
  calendar: string;
  allDay: boolean;
  startDay: number;
  startSec: number;
  zone: string | null;
  /** Real seconds from start to end (whole days for an all-day event). */
  durationSec: number;
  repeat: RepeatRule | null;
  /** Occurrences left out, by their start (UTC seconds; for all-day events the day number). */
  excluded: number[];
}

export interface ParsedCalendar {
  /** The calendar's own name (X-WR-CALNAME), or "". */
  name: string;
  series: CalendarSeries[];
  /** What was left out or read approximately, by reason. */
  skipped: { reason: string; count: number }[];
}

// ───────────────────────────────────────────────────────────── text

/** Plain text from the file: control characters dropped, whitespace collapsed, capped. */
export function cleanText(s: unknown): string {
  if (typeof s !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]+/g, " ").replace(/\s+/g, " ").trim().slice(0, TEXT_MAX);
}

function unescapeText(v: string): string {
  return v.replace(/\\([\\;,nN])/g, (_, c: string) => (c === "n" || c === "N" ? " " : c));
}

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

/** Splits a content line into name, parameters and value, honouring quoted parameter values. */
function parseLine(line: string): Prop | null {
  let i = 0;
  const n = line.length;
  while (i < n && line[i] !== ";" && line[i] !== ":") i++;
  const name = line.slice(0, i).toUpperCase();
  if (!name) return null;
  const params: Record<string, string> = {};
  while (i < n && line[i] === ";") {
    i++;
    const eq = line.indexOf("=", i);
    if (eq < 0) return null;
    const key = line.slice(i, eq).toUpperCase();
    i = eq + 1;
    let val = "";
    if (line[i] === '"') {
      const close = line.indexOf('"', i + 1);
      if (close < 0) return null;
      val = line.slice(i + 1, close);
      i = close + 1;
      while (i < n && line[i] !== ";" && line[i] !== ":") i++;
    } else {
      const start = i;
      while (i < n && line[i] !== ";" && line[i] !== ":") i++;
      val = line.slice(start, i);
    }
    params[key] = val;
  }
  if (line[i] !== ":") return null;
  return { name, params, value: line.slice(i + 1) };
}

/** Unfolds continuation lines (a line starting with a space or tab continues the one before). */
function unfold(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/\r\n|\n|\r/)) {
    if ((raw.startsWith(" ") || raw.startsWith("\t")) && out.length) out[out.length - 1] += raw.slice(1);
    else if (raw.length) out.push(raw);
  }
  return out;
}

// ───────────────────────────────────────────────────────────── time zones and times

/** Windows zone names some calendars write, for the zones most people are in. */
const WINDOWS_ZONES: Record<string, string> = {
  "AUS Eastern Standard Time": "Australia/Sydney",
  "E. Australia Standard Time": "Australia/Brisbane",
  "Cen. Australia Standard Time": "Australia/Adelaide",
  "AUS Central Standard Time": "Australia/Darwin",
  "W. Australia Standard Time": "Australia/Perth",
  "Tasmania Standard Time": "Australia/Hobart",
  "New Zealand Standard Time": "Pacific/Auckland",
  "GMT Standard Time": "Europe/London",
  "W. Europe Standard Time": "Europe/Berlin",
  "Romance Standard Time": "Europe/Paris",
  "Eastern Standard Time": "America/New_York",
  "Central Standard Time": "America/Chicago",
  "Mountain Standard Time": "America/Denver",
  "Pacific Standard Time": "America/Los_Angeles",
  "India Standard Time": "Asia/Kolkata",
  "Singapore Standard Time": "Asia/Singapore",
  "China Standard Time": "Asia/Shanghai",
  "Tokyo Standard Time": "Asia/Tokyo",
  UTC: "UTC",
};

/** An IANA zone for a TZID, or null when it cannot be read. */
export function zoneOf(tzid: string): string | null {
  const t = tzid.trim();
  if (WINDOWS_ZONES[t]) return WINDOWS_ZONES[t]!;
  if (isValidZone(t)) return t;
  // "/mozilla.org/20050126_1/Europe/London" and similar prefixes
  const parts = t.split("/").filter(Boolean);
  for (let k = 1; k < parts.length; k++) {
    const z = parts.slice(k).join("/");
    if (isValidZone(z)) return z;
  }
  return null;
}

interface WallTime {
  day: number;
  sec: number;
  /** "UTC" for a time ending in Z. */
  utc: boolean;
  dateOnly: boolean;
}

function parseDateTime(v: string): WallTime | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(v.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const day = daysFromCivil(y, mo, d);
  if (m[4] === undefined) return { day, sec: 0, utc: false, dateOnly: true };
  const [h, mi, s] = [Number(m[4]), Number(m[5]), Number(m[6])];
  if (h > 23 || mi > 59 || s > 60) return null;
  return { day, sec: h * 3600 + mi * 60 + Math.min(s, 59), utc: m[7] === "Z", dateOnly: false };
}

/** The instant of wall clock `day` + `sec` in `zone` (UTC when null is not wanted: pass "UTC"). */
export function wallToUtc(zone: string, day: number, sec: number): number {
  const c = civilFromDays(day);
  return localToUtc(zone, c.year, c.month, c.day, Math.floor(sec / 3600), Math.floor((sec % 3600) / 60), sec % 60);
}

/** Wall clock of an instant in `zone`. */
export function utcToWall(zone: string, t: number): { day: number; sec: number } {
  const local = t + offsetAt(zone, t);
  const day = Math.floor(local / 86400);
  return { day, sec: local - day * 86400 };
}

/** ISO 8601 durations as RFC 5545 writes them ("PT1H30M", "P1D", "P2W"); null when unreadable or negative. */
export function parseDuration(v: string): number | null {
  const m = /^\+?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  if (!m || v.trim() === "P" || /T$/.test(v.trim())) return null;
  const [w, d, h, mi, s] = m.slice(1).map((x) => (x === undefined ? 0 : Number(x)));
  return (((w! * 7 + d!) * 24 + h!) * 60 + mi!) * 60 + s!;
}

const WEEKDAYS: Record<string, number> = { MO: 0, TU: 1, WE: 2, TH: 3, FR: 4, SA: 5, SU: 6 };

/**
 * An RRULE value Meridian expands, or a reason it does not ("monthly", "a weekday with a number").
 * `startZone` reads an UNTIL without Z.
 */
export function parseRepeat(v: string, startZone: string): RepeatRule | string {
  const parts: Record<string, string> = {};
  for (const p of v.split(";")) {
    const eq = p.indexOf("=");
    if (eq > 0) parts[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).toUpperCase();
  }
  const freq = parts.FREQ;
  if (freq !== "DAILY" && freq !== "WEEKLY") return `repeats ${freq ? freq.toLowerCase() : "in an unreadable way"}`;
  for (const k of Object.keys(parts)) if (!["FREQ", "INTERVAL", "BYDAY", "COUNT", "UNTIL", "WKST"].includes(k)) return `repeats with ${k}`;
  if (parts.WKST && parts.WKST !== "MO") return "repeats with a week that does not start on Monday";
  const interval = parts.INTERVAL === undefined ? 1 : Number(parts.INTERVAL);
  if (!Number.isInteger(interval) || interval < 1 || interval > 366) return "repeats with an unreadable interval";
  let byDay: number[] | null = null;
  if (parts.BYDAY !== undefined) {
    const days = parts.BYDAY.split(",").map((d) => WEEKDAYS[d.trim()]);
    if (days.some((d) => d === undefined)) return "repeats on numbered weekdays";
    byDay = [...new Set(days as number[])].sort((a, b) => a - b);
  }
  const count = parts.COUNT === undefined ? null : Number(parts.COUNT);
  if (count !== null && (!Number.isInteger(count) || count < 1)) return "repeats with an unreadable count";
  let until: number | null = null;
  if (parts.UNTIL !== undefined) {
    const u = parseDateTime(parts.UNTIL);
    if (!u) return "repeats with an unreadable end";
    until = u.dateOnly ? wallToUtc(startZone, u.day, 86399) : u.utc ? u.day * 86400 + u.sec : wallToUtc(startZone, u.day, u.sec);
  }
  return { freq, interval, byDay, count, until };
}

// ───────────────────────────────────────────────────────────── the file

interface RawEvent {
  props: Prop[];
}

function first(e: RawEvent, name: string): Prop | undefined {
  return e.props.find((p) => p.name === name);
}

/**
 * Reads a calendar file. Never throws on content: what cannot be read is counted in `skipped`.
 * Throws only when the input is not text or is larger than `ICS_MAX_CHARS`.
 */
export function parseIcs(text: string, o: { calendar?: string } = {}): ParsedCalendar {
  if (typeof text !== "string") throw new Error("A calendar file must be text.");
  if (text.length > ICS_MAX_CHARS) throw new Error(`A calendar file larger than ${ICS_MAX_CHARS / 1_000_000} million characters is not read.`);
  const skipped = new Map<string, number>();
  const skip = (reason: string) => skipped.set(reason, (skipped.get(reason) ?? 0) + 1);
  const lines = unfold(text);
  if (!lines.some((l) => /^BEGIN:VCALENDAR$/i.test(l.trim()))) throw new Error("This is not a calendar file: it has no BEGIN:VCALENDAR.");
  let name = "";
  const events: RawEvent[] = [];
  let depth = 0;
  let cur: RawEvent | null = null;
  for (const line of lines) {
    const p = parseLine(line);
    if (!p) continue;
    if (p.name === "BEGIN") {
      if (p.value.toUpperCase() === "VEVENT" && !cur) cur = { props: [] };
      else if (cur) depth++; // VALARM inside an event
      continue;
    }
    if (p.name === "END") {
      if (cur && depth > 0) depth--;
      else if (cur && p.value.toUpperCase() === "VEVENT") {
        if (events.length >= ICS_MAX_EVENTS) skip(`more than ${ICS_MAX_EVENTS.toLocaleString("en")} events`);
        else events.push(cur);
        cur = null;
      }
      continue;
    }
    if (cur && depth === 0) cur.props.push(p);
    else if (!cur && p.name === "X-WR-CALNAME") name = cleanText(unescapeText(p.value));
  }
  const calendar = cleanText(o.calendar ?? name);
  const series: CalendarSeries[] = [];
  const moved: { uid: string; at: number }[] = [];
  for (const e of events) {
    const status = first(e, "STATUS")?.value.toUpperCase();
    if (status === "CANCELLED") {
      // a cancelled occurrence of a repeat still removes that occurrence
      const rid = first(e, "RECURRENCE-ID");
      const uid = first(e, "UID")?.value;
      if (rid && uid) {
        const at = instantOf(rid);
        if (at !== null) moved.push({ uid, at });
      }
      skip("cancelled");
      continue;
    }
    if (first(e, "TRANSP")?.value.toUpperCase() === "TRANSPARENT") {
      skip("marked free in the calendar");
      continue;
    }
    const ds = first(e, "DTSTART");
    const start = ds ? parseDateTime(ds.value) : null;
    if (!ds || !start) {
      skip("no readable start");
      continue;
    }
    let zone: string | null = null;
    if (start.utc) zone = "UTC";
    else if (ds.params.TZID !== undefined) {
      zone = zoneOf(ds.params.TZID);
      if (zone === null) skip("a time zone Meridian does not know, read in the plan's zone");
    }
    const allDay = start.dateOnly || ds.params.VALUE?.toUpperCase() === "DATE";
    // the end: DTEND, DURATION, or the defaults (one day for all-day, an instant otherwise)
    let durationSec: number | null = null;
    const de = first(e, "DTEND");
    const du = first(e, "DURATION");
    if (de) {
      const end = parseDateTime(de.value);
      if (end) {
        if (allDay) durationSec = (end.day - start.day) * 86400;
        else {
          const endZone = end.utc ? "UTC" : de.params.TZID !== undefined ? zoneOf(de.params.TZID) : zone;
          const z = zone ?? "UTC";
          const s = wallToUtc(z, start.day, start.sec);
          const t = wallToUtc(endZone ?? z, end.day, end.sec);
          durationSec = t - s;
        }
      }
    } else if (du) durationSec = parseDuration(du.value);
    else durationSec = allDay ? 86400 : 0;
    if (durationSec === null || durationSec < 0) {
      skip("an unreadable end");
      continue;
    }
    const uid = first(e, "UID")?.value ?? null;
    const rid = first(e, "RECURRENCE-ID");
    if (rid && uid) {
      const at = instantOf(rid);
      if (at !== null) moved.push({ uid, at });
    }
    let repeat: RepeatRule | null = null;
    const rr = first(e, "RRULE");
    if (rr && !rid) {
      const r = parseRepeat(rr.value, zone ?? "UTC");
      if (typeof r === "string") skip(`${r}: only its first time is used`);
      else repeat = r;
    }
    const excluded: number[] = [];
    for (const x of e.props.filter((p) => p.name === "EXDATE")) {
      for (const v of x.value.split(",")) {
        const at = instantOf({ ...x, value: v }, zone);
        if (at !== null) excluded.push(allDay ? Math.floor(at / 86400) : at);
      }
    }
    series.push({
      uid,
      title: cleanText(unescapeText(first(e, "SUMMARY")?.value ?? "")),
      location: cleanText(unescapeText(first(e, "LOCATION")?.value ?? "")),
      calendar,
      allDay,
      startDay: start.day,
      startSec: allDay ? 0 : start.sec,
      zone: allDay ? null : zone,
      durationSec,
      repeat,
      excluded,
    });
  }
  // a moved or cancelled occurrence replaces that occurrence of its series
  for (const m of moved) {
    for (const s of series) if (s.uid === m.uid && s.repeat) s.excluded.push(s.allDay ? Math.floor(m.at / 86400) : m.at);
  }
  return { name, series, skipped: [...skipped].map(([reason, count]) => ({ reason, count })) };
}

/** A RECURRENCE-ID or EXDATE value as an instant; floating and dated values read in `zone` (UTC when unknown). */
function instantOf(p: Prop, zone: string | null = null): number | null {
  const t = parseDateTime(p.value);
  if (!t) return null;
  if (t.dateOnly) return t.day * 86400;
  if (t.utc) return t.day * 86400 + t.sec;
  const z = p.params.TZID !== undefined ? (zoneOf(p.params.TZID) ?? zone) : zone;
  return wallToUtc(z ?? "UTC", t.day, t.sec);
}

// ───────────────────────────────────────────────────────────── occurrences

export interface Occurrence {
  start: number;
  end: number;
  /** The local day it starts on, in the zone it was expanded in (all-day events: their date). */
  day: number;
}

/**
 * The occurrences of a series that overlap [from, to) (UTC seconds). `planZone` reads floating
 * times and all-day dates. Repeats are expanded on the wall clock of their own zone.
 */
export function occurrences(s: CalendarSeries, from: number, to: number, planZone: string): Occurrence[] {
  const zone = s.zone ?? planZone;
  const at = (day: number): Occurrence => {
    const start = s.allDay ? wallToUtc(planZone, day, 0) : wallToUtc(zone, day, s.startSec);
    const end = s.allDay ? wallToUtc(planZone, day + Math.max(1, Math.round(s.durationSec / 86400)), 0) : start + s.durationSec;
    return { start, end, day };
  };
  const excluded = new Set(s.excluded);
  const isExcluded = (o: Occurrence) => excluded.has(s.allDay ? o.day : o.start);
  const out: Occurrence[] = [];
  const keep = (o: Occurrence) => {
    if (!isExcluded(o) && o.end > from && o.start < to && (o.end > o.start || (o.start >= from && o.start < to))) out.push(o);
  };
  if (!s.repeat) {
    keep(at(s.startDay));
    return out;
  }
  const r = s.repeat;
  const days = r.freq === "WEEKLY" ? (r.byDay ?? [weekdayOf(s.startDay)]) : null;
  const firstMonday = s.startDay - weekdayOf(s.startDay);
  let n = 0;
  for (let k = 0; n < MAX_OCCURRENCES; k++) {
    const cands = r.freq === "DAILY" ? [s.startDay + k * r.interval] : days!.map((w) => firstMonday + k * 7 * r.interval + w).filter((d) => d >= s.startDay);
    let stop = false;
    for (const d of cands) {
      const o = at(d);
      if (r.until !== null && o.start > r.until) {
        stop = true;
        break;
      }
      n++;
      if (r.count !== null && n > r.count) {
        stop = true;
        break;
      }
      if (o.start >= to) {
        stop = true;
        break;
      }
      keep(o);
    }
    if (stop) break;
  }
  return out;
}
