/**
 * Display rounding and date labels shared by the core (evidence, briefing) and the mock. Every
 * number shown to you is formatted here, so the validator compares against the same strings.
 * No DOM, no locale: the same output in a worker, under Node and in every browser.
 */
import type { IsoDate } from "../contracts/types";
import { isoDate, parseIsoDate } from "./tz";
import { coreError } from "./errors";

export function parseDateOrThrow(text: unknown, field: string): number {
  if (typeof text !== "string") throw coreError("invalid_query", `${field} must be a YYYY-MM-DD date.`);
  const d = parseIsoDate(text);
  if (!Number.isFinite(d) || isoDate(d) !== text) throw coreError("invalid_query", `${field} is not a valid date: ${text}`);
  return d;
}

export function parseIsoWeek(text: unknown): { year: number; week: number } | null {
  if (typeof text !== "string") return null;
  const m = /^(\d{4})-W(\d{2})$/.exec(text);
  if (!m) return null;
  const week = +m[2]!;
  if (week < 1 || week > 53) return null;
  return { year: +m[1]!, week };
}

export function isoWeekLabel(isoYear: number, week: number): string {
  return `${isoYear}-W${week < 10 ? "0" : ""}${week}`;
}

/** "2026-11-30T01:50:00Z" for UTC seconds. */
export function isoInstant(utcSec: number): string {
  const day = Math.floor(utcSec / 86400);
  const sod = Math.floor(utcSec - day * 86400);
  const hh = Math.floor(sod / 3600);
  const mm = Math.floor((sod % 3600) / 60);
  const ss = sod % 60;
  return `${isoDate(day)}T${pad2(hh)}:${pad2(mm)}:${pad2(ss)}Z`;
}

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function weekdayName(weekday: number): string {
  return WEEKDAYS[((weekday % 7) + 7) % 7]!;
}

export function monthName(month: number): string {
  return MONTHS[month - 1]!;
}

/** "12 Nov" for a day number. */
export function shortDate(day: number): string {
  const [y, m, d] = isoDate(day).split("-").map(Number) as [number, number, number];
  void y;
  return `${d} ${monthName(m)}`;
}

/** "2 Aug 2026" for a day number. */
export function dayMonthYear(day: number): string {
  const [y, m, d] = isoDate(day).split("-").map(Number) as [number, number, number];
  return `${d} ${monthName(m)} ${y}`;
}

export function dateOf(day: number): IsoDate {
  return isoDate(day);
}

// ───────────────────────────────────────────────────────────── display rounding

/** "8,412" with a thousands separator and no locale dependence. */
export function groupThousands(n: number): string {
  const neg = n < 0;
  const s = String(Math.abs(Math.round(n)));
  let out = "";
  for (let i = 0; i < s.length; i++) {
    if (i > 0 && (s.length - i) % 3 === 0) out += ",";
    out += s[i];
  }
  return (neg ? "−" : "") + out;
}

export function fixed(n: number, digits: number): string {
  const s = Math.abs(n).toFixed(digits);
  return (n < 0 && Number(s) !== 0 ? "−" : "") + s;
}

/**
 * "12:52 am", "11:00 pm" for a clock value (minutes since a local midnight, may exceed 1440), as
 * the interface writes times, with a thin space before am or pm (NOTES V15).
 */
export function formatClock(minutes: number): string {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  return `${h % 12 === 0 ? 12 : h % 12}:${pad2(m % 60)}\u2009${h < 12 ? "am" : "pm"}`;
}

/** "7 h 12 min", "48 min" for whole minutes. */
export function formatDuration(minutes: number): string {
  const m = Math.round(Math.abs(minutes));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return `${r} min`;
  if (r === 0) return `${h} h`;
  return `${h} h ${r} min`;
}

export function signed(text: string, value: number): string {
  if (value > 0) return `+${text}`;
  if (value < 0) return `−${text.replace(/^−/, "")}`;
  return text;
}

/** Small counts as words, for headlines that carry no numbers. */
export function countWord(n: number): string {
  const words = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
  return n >= 0 && n < words.length ? words[n]! : String(n);
}

/**
 * A label as it reads mid-sentence: "Resting heart rate" becomes "resting heart rate", while a
 * word with a second capital (HRV, VO2, REM, SDNN, iPhone) is a name and keeps its case, so
 * "Overnight HRV" becomes "overnight HRV" (NOTES V16).
 */
export function lowerLabel(label: string): string {
  return label.replace(/\S+/g, (w) => (/^[^A-Za-z]*[A-Z][^A-Z]*$/.test(w) ? w.toLowerCase() : w));
}
