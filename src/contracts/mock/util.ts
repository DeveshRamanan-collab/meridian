/**
 * Small helpers shared by the mock core: errors, latency, handles, display rounding.
 * Nothing here touches the DOM, Node or the wall clock except `delay` (setTimeout), which
 * only paces delivery and never feeds data.
 */
import type { CoreError, CoreErrorCode, IsoDate } from "../types";
import type { Handle, Unsubscribe } from "../clients";
import { isoDate, parseIsoDate } from "../../util/tz";

export function coreError(code: CoreErrorCode, message: string, detail?: unknown): CoreError {
  return detail === undefined ? { code, message } : { code, message, detail };
}

export function isCoreError(e: unknown): e is CoreError {
  return typeof e === "object" && e !== null && typeof (e as CoreError).code === "string" && typeof (e as CoreError).message === "string";
}

/** Converts anything thrown inside the mock to a CoreError. */
export function toCoreError(e: unknown): CoreError {
  if (isCoreError(e)) return e;
  return coreError("internal", e instanceof Error ? e.message : String(e));
}

export function delay(ms: number): Promise<void> {
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Runs `fn` after the configured latency and rejects with a CoreError on any failure. */
export async function respond<T>(latencyMs: number, fn: () => T | Promise<T>): Promise<T> {
  await delay(latencyMs);
  try {
    return await fn();
  } catch (e) {
    throw toCoreError(e);
  }
}

/** A cancellable long operation with progress. `run` receives an emitter and a cancel probe. */
export function createHandle<T, P>(
  id: string,
  run: (ctx: { emit: (p: P) => void; cancelled: () => boolean; signalCancelled: () => CoreError }) => Promise<T>,
  opts: { replayLast?: boolean } = {},
): Handle<T, P> {
  const subs = new Set<(p: P) => void>();
  let last: P | undefined;
  let isCancelled = false;
  const emit = (p: P) => {
    last = p;
    for (const cb of [...subs]) {
      try {
        cb(p);
      } catch {
        // a subscriber's error never breaks the operation
      }
    }
  };
  const done = (async () => {
    await Promise.resolve();
    try {
      return await run({
        emit,
        cancelled: () => isCancelled,
        signalCancelled: () => coreError("cancelled", "The operation was cancelled."),
      });
    } catch (e) {
      throw toCoreError(e);
    }
  })();
  // Avoid unhandled-rejection noise when nobody awaits a cancelled handle.
  done.catch(() => undefined);
  return {
    id,
    done,
    onProgress(cb: (p: P) => void): Unsubscribe {
      subs.add(cb);
      if (opts.replayLast !== false && last !== undefined) {
        try {
          cb(last);
        } catch {
          // ignore
        }
      }
      return () => {
        subs.delete(cb);
      };
    },
    cancel() {
      isCancelled = true;
    },
  };
}

// ───────────────────────────────────────────────────────────── dates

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

/** "00:52" for a clock value (minutes since a local midnight, may exceed 1440). */
export function formatClock(minutes: number): string {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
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

// ───────────────────────────────────────────────────────────── misc

/** 8 hex characters from a 32-bit value. */
export function hex8(n: number): string {
  return (n >>> 0).toString(16).padStart(8, "0");
}

/** Lower bound: first index i with arr[i] >= x. */
export function lowerBound(arr: ArrayLike<number>, x: number, lo = 0, hi = arr.length): number {
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Total length of overlap between [a, b) and a flat list of sorted disjoint intervals [s0, e0, s1, e1, …]. */
export function overlapWith(flat: ArrayLike<number>, a: number, b: number): number {
  let total = 0;
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const s = flat[i]!;
    const e = flat[i + 1]!;
    if (e <= a) continue;
    if (s >= b) break;
    total += Math.min(b, e) - Math.max(a, s);
  }
  return total;
}

export function clone<T>(x: T): T {
  return structuredClone(x);
}
