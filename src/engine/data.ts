/**
 * What every engine method shares: errors shaped like `CoreError`, parameter readers that reject
 * bad input with a plain message, and `EngineData`, the frame plus the analysis conventions
 * (last complete day, windows, well-recorded nights, labels and units).
 */
import type { CoreError, CoreErrorCode, IsoDate, SleepSession, WorkoutSummary } from "../contracts/types";
import { isoDate, parseIsoDate, weekdayOf } from "../util/tz";
import type { DayFrame, FrameLog } from "./frame";

export function engineError(code: CoreErrorCode, message: string): CoreError {
  return { code, message };
}

export function isCoreError(e: unknown): e is CoreError {
  return !!e && typeof e === "object" && typeof (e as CoreError).code === "string" && typeof (e as CoreError).message === "string";
}

// ───────────────────────────────────────────────────────────── parameters

export type Params = Record<string, unknown>;

/** Checks params is a plain object with only the accepted keys. */
export function checkParams(method: string, p: unknown, accepted: string[]): Params {
  if (p === undefined || p === null) return {};
  if (typeof p !== "object" || Array.isArray(p)) throw engineError("invalid_query", `Parameters for ${method} must be an object.`);
  const q = p as Params;
  for (const k of Object.keys(q)) {
    if (q[k] === undefined) continue;
    if (!accepted.includes(k)) throw engineError("invalid_query", `Unknown parameter ${k} for ${method}; it accepts ${accepted.join(", ")}.`);
  }
  return q;
}

export function str(p: Params, key: string, dflt: string): string {
  const v = p[key];
  if (v === undefined) return dflt;
  if (typeof v !== "string" || !v) throw engineError("invalid_query", `Parameter ${key} must be a non-empty string.`);
  return v;
}

export function oneOf<T extends string>(p: Params, key: string, options: readonly T[], dflt: T): T {
  const v = str(p, key, dflt);
  if (!(options as readonly string[]).includes(v)) throw engineError("invalid_query", `Parameter ${key} must be one of ${options.join(", ")}.`);
  return v as T;
}

export function int(p: Params, key: string, dflt: number, lo: number, hi: number): number {
  const v = p[key];
  if (v === undefined) return dflt;
  if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) throw engineError("invalid_query", `Parameter ${key} must be a whole number from ${lo} to ${hi}.`);
  return v;
}

export function strList(p: Params, key: string, dflt: string[]): string[] {
  const v = p[key];
  if (v === undefined) return dflt;
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || !x)) throw engineError("invalid_query", `Parameter ${key} must be a list of names.`);
  return [...new Set(v as string[])];
}

/** A YYYY-MM-DD date that exists in the calendar, as a day number. */
export function dayOf(v: unknown, key: string): number {
  if (typeof v !== "string") throw engineError("invalid_query", `Parameter ${key} must be a date written YYYY-MM-DD.`);
  const d = parseIsoDate(v);
  if (!Number.isFinite(d) || isoDate(d) !== v) throw engineError("invalid_query", `Parameter ${key} is not a valid date: ${v}.`);
  return d;
}

export function optDay(p: Params, key: string): number | undefined {
  return p[key] === undefined ? undefined : dayOf(p[key], key);
}

/** A { from, to } object of two dates, as day numbers, from ≤ to. */
export function range(v: unknown, key: string): [number, number] {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw engineError("invalid_query", `Parameter ${key} must be an object with from and to dates.`);
  const o = v as { from?: unknown; to?: unknown };
  const a = dayOf(o.from, `${key}.from`);
  const b = dayOf(o.to, `${key}.to`);
  if (a > b) throw engineError("invalid_query", `In ${key}, from (${o.from as string}) is after to (${o.to as string}).`);
  return [a, b];
}

// ───────────────────────────────────────────────────────────── conventions

/** Night columns: they describe the night ending on the row's date (NOTES.md D7). */
export function isNightly(col: string): boolean {
  if (col === "sleep.naps" || col === "sleep.nap_min") return false;
  return col.startsWith("sleep.") || col === "hrv.night" || col === "hrv.night_count" || col === "resp.night" || col === "spo2.night" || col === "hr.sleep";
}

/** A night counts when at least this share of it was recorded (cov.sleep). */
export const WELL_RECORDED = 0.6;

/** Short night for the claims and the short_sleep exposure: under 6 hours asleep. */
export const SHORT_NIGHT_MIN = 360;

/**
 * Personal meaningful-change floors in each metric's unit (PLAN.md 19.1): the threshold is the
 * larger of half a baseline spread and this floor. The same values as the mock's weekly facts.
 */
export const CHANGE_FLOORS: Record<string, number> = {
  "sleep.asleep": 30,
  "sleep.onset": 25,
  "sleep.wake": 25,
  "sleep.midpoint": 25,
  "sleep.efficiency": 0.03,
  "sleep.deep": 10,
  "sleep.rem": 10,
  "hrv.night": 8,
  "resp.night": 0.6,
  "temp.wrist": 0.3,
  "hr.resting": 2,
  "hr.walking": 4,
  steps: 2500,
  distance: 2000,
  "exercise.min": 15,
  "energy.active": 180,
  "daylight.min": 30,
  "log.fog": 1.5,
  "log.energy": 1.5,
  "log.mood": 1.5,
  weight: 0.8,
  bodyfat: 1,
  vo2max: 2,
};

// ───────────────────────────────────────────────────────────── the frame with conventions

export interface EngineContext {
  /** The last complete day; default: the frame's last row. */
  lastDay?: IsoDate;
  /** Default baseline length (Settings.baselineDays); default 60. */
  baselineDays?: 28 | 60 | 90;
  /** Workouts in the snapshot, for look-alike workouts. */
  workouts?: WorkoutSummary[];
  /** Display zone (IANA) that dates workouts; default "UTC". */
  zone?: string;
  /**
   * The snapshot's sleep sessions (main, split and naps, as `query.sleepSessions` gives them, with
   * their recorded intervals), for the sleep methods that need more than the day table: the
   * regularity index (A12) and sleep-opportunity accounting (A13). A function, so the list is
   * built only when a method asks for it.
   */
  sleepSessions?: () => SleepSession[];
  /** Your log entries with their times, for methods that need the time of day (A14). */
  logs?: FrameLog[];
  /** Called with each step's plain description as the method runs. */
  onProgress?: (step: string) => void;
}

export class EngineData {
  readonly frame: DayFrame;
  readonly firstDay: number;
  /** Day number of the last complete day (clamped to the frame). */
  readonly lastDay: number;
  readonly baselineDays: 28 | 60 | 90;
  readonly workouts: WorkoutSummary[] | undefined;
  readonly zone: string;
  /** Log entries with their times; null when the engine was not given them. */
  readonly logs: FrameLog[] | null;
  private readonly sessionSource: (() => SleepSession[]) | undefined;
  private sessionList: SleepSession[] | null | undefined;
  private readonly cleanCache = new Map<string, Float64Array>();

  constructor(frame: DayFrame, ctx: EngineContext = {}) {
    if (!frame.dates.length) throw engineError("no_snapshot", "The day table is empty: there is no data to analyse yet.");
    this.frame = frame;
    this.firstDay = frame.firstDay;
    const lastRowDay = frame.firstDay + frame.dates.length - 1;
    let last = lastRowDay;
    if (ctx.lastDay !== undefined) {
      const d = parseIsoDate(ctx.lastDay);
      if (Number.isFinite(d)) last = Math.max(frame.firstDay, Math.min(lastRowDay, d));
    }
    this.lastDay = last;
    this.baselineDays = ctx.baselineDays ?? 60;
    this.workouts = ctx.workouts;
    this.zone = ctx.zone ?? "UTC";
    this.logs = ctx.logs ?? null;
    this.sessionSource = ctx.sleepSessions;
  }

  /** The sleep sessions with their intervals, oldest first; null when the engine was not given them. */
  sessions(): SleepSession[] | null {
    if (this.sessionList === undefined) this.sessionList = this.sessionSource ? [...this.sessionSource()].sort((a, b) => a.start - b.start) : null;
    return this.sessionList;
  }

  has(col: string): boolean {
    return col in this.frame.columns;
  }

  /** Throws invalid_query for a column the frame does not have. */
  need(col: string, key = "column"): string {
    if (!this.has(col)) throw engineError("invalid_query", `Unknown day-table column ${col} (parameter ${key}).`);
    return col;
  }

  /**
   * A column by day number with the night rule applied: night columns are NaN on nights
   * recorded less than WELL_RECORDED. Out-of-frame days read NaN.
   */
  series(col: string): (day: number) => number {
    let c = this.cleanCache.get(col);
    if (!c) {
      const raw = this.frame.columns[col];
      if (!raw) throw engineError("invalid_query", `Unknown day-table column ${col}.`);
      c = raw;
      const cov = this.frame.columns["cov.sleep"];
      if (isNightly(col) && cov) {
        c = Float64Array.from(raw);
        for (let i = 0; i < c.length; i++) if (!(cov[i] >= WELL_RECORDED)) c[i] = NaN;
      }
      this.cleanCache.set(col, c);
    }
    const arr = c;
    const d0 = this.firstDay;
    const n = arr.length;
    return (day: number) => {
      const r = day - d0;
      return r >= 0 && r < n ? arr[r] : NaN;
    };
  }

  /** The raw column value (no night rule), NaN outside the frame. */
  raw(col: string, day: number): number {
    const c = this.frame.columns[col];
    const r = day - this.firstDay;
    return c && r >= 0 && r < c.length ? c[r] : NaN;
  }

  label(col: string): string {
    if (col === "weekday") return "Weekday or weekend";
    if (col === "date") return "Calendar date";
    return this.frame.info[col]?.label ?? col;
  }

  unit(col: string) {
    return this.frame.info[col]?.unit ?? "none";
  }

  /**
   * An analysis window [a, b] in day numbers: `to` defaults to the last complete day, `from` to
   * `defaultDays` before it; both are clamped to the data. Throws invalid_query when from is after
   * to and not_found when the window misses the data entirely.
   */
  window(p: Params, defaultDays = 180): [number, number] {
    const from = optDay(p, "from");
    const to = optDay(p, "to");
    if (from !== undefined && to !== undefined && from > to) throw engineError("invalid_query", `The window is empty: from ${isoDate(from)} is after to ${isoDate(to)}.`);
    const bRaw = to ?? this.lastDay;
    const aRaw = from ?? bRaw - defaultDays + 1;
    if (bRaw < this.firstDay || aRaw > this.lastDay) {
      throw engineError("not_found", `No data in the window ${isoDate(aRaw)} to ${isoDate(bRaw)}; the data run from ${isoDate(this.firstDay)} to ${isoDate(this.lastDay)}.`);
    }
    return [Math.max(this.firstDay, aRaw), Math.min(this.lastDay, bRaw)];
  }

  /** Days in [a, b] with a value of `col`, and those values. */
  values(col: string, a: number, b: number): { days: number[]; values: number[] } {
    const s = this.series(col);
    const days: number[] = [];
    const values: number[] = [];
    for (let d = a; d <= b; d++) {
      const v = s(d);
      if (Number.isFinite(v)) {
        days.push(d);
        values.push(v);
      }
    }
    return { days, values };
  }
}

export function isWeekend(day: number): boolean {
  return weekdayOf(day) >= 5;
}

/** Rounds for stable, compact JSON; non-finite values pass through. */
export function rd(x: number, digits = 3): number {
  if (!Number.isFinite(x)) return x;
  const f = 10 ** digits;
  const v = Math.round(x * f) / f;
  return Object.is(v, -0) ? 0 : v;
}

/** A finite number or null (for nullable result fields). */
export function orNull(x: number, digits = 3): number | null {
  return Number.isFinite(x) ? rd(x, digits) : null;
}

/** Order-independent JSON of params, for seeding and receipts. */
export function stableJson(x: unknown): string {
  return JSON.stringify(x, (_k, v: unknown) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      return Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));
    }
    return v;
  });
}
