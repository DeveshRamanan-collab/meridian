/**
 * How Meridian writes numbers, durations, clock times and dates on screen.
 *
 * Display only: nothing here computes a statistic. Values arrive in the contract's canonical
 * units (`CanonicalUnit`) and leave as short strings. Instants are UTC seconds and are shown
 * in the display zone (Australia/Sydney unless Settings says otherwise) using `@/util/tz`,
 * so daylight-saving days are right.
 *
 * Conventions (NOTES.md U7): a 12-hour clock written "1:05 am"; durations "7 h 12 min";
 * thousands separators in counts; a real minus sign and an explicit plus on differences.
 */
import type { CanonicalUnit, IsoDate, IsoWeek, MetricFamily, TimeRange, UtcSeconds } from "@/contracts";
import { civilFromDays, daysFromCivil, parseIsoDate, utcToLocal, weekdayOf } from "@/util/tz";

export const DEFAULT_ZONE = "Australia/Sydney";

const MINUS = "−";
const NBSP = " ";
const THIN = " ";
const NDASH = "–";

const intFmt = new Intl.NumberFormat("en-AU", { maximumFractionDigits: 0 });
const fmtCache = new Map<number, Intl.NumberFormat>();

function fixed(digits: number): Intl.NumberFormat {
  let f = fmtCache.get(digits);
  if (!f) {
    f = new Intl.NumberFormat("en-AU", { minimumFractionDigits: digits, maximumFractionDigits: digits });
    fmtCache.set(digits, f);
  }
  return f;
}

/** "1,146,952". Not-a-number becomes an em dash, which always means "no value". */
export function formatInt(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return intFmt.format(Math.round(v)).replace("-", MINUS);
}

/** A number with a fixed count of decimals: `formatNumber(52.348, 1)` is "52.3". */
export function formatNumber(v: number | null | undefined, digits = 0): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return fixed(digits).format(v).replace("-", MINUS);
}

/** Compact counts for tight spaces: 1,240 stays, 12,400 becomes "12.4k", 1,146,952 becomes "1.15M". */
export function formatCompact(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const a = Math.abs(v);
  if (a < 10_000) return formatInt(v);
  if (a < 1_000_000) return formatNumber(v / 1000, a < 100_000 ? 1 : 0) + "k";
  return formatNumber(v / 1_000_000, a < 10_000_000 ? 2 : 1) + "M";
}

/** Minutes as "7 h 12 min", "45 min" or "3 h". `short` gives "7h 12m". */
export function formatDuration(minutes: number | null | undefined, opts: { short?: boolean } = {}): string {
  if (minutes == null || !Number.isFinite(minutes)) return "—";
  const neg = minutes < 0;
  const total = Math.round(Math.abs(minutes));
  const h = Math.floor(total / 60);
  const m = total % 60;
  const hu = opts.short ? "h" : `${NBSP}h`;
  const mu = opts.short ? "m" : `${NBSP}min`;
  const body = h === 0 ? `${m}${mu}` : m === 0 ? `${h}${hu}` : `${h}${hu} ${m}${mu}`;
  return (neg ? MINUS : "") + body;
}

/** Seconds as "3.7 s", "42 s" or "2 min 05 s". */
export function formatSeconds(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  if (seconds < 10) return `${formatNumber(seconds, 1)}${NBSP}s`;
  if (seconds < 60) return `${Math.round(seconds)}${NBSP}s`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds - m * 60);
  return `${m}${NBSP}min ${String(s).padStart(2, "0")}${NBSP}s`;
}

/**
 * Minutes since local midnight as a clock time: 52 is "12:52 am", 1380 is "11:00 pm". Values
 * past 1440 (after-midnight bedtimes in the contract's `clock` unit) wrap round.
 */
export function formatClock(minutesSinceMidnight: number | null | undefined, opts: { compact?: boolean } = {}): string {
  if (minutesSinceMidnight == null || !Number.isFinite(minutesSinceMidnight)) return "—";
  const total = ((Math.round(minutesSinceMidnight) % 1440) + 1440) % 1440;
  const h24 = Math.floor(total / 60);
  const m = total % 60;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const suffix = h24 < 12 ? "am" : "pm";
  if (opts.compact && m === 0) return `${h12}${THIN}${suffix}`;
  return `${h12}:${String(m).padStart(2, "0")}${THIN}${suffix}`;
}

/**
 * A start and an end on the clock as one short phrase for a tight label. Where the end is in
 * the same half of the day as the start and comes after it, the half is said once, after the
 * end: "3:15–10:15 am". Otherwise both say theirs: "11:15 pm–7:15 am". On the hour the minutes
 * are left out ("3–10:30 am"). The ends are minutes on one running clock, so an end before
 * its start or half a day after it is never shortened.
 */
export function formatClockSpan(start: number | null | undefined, end: number | null | undefined): string {
  const a = formatClock(start, { compact: true });
  const b = formatClock(end, { compact: true });
  if (start == null || end == null || !Number.isFinite(start) || !Number.isFinite(end)) return `${a}${NDASH}${b}`;
  const morning = (m: number) => ((Math.round(m) % 1440) + 1440) % 1440 < 720;
  const length = Math.round(end) - Math.round(start);
  const shared = length > 0 && length < 720 && morning(start) === morning(end);
  return `${shared ? a.slice(0, a.lastIndexOf(THIN)) : a}${NDASH}${b}`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${Math.round(bytes)}${NBSP}B`;
  if (bytes < 1024 ** 2) return `${formatNumber(bytes / 1024, 0)}${NBSP}KB`;
  if (bytes < 1024 ** 3) return `${formatNumber(bytes / 1024 ** 2, bytes < 10 * 1024 ** 2 ? 1 : 0)}${NBSP}MB`;
  return `${formatNumber(bytes / 1024 ** 3, 2)}${NBSP}GB`;
}

export function formatPercent(fraction: number | null | undefined, digits = 0): string {
  if (fraction == null || !Number.isFinite(fraction)) return "—";
  return `${formatNumber(fraction * 100, digits)}%`;
}

const unitSuffix: Record<CanonicalUnit, string> = {
  count: "",
  "count/min": "bpm",
  ms: "ms",
  s: "s",
  min: "min",
  kcal: "kcal",
  m: "m",
  kg: "kg",
  "%": "%",
  degC: "°C",
  "mg/dL": "mg/dL",
  mmHg: "mmHg",
  "mL/(kg·min)": "mL/kg/min",
  dBASPL: "dB",
  lx: "lx",
  clock: "",
  score: "",
  mL: "mL",
  mg: "mg",
  W: "W",
  "m/s": "m/s",
  "kcal/(kg·h)": "METs",
  none: "",
};

const unitDigits: Partial<Record<CanonicalUnit, number>> = { kg: 1, degC: 2, "mL/(kg·min)": 1, "%": 0, ms: 0 };

/**
 * The decimals `formatValue` writes a plain number of this unit with: the unit's own where it
 * has them (kilograms keep one), else one for a small value that is not whole and none
 * otherwise. Durations, clock times, seconds and kilometres have forms of their own.
 */
export function valueDigits(v: number, unit: CanonicalUnit): number {
  return unitDigits[unit] ?? (Math.abs(v) < 10 && !Number.isInteger(v) ? 1 : 0);
}

/** The unit as written after a value ("bpm", "kg"); empty for counts, clock times and scores. */
export function unitLabel(unit: CanonicalUnit): string {
  return unitSuffix[unit] ?? "";
}

/** Breaths a minute share a canonical unit with heartbeats a minute; written "bpm" they would read as a pulse. */
export const BREATHS_UNIT = "breaths/min";

/** True for a breathing rate: counted a minute, in the breathing family. */
export function isBreathingRate(unit: CanonicalUnit, family: MetricFamily | undefined): boolean {
  return unit === "count/min" && family === "breathing";
}

/** The unit as written for a metric: as `unitLabel`, except that a breathing rate is "breaths/min". */
export function metricUnitLabel(unit: CanonicalUnit, family: MetricFamily | undefined): string {
  return isBreathingRate(unit, family) ? BREATHS_UNIT : unitLabel(unit);
}

/** A breathing rate with its decimal and its own unit: "14.5 breaths/min". */
export function formatBreaths(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${formatNumber(v, 1)}${NBSP}${BREATHS_UNIT}`;
}

/**
 * How a chart writes one metric's values where the canonical unit alone does not say. Called
 * as it is for a value in full ("14.5 breaths/min"); `axis` is the same value for a tick,
 * where the unit is said once beside the chart, and `range` is a low and a high as one phrase.
 * A plain function is a format too: its ticks and both ends of a range are written in full.
 */
export interface ValueFormat {
  (v: number): string;
  axis?(v: number): string;
  range?(lo: number, hi: number): string;
}

const BREATHS_FORMAT: ValueFormat = Object.assign((v: number) => formatBreaths(v), {
  axis: (v: number) => formatNumber(v, 1),
  range: (lo: number, hi: number) => `${formatNumber(lo, 1)}${NDASH}${formatBreaths(hi)}`,
});

/**
 * The format a chart needs for a metric that `formatValue` would write wrongly from its unit
 * alone, or undefined where the unit is enough. A breathing rate is counted a minute, as a
 * pulse is, and would be written "15 bpm".
 */
export function metricFormat(unit: CanonicalUnit, family: MetricFamily | undefined): ValueFormat | undefined {
  return isBreathingRate(unit, family) ? BREATHS_FORMAT : undefined;
}

/**
 * A value in a canonical unit as people read it: minutes become "7 h 12 min", clock becomes
 * "12:52 am", metres become km above 1,000, respiratory rate keeps its own suffix.
 */
export function formatValue(v: number | null | undefined, unit: CanonicalUnit, opts: { digits?: number; bare?: boolean } = {}): string {
  if (v == null || !Number.isFinite(v)) return "—";
  if (unit === "min") return formatDuration(v);
  if (unit === "clock") return formatClock(v);
  if (unit === "s") return formatSeconds(v);
  if (unit === "m" && Math.abs(v) >= 1000) {
    return opts.bare ? formatNumber(v / 1000, opts.digits ?? 2) : `${formatNumber(v / 1000, opts.digits ?? 2)}${NBSP}km`;
  }
  if (unit === "%") return opts.bare ? formatNumber(v, opts.digits ?? 0) : `${formatNumber(v, opts.digits ?? 0)}%`;
  const digits = opts.digits ?? valueDigits(v, unit);
  const body = digits === 0 ? formatInt(v) : formatNumber(v, digits);
  const suffix = unitSuffix[unit];
  return opts.bare || !suffix ? body : `${body}${NBSP}${suffix}`;
}

/**
 * A low and a high value of one unit as one phrase, both ends written the same way and the
 * unit once where it is a plain suffix: "54–56 bpm", "7,204–9,812", "12–15%". Durations keep
 * their short form at both ends ("6h 10m–8h 32m"); clock times, seconds and a distance that
 * changes from metres to kilometres between its ends are written whole.
 */
export function formatValueRange(lo: number | null | undefined, hi: number | null | undefined, unit: CanonicalUnit): string {
  if (lo == null || hi == null || !Number.isFinite(lo) || !Number.isFinite(hi)) return `${formatValue(lo, unit)}${NDASH}${formatValue(hi, unit)}`;
  if (unit === "min") return `${formatDuration(lo, { short: true })}${NDASH}${formatDuration(hi, { short: true })}`;
  const whole = unit === "clock" || unit === "s" || (unit === "m" && Math.abs(lo) >= 1000 !== Math.abs(hi) >= 1000);
  if (whole) return `${formatValue(lo, unit)}${NDASH}${formatValue(hi, unit)}`;
  // Both ends get the same number of decimals: the finer of the two, so "9.5–10.2", not "9.5–10".
  const digitsOf = (v: number) => unitDigits[unit] ?? (unit === "m" && Math.abs(v) >= 1000 ? 2 : Math.abs(v) < 10 && !Number.isInteger(v) ? 1 : 0);
  const digits = unit === "%" ? 0 : Math.max(digitsOf(lo), digitsOf(hi));
  return `${formatValue(lo, unit, { bare: true, digits })}${NDASH}${formatValue(hi, unit, { digits })}`;
}

/**
 * A difference with its sign and an arrow, so direction never depends on colour:
 * `formatDelta(-2, "count/min")` is "↓ 2 bpm", `formatDelta(38, "min")` is "↑ 38 min".
 */
export function formatDelta(delta: number | null | undefined, unit: CanonicalUnit, opts: { digits?: number; sign?: boolean } = {}): string {
  if (delta == null || !Number.isFinite(delta)) return "—";
  const mag = Math.abs(delta);
  const body = unit === "clock" ? formatDuration(mag) : formatValue(mag, unit, { digits: opts.digits });
  if (mag === 0) return `→ ${body}`;
  if (opts.sign) return `${delta > 0 ? "+" : MINUS}${body}`;
  return `${delta > 0 ? "↑" : "↓"} ${body}`;
}

export function directionArrow(direction: "up" | "down" | "flat" | undefined): string {
  return direction === "up" ? "↑" : direction === "down" ? "↓" : "→";
}

// ───────────────────────────────────────────────────────────── dates

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const WEEKDAYS_LONG = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** Monday is 0. `weekdayOf` in util/tz counts from Thursday 1 Jan 1970 with Monday as 0. */
function weekdayIndex(dayNumber: number): number {
  return weekdayOf(dayNumber);
}

/** "Tue 24 Nov" (add the year with `year: true`); `long` gives "Tuesday 24 November". */
export function formatDay(date: IsoDate, opts: { year?: boolean; weekday?: boolean; long?: boolean } = {}): string {
  const n = parseIsoDate(date);
  const c = civilFromDays(n);
  const wd = weekdayIndex(n);
  if (opts.long) {
    const month = new Intl.DateTimeFormat("en-AU", { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(c.year, c.month - 1, c.day)));
    return `${WEEKDAYS_LONG[wd]} ${c.day} ${month}${opts.year ? ` ${c.year}` : ""}`;
  }
  const head = opts.weekday === false ? "" : `${WEEKDAYS[wd]} `;
  return `${head}${c.day} ${MONTHS[c.month - 1]}${opts.year ? ` ${c.year}` : ""}`;
}

/** The weekday of a local date: "M", "Mon" or "Monday". */
export function formatWeekday(date: IsoDate, style: "narrow" | "short" | "long" = "short"): string {
  const wd = weekdayIndex(parseIsoDate(date));
  return style === "long" ? WEEKDAYS_LONG[wd]! : style === "narrow" ? WEEKDAYS[wd]!.slice(0, 1) : WEEKDAYS[wd]!;
}

/** An instant as "Tue 24 Nov, 6:05 pm" in the display zone. */
export function formatInstant(t: UtcSeconds, zone = DEFAULT_ZONE, opts: { date?: boolean; seconds?: boolean } = {}): string {
  const l = utcToLocal(zone, t);
  const clock = formatClock(l.hour * 60 + l.minute);
  if (opts.date === false) return clock;
  const n = daysFromCivil(l.year, l.month, l.day);
  return `${WEEKDAYS[weekdayIndex(n)]} ${l.day} ${MONTHS[l.month - 1]}, ${clock}`;
}

/** A time range as "Tue 6:00 pm–10:00 pm", or with both dates when it crosses midnight. */
export function formatRange(range: TimeRange, zone = DEFAULT_ZONE): string {
  const a = utcToLocal(zone, range.start);
  const b = utcToLocal(zone, Math.max(range.start, range.end - 1));
  const sameDay = a.year === b.year && a.month === b.month && a.day === b.day;
  const day = (l: typeof a) => `${WEEKDAYS[weekdayIndex(daysFromCivil(l.year, l.month, l.day))]} ${l.day} ${MONTHS[l.month - 1]}`;
  const endClock = utcToLocal(zone, range.end);
  // A whole local day, midnight to midnight, is just that day.
  if (sameDay && a.hour === 0 && a.minute === 0 && endClock.hour === 0 && endClock.minute === 0 && range.end > range.start) return day(a);
  if (sameDay) return `${day(a)}, ${formatClock(a.hour * 60 + a.minute)}${NDASH}${formatClock(endClock.hour * 60 + endClock.minute)}`;
  const spansDays = range.end - range.start >= 36 * 3600;
  if (spansDays) return `${a.day} ${MONTHS[a.month - 1]}${NDASH}${b.day} ${MONTHS[b.month - 1]}${a.year !== b.year ? ` ${b.year}` : ""}`;
  return `${day(a)}, ${formatClock(a.hour * 60 + a.minute)}${NDASH}${day(endClock)}, ${formatClock(endClock.hour * 60 + endClock.minute)}`;
}

/**
 * "2026-W48" as "Week 48"; `dates` adds "23–29 Nov" from the week's Monday and `year` makes it "Week 48, 2026".
 *
 * `beside` names another week, the newest one a vault holds, and the year is then written only when the two
 * weeks are of different years: "Week 40, 2025 · 29 Sep–5 Oct" beside a week of 2026, and "Week 40 · 28 Sep–4 Oct"
 * beside another week of the same year. A person stepping back through a year of weeks is told when they have
 * left this year, and is not told the year on every week of it. An explicit `year` wins.
 */
export function formatWeek(week: IsoWeek, opts: { dates?: boolean; year?: boolean; beside?: IsoWeek } = {}): string {
  const m = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!m) return week;
  const year = Number(m[1]);
  const wk = Number(m[2]);
  const sayYear = opts.year ?? (opts.beside !== undefined && opts.beside.slice(0, 4) !== m[1]);
  const label = `Week ${wk}${sayYear ? `, ${year}` : ""}`;
  if (!opts.dates) return label;
  const monday = isoWeekMonday(year, wk);
  const a = civilFromDays(monday);
  const b = civilFromDays(monday + 6);
  const span = a.month === b.month ? `${a.day}${NDASH}${b.day} ${MONTHS[b.month - 1]}` : `${a.day} ${MONTHS[a.month - 1]}${NDASH}${b.day} ${MONTHS[b.month - 1]}`;
  return `${label} · ${span}`;
}

/** Day number (days since 1970-01-01) of the Monday that starts ISO week `week` of `isoYear`. */
export function isoWeekMonday(isoYear: number, week: number): number {
  const jan4 = daysFromCivil(isoYear, 1, 4);
  const mondayOfWeek1 = jan4 - weekdayIndex(jan4);
  return mondayOfWeek1 + (week - 1) * 7;
}

/** "3 days ago", "in 2 hours", "just now": for import times and reminders. */
export function formatRelative(t: UtcSeconds, now: UtcSeconds): string {
  const d = t - now;
  const a = Math.abs(d);
  const unit = a < 90 ? null : a < 5400 ? ["minute", Math.round(a / 60)] : a < 129_600 ? ["hour", Math.round(a / 3600)] : ["day", Math.round(a / 86_400)];
  if (!unit) return "just now";
  const [name, n] = unit as [string, number];
  const body = `${n} ${name}${n === 1 ? "" : "s"}`;
  return d < 0 ? `${body} ago` : `in ${body}`;
}

/** "214 of 365 days": every count names its denominator (PLAN.md 6, principle 1). */
export function formatOf(n: number | undefined, of: number | undefined, noun: string): string {
  const plural = (k: number) => (k === 1 ? noun : `${noun}s`);
  if (n == null) return "—";
  if (of == null) return `${formatInt(n)} ${plural(n)}`;
  return `${formatInt(n)} of ${formatInt(of)} ${plural(of)}`;
}
