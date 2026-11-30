/**
 * The preview of a time setting before it is saved (PLAN.md 18 "Sleep date rule", A16): what
 * the core's comparison says, as sentences and short lists. Nothing here works a value out.
 * Counts are the lengths of the core's own lists, and every figure shown is one the core
 * returned. No DOM and no core calls.
 */
import type { IsoDate, Settings, SettingsPreview, SleepSession, UtcSeconds } from "@/contracts";
import { formatDay, formatInt, formatRange } from "@/ui/format";
import { offsetAt } from "@/util/tz";
import { zoneWords } from "./prefs-rules";

type Kind = SleepSession["kind"];

/**
 * The settings that are previewed before they are saved: each one moves sleep from one day
 * to another. The week start is not one of them. It leaves every day's value as it is, so
 * the core's comparison of days has nothing to show for it.
 */
const PREVIEWED: (keyof Settings)[] = ["sleepDateRule", "displayZone"];

export function isPreviewed(patch: Partial<Settings>): boolean {
  return PREVIEWED.some((k) => k in patch);
}

/** The change as the start of a sentence: "If a night belonged to the day it began". */
export function changeTitle(patch: Partial<Settings>): string {
  if (patch.sleepDateRule) return patch.sleepDateRule === "start_date" ? "If a night belonged to the day it began" : "If a night belonged to the day you woke";
  if (patch.displayZone) return `If days were cut in ${zoneWords(patch.displayZone)} time`;
  return "If this were changed";
}

/** True when the comparison found any night, day or week that would differ. */
export function changesAnything(p: Pick<SettingsPreview, "sessions" | "days" | "weeks">): boolean {
  return p.sessions.length + p.days.length + p.weeks.length > 0;
}

export interface PreviewCounts {
  /** Main and split sleeps that would be counted on another day. */
  nights: number;
  /** Naps that would be counted on another day. */
  naps: number;
  /** Sleeps read as another kind on both sides, as [was, would be, how many], in a fixed order. */
  kinds: [Kind, Kind, number][];
  /** Sleeps that are in the days compared on one side only (the first or last day slides out of range). */
  oneSided: number;
  /** Days with at least one changed value, and weekly totals likewise. */
  days: number;
  weeks: number;
}

const KINDS: Kind[] = ["main", "split", "nap"];

export function previewCounts(p: Pick<SettingsPreview, "sessions" | "days" | "weeks">): PreviewCounts {
  let nights = 0;
  let naps = 0;
  let oneSided = 0;
  const pairs = new Map<string, number>();
  for (const s of p.sessions) {
    if (!s.before || !s.after) {
      oneSided++;
      continue;
    }
    if (s.before.date !== s.after.date) {
      if (s.after.kind === "nap") naps++;
      else nights++;
    }
    if (s.before.kind !== s.after.kind) pairs.set(`${s.before.kind}>${s.after.kind}`, (pairs.get(`${s.before.kind}>${s.after.kind}`) ?? 0) + 1);
  }
  const kinds: [Kind, Kind, number][] = [];
  for (const a of KINDS) for (const b of KINDS) if (pairs.has(`${a}>${b}`)) kinds.push([a, b, pairs.get(`${a}>${b}`)!]);
  return { nights, naps, kinds, oneSided, days: new Set(p.days.map((d) => d.date)).size, weeks: new Set(p.weeks.map((w) => w.weekStart)).size };
}

const count = (n: number, one: string, many: string) => `${formatInt(n)} ${n === 1 ? one : many}`;
const KIND_ONE: Record<Kind, string> = { main: "main sleep", split: "split sleep", nap: "nap" };
const KIND_MANY: Record<Kind, string> = { main: "main sleeps", split: "split sleeps", nap: "naps" };
const KIND_AS: Record<Kind, string> = { main: "a main sleep", split: "part of a split sleep", nap: "a nap" };

function andList(parts: string[]): string {
  if (parts.length < 2) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/**
 * The comparison in sentences: the headline says what moves, the lines under it say what
 * follows from that, and `range` says which days were compared.
 */
export function previewWords(p: SettingsPreview, c: PreviewCounts = previewCounts(p)): { headline: string; lines: string[]; range: string } {
  const lines: string[] = [];
  const moved = [c.nights ? count(c.nights, "night", "nights") : "", c.naps ? count(c.naps, "nap", "naps") : ""].filter(Boolean);
  const totals = [c.days ? count(c.days, "day", "days") : "", c.weeks ? count(c.weeks, "weekly total", "weekly totals") : ""].filter(Boolean);
  let headline: string;
  if (moved.length) {
    headline = `${andList(moved)} would be counted on a different day.`;
    if (totals.length) lines.push(`${andList(totals)} would show different sleep figures.`);
  } else if (totals.length) {
    headline = `${andList(totals)} would show different sleep figures.`;
  } else if (c.kinds.length || c.oneSided) {
    headline = "No sleep moves to another day, but some would be read differently.";
  } else {
    headline = "Nothing in your vault would change.";
  }
  if (c.kinds.length) lines.push(`Read as another kind of sleep: ${andList(c.kinds.map(([was, next, n]) => `${count(n, KIND_ONE[was], KIND_MANY[was])} as ${n === 1 ? KIND_AS[next] : KIND_MANY[next]}`))}.`);
  if (c.oneSided) lines.push(`${count(c.oneSided, "sleep", "sleeps")} at the edge of the days compared would move in or out of them.`);
  const range = p.from && p.to ? `Compared over every day in your vault, ${formatDay(p.from, { weekday: false, year: true })} to ${formatDay(p.to, { weekday: false, year: true })}.` : "";
  return { headline, lines, range };
}

export interface PreviewExample {
  start: UtcSeconds;
  end: UtcSeconds;
  before: IsoDate;
  after: IsoDate;
  kind: Kind;
  /** The clock's offset from UTC, in minutes, where the night is dated: at its start and at its end. */
  startOffsetMinutes?: number;
  endOffsetMinutes?: number;
}

/** The most recent sleep that would be counted on another day, to show the change on one real night. */
export function previewExample(p: Pick<SettingsPreview, "sessions">): PreviewExample | null {
  for (let i = p.sessions.length - 1; i >= 0; i--) {
    const s = p.sessions[i]!;
    if (s.before && s.after && s.before.date !== s.after.date) {
      const clock = Number.isFinite(s.startOffsetMinutes) && Number.isFinite(s.endOffsetMinutes) ? { startOffsetMinutes: s.startOffsetMinutes, endOffsetMinutes: s.endOffsetMinutes } : {};
      return { start: s.start, end: s.end, before: s.before.date, after: s.after.date, kind: s.after.kind, ...clock };
    }
  }
  return null;
}

/** "Europe/London" as "London", for "8:16 pm London time". */
function zoneCity(zone: string): string {
  return zone.slice(zone.lastIndexOf("/") + 1).replace(/_/g, " ");
}

/**
 * The example as two sentences. The clock times are the ones on the clock the night is dated
 * by, which the core gives as offsets from UTC: the zone that would apply, or the place the
 * night was recorded when that was somewhere else. The sentence says which whenever it is
 * not the zone on screen now. A core that gives no offsets is read in the zone that would apply.
 */
export function exampleWords(e: PreviewExample, zone: string, zoneChanges: boolean): string {
  const what = e.kind === "nap" ? "nap" : "sleep";
  let clock = formatRange({ start: e.start, end: e.end }, zone);
  let whose = zoneChanges ? ` ${zoneCity(zone)} time` : "";
  if (e.startOffsetMinutes !== undefined && e.endOffsetMinutes !== undefined) {
    clock = formatRange({ start: e.start + e.startOffsetMinutes * 60, end: e.end + e.endOffsetMinutes * 60 }, "UTC");
    const away = offsetAt(zone, e.start) !== e.startOffsetMinutes * 60 || offsetAt(zone, e.end) !== e.endOffsetMinutes * 60;
    if (away) whose = " (the time where you were)";
  }
  return `Your ${what} of ${clock}${whose} is counted on ${formatDay(e.before)} now. It would be counted on ${formatDay(e.after)}.`;
}

/** The compared columns that have at least one changed day or week, in the core's order. */
export function changedColumns(p: Pick<SettingsPreview, "columns" | "days" | "weeks">): string[] {
  const seen = new Set<string>();
  for (const d of p.days) seen.add(d.column);
  for (const w of p.weeks) seen.add(w.column);
  return p.columns.filter((c) => seen.has(c));
}

/** The newest `n` days whose value in one column would change, newest first. */
export function latestDays(p: Pick<SettingsPreview, "days">, column: string, n: number): { date: IsoDate; before: number; after: number }[] {
  const out: { date: IsoDate; before: number; after: number }[] = [];
  for (let i = p.days.length - 1; i >= 0 && out.length < n; i--) {
    const d = p.days[i]!;
    if (d.column === column) out.push({ date: d.date, before: d.before, after: d.after });
  }
  return out;
}

/** The newest `n` weekly totals of one column that would change, newest first. */
export function latestWeeks(p: Pick<SettingsPreview, "weeks">, column: string, n: number): { weekStart: IsoDate; before: number; after: number }[] {
  const out: { weekStart: IsoDate; before: number; after: number }[] = [];
  for (let i = p.weeks.length - 1; i >= 0 && out.length < n; i--) {
    const w = p.weeks[i]!;
    if (w.column === column) out.push({ weekStart: w.weekStart, before: w.before, after: w.after });
  }
  return out;
}

// ───────────────────────────────────────────────────────────── goals in your own words

export const GOALS_TEXT_MAX = 2000;

/** The text as it is saved: one kind of line break, no space around it, never over the limit. */
export function cleanGoalsText(text: string): string {
  return text.replace(/\r\n?/g, "\n").trim().slice(0, GOALS_TEXT_MAX).trimEnd();
}

/** What the line under the box says: nothing until the limit is near, then how much room is left. */
export function goalsTextRoom(text: string): string {
  const left = GOALS_TEXT_MAX - text.length;
  if (left > 200) return "";
  return left <= 0 ? "That is the most this box holds." : `${count(left, "character", "characters")} left.`;
}
