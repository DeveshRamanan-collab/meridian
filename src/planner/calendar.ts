/**
 * Calendar input for What if? (PLAN.md 21.7, X3; NOTES L11): next week's events from a calendar
 * file or from Apple Calendar, sorted into categories (class, shift, exam, social, appointment)
 * by rules you edit, and laid onto the plan week as blocks with `source: "calendar"`. Titles and
 * locations are dropped unless you keep them; when kept they stay plain text. All-day events
 * make no block; they mark their days with their category. Pure, except the rules' file.
 */
import type {
  BlockKind,
  CalendarCategory,
  CalendarEventInput,
  CalendarRule,
  CalendarSource,
  IsoDate,
  PlanBlock,
  PlanCalendarEvent,
  PlanCalendarWeek,
} from "../contracts";
import { cleanText, ICS_MAX_EVENTS, occurrences, parseIcs, parseRepeat, utcToWall, wallToUtc, type CalendarSeries, type ParsedCalendar } from "../ingest/ics";
import { readJson, writeAtomic, type VaultFs } from "../store/fs";
import { isoDate } from "../util/tz";
import { PLAN_MINUTE_MAX, PLAN_MINUTE_MIN, mondayOf, planClock, planDuration } from "./time";

export const CALENDAR_CATEGORIES: CalendarCategory[] = ["class", "shift", "exam", "social", "appointment", "other"];
export const RULES_PATH = "stores/plans/calendar-rules.json";
export const MAX_RULES = 100;

/**
 * The rules a new vault starts with. A rule matches when its words start a word of the field
 * ("lab" matches "Lab 3" and "Labs", not "collaborate"); the first match wins, so exams come
 * before classes.
 */
export const DEFAULT_CALENDAR_RULES: CalendarRule[] = [
  ...["exam", "quiz", "midterm", "test"].map((contains) => ({ field: "title" as const, contains, category: "exam" as const })),
  ...["lecture", "tutorial", "class", "lab", "seminar", "workshop", "lesson", "practical"].map((contains) => ({ field: "title" as const, contains, category: "class" as const })),
  ...["shift", "roster", "on call"].map((contains) => ({ field: "title" as const, contains, category: "shift" as const })),
  ...["dinner", "drinks", "party", "birthday", "lunch with", "catch up"].map((contains) => ({ field: "title" as const, contains, category: "social" as const })),
  ...["doctor", "dentist", "appointment", "physio", "gp", "haircut"].map((contains) => ({ field: "title" as const, contains, category: "appointment" as const })),
];

const BLOCK: Record<CalendarCategory, { kind: BlockKind; locked: boolean; label: string; plural: string }> = {
  class: { kind: "class", locked: true, label: "Class", plural: "classes" },
  shift: { kind: "shift", locked: true, label: "Shift", plural: "shifts" },
  exam: { kind: "commitment", locked: true, label: "Exam", plural: "exams" },
  social: { kind: "commitment", locked: false, label: "Social", plural: "social events" },
  appointment: { kind: "commitment", locked: true, label: "Appointment", plural: "appointments" },
  other: { kind: "commitment", locked: true, label: "Commitment", plural: "other commitments" },
};

// ───────────────────────────────────────────────────────────── rules

/** The first problem with a list of rules, or null. */
export function checkCalendarRules(rules: unknown): string | null {
  if (!Array.isArray(rules) || rules.length > MAX_RULES) return `Rules must be a list of at most ${MAX_RULES}.`;
  for (const r of rules as CalendarRule[]) {
    if (!r || typeof r !== "object") return "A rule is not an object.";
    if (!["title", "location", "calendar"].includes(r.field)) return "A rule's field must be title, location or calendar.";
    if (typeof r.contains !== "string" || !r.contains.trim() || r.contains.length > 60) return "A rule's words must be text of 1 to 60 characters.";
    if (!CALENDAR_CATEGORIES.includes(r.category)) return `A rule's category must be one of ${CALENDAR_CATEGORIES.join(", ")}.`;
  }
  return null;
}

const fold = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Whether `words` start a word of `text` (case and accents ignored). */
export function ruleMatches(words: string, text: string): boolean {
  const w = fold(words.trim()).replace(/\s+/g, " ");
  const t = fold(text).replace(/\s+/g, " ");
  if (!w) return false;
  for (let i = t.indexOf(w); i >= 0; i = t.indexOf(w, i + 1)) {
    if (i === 0 || !/[\p{L}\p{N}]/u.test(t[i - 1]!)) return true;
  }
  return false;
}

/** The category and the index of the rule that chose it (null: no rule matched, "other"). */
export function categorize(e: { title: string; location: string; calendar: string }, rules: CalendarRule[]): { category: CalendarCategory; rule: number | null } {
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i]!;
    if (ruleMatches(r.contains, e[r.field])) return { category: r.category, rule: i };
  }
  return { category: "other", rule: null };
}

export class CalendarRuleStore {
  constructor(private readonly fs: VaultFs) {}

  /** Your saved rules, or the defaults when none are saved or the file cannot be read (saving again replaces it). */
  async get(): Promise<CalendarRule[]> {
    const saved = await readJson<CalendarRule[]>(this.fs, RULES_PATH).catch(() => null);
    return saved && checkCalendarRules(saved) === null ? saved : DEFAULT_CALENDAR_RULES.map((r) => ({ ...r }));
  }

  async set(rules: CalendarRule[]): Promise<CalendarRule[]> {
    const problem = checkCalendarRules(rules);
    if (problem) throw new Error(problem);
    const clean = rules.map((r) => ({ field: r.field, contains: r.contains.trim(), category: r.category }));
    await writeAtomic(this.fs, RULES_PATH, JSON.stringify(clean));
    return clean;
  }
}

// ───────────────────────────────────────────────────────────── events from Apple Calendar

/**
 * Events as the platform reads them from Apple Calendar (or any source that gives instants),
 * checked and turned into series. A repeat is read in `zone`, the Mac's own.
 */
export function seriesFromEvents(events: unknown, zone: string): { series: CalendarSeries[]; skipped: Map<string, number> } {
  if (!Array.isArray(events)) throw new Error("Calendar events must be a list.");
  if (events.length > ICS_MAX_EVENTS) throw new Error(`At most ${ICS_MAX_EVENTS.toLocaleString("en")} calendar events are read at once.`);
  const skipped = new Map<string, number>();
  const skip = (reason: string) => skipped.set(reason, (skipped.get(reason) ?? 0) + 1);
  const series: CalendarSeries[] = [];
  for (const raw of events as CalendarEventInput[]) {
    const ok = raw && typeof raw === "object" && Number.isFinite(raw.start) && Number.isFinite(raw.end) && raw.end >= raw.start;
    if (!ok) {
      skip("an unreadable start or end");
      continue;
    }
    const allDay = raw.allDay === true;
    const w = utcToWall(zone, raw.start);
    let repeat = null;
    if (typeof raw.recurrence === "string" && raw.recurrence.trim()) {
      const r = parseRepeat(raw.recurrence.trim().replace(/^RRULE:/i, ""), zone);
      if (typeof r === "string") skip(`${r}: only its first time is used`);
      else repeat = r;
    }
    const excluded = Array.isArray(raw.excluded) ? raw.excluded.filter((x) => Number.isFinite(x)).map((x) => (allDay ? utcToWall(zone, x).day : x)) : [];
    series.push({
      uid: null,
      title: cleanText(raw.title),
      location: cleanText(raw.location),
      calendar: cleanText(raw.calendar),
      allDay,
      startDay: w.day,
      startSec: allDay ? 0 : w.sec,
      zone: allDay ? null : zone,
      durationSec: allDay ? Math.max(1, Math.round((raw.end - raw.start) / 86400)) * 86400 : raw.end - raw.start,
      repeat,
      excluded,
    });
  }
  return { series, skipped };
}

// ───────────────────────────────────────────────────────────── the plan week

export interface CalendarWeekInput {
  week: string;
  zone: string;
  source: CalendarSource;
  rules: CalendarRule[];
  /** Keep titles and locations (default false: only the category is kept). */
  keepTitles?: boolean;
}

/** Plan minute (wall clock from the plan week's Monday) of an instant. */
const minuteOf = (zone: string, monday: number, t: number) => {
  const w = utcToWall(zone, t);
  return (w.day - monday) * 1440 + Math.floor(w.sec / 60);
};

/** Next week's events as blocks. Throws on an unreadable week, source or rule list. */
export function calendarWeek(q: CalendarWeekInput): PlanCalendarWeek {
  const monday = mondayOf(q.week);
  if (monday === null) throw new Error(`"${String(q.week)}" is not an ISO week like 2026-W49.`);
  const problem = checkCalendarRules(q.rules);
  if (problem) throw new Error(problem);
  const src = q.source;
  if (!src || typeof src !== "object" || (src.kind !== "ics" && src.kind !== "events")) throw new Error('A calendar source is { kind: "ics", text } or { kind: "events", events }.');
  let parsed: ParsedCalendar;
  if (src.kind === "ics") parsed = parseIcs(src.text, { calendar: typeof src.name === "string" ? src.name : undefined });
  else {
    const { series, skipped } = seriesFromEvents(src.events, q.zone);
    parsed = { name: cleanText(src.name), series, skipped: [...skipped].map(([reason, count]) => ({ reason, count })) };
  }
  const keep = q.keepTitles === true;
  const from = wallToUtc(q.zone, monday, 0);
  const to = wallToUtc(q.zone, monday + 7, 0);
  const skipped = new Map(parsed.skipped.map((s) => [s.reason, s.count]));
  const skip = (reason: string) => skipped.set(reason, (skipped.get(reason) ?? 0) + 1);

  interface Found {
    s: CalendarSeries;
    category: CalendarCategory;
    rule: number | null;
    start: number;
    end: number;
    days: number[];
  }
  const found: Found[] = [];
  const seen = new Set<string>();
  for (const s of parsed.series) {
    const { category, rule } = categorize(s, q.rules);
    for (const o of occurrences(s, from, to, q.zone)) {
      const key = `${s.allDay}|${o.start}|${o.end}|${fold(s.title)}`;
      if (seen.has(key)) {
        skip("the same event listed twice");
        continue;
      }
      seen.add(key);
      const days: number[] = [];
      if (s.allDay) for (let d = o.day; d < o.day + Math.max(1, Math.round(s.durationSec / 86400)); d++) if (d >= monday && d < monday + 7) days.push(d);
      found.push({ s, category, rule, start: o.start, end: o.end, days });
    }
  }
  found.sort((a, b) => a.start - b.start || a.end - b.end || a.s.title.localeCompare(b.s.title));

  const blocks: PlanBlock[] = [];
  const events: PlanCalendarEvent[] = [];
  const dayCats = new Map<number, Set<CalendarCategory>>();
  for (const f of found) {
    const title = keep ? f.s.title || null : null;
    const location = keep ? f.s.location || null : null;
    const name = title ?? BLOCK[f.category].label;
    let start = Math.max(PLAN_MINUTE_MIN, minuteOf(q.zone, monday, f.start));
    let end = Math.min(PLAN_MINUTE_MAX, minuteOf(q.zone, monday, f.end));
    if (f.s.allDay) {
      for (const d of f.days) {
        if (!dayCats.has(d)) dayCats.set(d, new Set());
        dayCats.get(d)!.add(f.category);
      }
      start = (f.days[0]! - monday) * 1440;
      end = (f.days[f.days.length - 1]! - monday + 1) * 1440;
      events.push({ blockId: null, category: f.category, rule: f.rule, start, end, allDay: true, title, location, text: `${name}: all day ${f.days.map((d) => planClock((d - monday) * 1440).slice(0, 3)).join(", ")} (${f.category}).` });
      continue;
    }
    if (end <= start) {
      skip("no length");
      continue;
    }
    const id = `cal-${blocks.length + 1}`;
    const b = BLOCK[f.category];
    blocks.push({ id, kind: b.kind, start, end, locked: b.locked, source: "calendar", label: name.slice(0, 120) });
    events.push({ blockId: id, category: f.category, rule: f.rule, start, end, allDay: false, title, location, text: `${name}: ${planClock(start)} to ${planClock(end)} (${planDuration(Math.round((f.end - f.start) / 60))})${title ? `, ${b.label.toLowerCase()}` : ""}${b.locked ? ", locked" : ", movable"}.` });
  }
  const dayCategories: { date: IsoDate; categories: CalendarCategory[] }[] = [...dayCats]
    .sort((a, b) => a[0] - b[0])
    .map(([d, cs]) => ({ date: isoDate(d), categories: CALENDAR_CATEGORIES.filter((c) => cs.has(c)) }));

  const lines: string[] = [];
  const timed = events.filter((e) => !e.allDay);
  if (timed.length) {
    const counts = CALENDAR_CATEGORIES.map((c) => [c, timed.filter((e) => e.category === c).length] as const).filter(([, n]) => n > 0);
    lines.push(`${timed.length} ${timed.length === 1 ? "event" : "events"} this week became blocks: ${counts.map(([c, n]) => `${n} ${n === 1 ? BLOCK[c].label.toLowerCase() : BLOCK[c].plural}`).join(", ")}.`);
  } else lines.push("No timed event falls in this week.");
  for (const e of events.filter((x) => x.allDay)) lines.push(`All day: ${e.text}`);
  lines.push(keep ? "Titles and locations are kept as your calendar wrote them." : "Titles and locations were left out; each block is named by its category.");
  const unmatched = timed.filter((e) => e.rule === null).length;
  if (unmatched) lines.push(`${unmatched} ${unmatched === 1 ? "event matched" : "events matched"} no rule and ${unmatched === 1 ? "is" : "are"} "other": edit the rules to sort ${unmatched === 1 ? "it" : "them"}.`);
  for (const [reason, count] of skipped) lines.push(`Left out or read approximately: ${reason} (${count}).`);
  return { week: q.week, zone: q.zone, calendar: parsed.name, blocks, events, dayCategories, skipped: [...skipped].map(([reason, count]) => ({ reason, count })), lines };
}
