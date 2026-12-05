/**
 * The Log's rules, kept apart from the screen so they can be tested without a page
 * (PLAN.md 23): the rating scales and the fixed words at their ends, what a form's answers
 * become as a log entry, the words for an entry in the journal, how the journal is grouped by
 * day, and when an entry counts as written down later.
 *
 * Nothing here works out a statistic. An entry's value is shown as it was saved. Names, notes
 * and values can come from a Shortcut, the inbox or a CSV, so everything returned from here is
 * plain text for a text node.
 */
import type { IsoDate, LogEntry, LogKind, LogService, TimeRange } from "@/contracts";
import { logTiming } from "@/contracts/log-rules";
import { formatClock, formatDay, formatDuration, formatNumber, formatRange } from "@/ui/format";
import { dayStartUtc, isoDate, localDayOf, localToUtc, utcToLocal } from "@/util/tz";

export type NewLogEntry = Parameters<LogService["add"]>[0];

const NDASH = "–";

// ───────────────────────────────────────────────────────────── scales

/** Every rating runs from 0 to this, the range the core accepts and its lanes are labelled with. */
export const RATING_MAX = 10;

export interface Scale {
  /** The entry's key: the engine's daily column is `log.<key>`. */
  key: string;
  label: string;
  /** The question the quick log asks. */
  ask: string;
  /** What 0 means, and what 10 means. The same words wherever the scale is shown. */
  low: string;
  high: string;
}

export const SCALES: Scale[] = [
  { key: "energy", label: "Energy", ask: "How much energy do you have?", low: "Drained", high: "Full of energy" },
  { key: "focus", label: "Focus", ask: "How well can you concentrate?", low: "Scattered", high: "Locked in" },
  { key: "fog", label: "Fog", ask: "How foggy is your head?", low: "Clear", high: "Thick fog" },
  { key: "mood", label: "Mood", ask: "How is your mood?", low: "Very low", high: "Very good" },
  { key: "alertness", label: "Alertness", ask: "How awake do you feel?", low: "Nodding off", high: "Wide awake" },
  { key: "soreness", label: "Soreness", ask: "How sore is your body overall?", low: "None", high: "Worst I have had" },
  { key: "appetite", label: "Appetite", ask: "How hungry are you?", low: "No appetite", high: "Ravenous" },
  { key: "effort", label: "Effort", ask: "How hard was that session?", low: "Nothing at all", high: "Maximal" },
  { key: "sleep-quality", label: "Sleep quality", ask: "How well did you sleep?", low: "Terrible", high: "Excellent" },
];

const SCALE_BY_KEY = new Map(SCALES.map((s) => [s.key, s]));

export function scaleOf(key: string): Scale | undefined {
  return SCALE_BY_KEY.get(key);
}

/** The numbers a rating can be: 0, 1, … 10. */
export const RATING_STEPS: number[] = Array.from({ length: RATING_MAX + 1 }, (_, i) => i);

/** "0 Drained, 10 Full of energy": the ends of a scale as one line. */
export function scaleEnds(s: Scale): string {
  return `0 ${s.low}, ${RATING_MAX} ${s.high}`;
}

// ───────────────────────────────────────────────────────────── forms

export type FormId = "rating" | "symptom" | "tag" | "meal" | "session" | "note" | "life_event";

export interface FormInfo {
  id: FormId;
  label: string;
  /** One line under the form's name: what belongs here. */
  hint: string;
}

export const FORMS: FormInfo[] = [
  { id: "rating", label: "Check-in", hint: "How you feel right now, as a number from 0 to 10." },
  { id: "symptom", label: "Symptom", hint: "Something you noticed, when it began and how strong it is." },
  { id: "tag", label: "Tag", hint: "Something that happened, with an amount if it has one: a coffee, a drink, a nap." },
  { id: "meal", label: "Meal", hint: "When you ate and roughly how much. A meal you skipped is its own entry." },
  { id: "session", label: "Session", hint: "What you did in a training or study session, in your own words." },
  { id: "note", label: "Note", hint: "Anything worth remembering about this moment." },
  { id: "life_event", label: "Event", hint: "Travel, an exam, a deadline. An event can be written down before it happens." },
];

export const MEAL_SIZES = [
  { value: "light", label: "Light" },
  { value: "normal", label: "Normal" },
  { value: "large", label: "Large" },
  { value: "skipped", label: "Skipped" },
] as const;

export const SESSIONS: { key: string; kind: LogKind; label: string; placeholder: string }[] = [
  { key: "strength", kind: "strength", label: "Strength", placeholder: "For example: back squat 3×5 at 80 kg, pull-ups 3×6" },
  { key: "bouldering", kind: "climb", label: "Bouldering", placeholder: "For example: V4 overhang, four attempts, sent on the fifth" },
  { key: "study", kind: "study", label: "Study", placeholder: "For example: two chapters of statistics, no phone" },
];

/** Names offered before the vault has any of its own. */
export const SYMPTOM_IDEAS = ["headache", "nausea", "dizziness", "sore-throat", "stomach-ache"];
export const TAG_IDEAS = ["caffeine", "alcohol", "nap", "late-meal", "screen-late"];

export const KEY_MAX = 40;
export const TEXT_MAX = 2000;
/** The longest a symptom or a session can be said to last. */
const MINUTES_MAX = 24 * 60;

/** What the person is filling in. Strings are as typed; nothing is checked until `draftProblem`. */
export interface Draft {
  form: FormId;
  /** Which scale, symptom, tag or kind of session. */
  key: string;
  /** A rating or a symptom's strength; null when not given. */
  amount: number | null;
  /** A meal's size, a tag's amount as typed, what a session was, or the note itself. */
  text: string;
  /** A few words to go with it. */
  note: string;
  /** "now", or the local date and time below. */
  when: "now" | "at";
  /** `YYYY-MM-DD` and `HH:MM` on the wall clock of the display zone. */
  date: string;
  time: string;
  /** How long it lasted in minutes, as typed; empty for a moment. */
  minutes: string;
  /** The entry being changed, when this is an edit. */
  editing: string | null;
}

/** "2026-11-30" and "14:05" for an instant in a zone: the values a date and a time field take. */
export function localFields(t: number, zone: string): { date: string; time: string } {
  const l = utcToLocal(zone, t);
  const p2 = (n: number) => (n < 10 ? `0${n}` : String(n));
  return { date: isoDate(l.dayNumber), time: `${p2(l.hour)}:${p2(l.minute)}` };
}

const FIRST_KEY: Record<FormId, string> = { rating: "energy", symptom: "", tag: "", meal: "meal", session: "strength", note: "note", life_event: "event" };

/** An empty form of one kind, set to "now". */
export function emptyDraft(form: FormId, now: number, zone: string, key?: string): Draft {
  return { form, key: key ?? FIRST_KEY[form], amount: null, text: "", note: "", when: "now", ...localFields(now, zone), minutes: "", editing: null };
}

/** Moves a half-filled form to another kind, keeping the time and the note. */
export function switchForm(d: Draft, form: FormId): Draft {
  if (d.form === form) return d;
  return { ...d, form, key: FIRST_KEY[form], amount: null, text: "", minutes: "" };
}

/** A name as a key: lower case, single hyphens for spaces, at most `KEY_MAX` characters. */
export function keyOfName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "-").slice(0, KEY_MAX);
}

/** A key as a name: "sore-throat" reads "Sore throat". */
export function nameOfKey(key: string): string {
  const words = key.replace(/[-_]+/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : "Entry";
}

/** The instant a draft is about, or null when its date or time cannot be read. */
export function draftTime(d: Pick<Draft, "when" | "date" | "time">, now: number, zone: string): number | null {
  if (d.when === "now") return now;
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d.date);
  const clock = /^(\d{2}):(\d{2})$/.exec(d.time);
  if (!day || !clock) return null;
  const [y, mo, dd, h, mi] = [Number(day[1]), Number(day[2]), Number(day[3]), Number(clock[1]), Number(clock[2])];
  if (mo < 1 || mo > 12 || dd < 1 || dd > 31 || h > 23 || mi > 59) return null;
  return localToUtc(zone, y, mo, dd, h, mi);
}

/** Minutes as typed: a number above zero, null when empty, NaN when it is not one. */
function minutesOf(d: Pick<Draft, "minutes">): number | null {
  const text = d.minutes.trim();
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) && n > 0 && n <= MINUTES_MAX ? n : NaN;
}

/** A tag's amount as typed: a number of zero or more, null when left empty, NaN when it is not one. A comma works as the decimal mark. */
export function tagAmount(d: Pick<Draft, "text">): number | null {
  const t = d.text.trim();
  if (!t) return null;
  const n = Number(t.replace(",", "."));
  return Number.isFinite(n) && n >= 0 ? n : NaN;
}

/** Which forms can say how long something lasted. */
export function lasts(form: FormId): boolean {
  return form === "symptom" || form === "session";
}

/** The first reason a draft cannot be saved yet, in plain words, or null when it can. */
export function draftProblem(d: Draft, now: number, zone: string): string | null {
  const t = draftTime(d, now, zone);
  if (t === null) return "Give the day and the time.";
  // A minute of grace: the clock on the page and the one in the field differ by the seconds.
  if (t > now + 60 && d.form !== "life_event") return "That time has not happened yet. Only an event can be written down ahead.";
  if (lasts(d.form) && Number.isNaN(minutesOf(d))) return "Give how long it lasted in minutes, or leave that empty.";
  switch (d.form) {
    case "rating":
      if (!scaleOf(d.key)) return "Choose what you are rating.";
      if (d.amount === null || !Number.isInteger(d.amount) || d.amount < 0 || d.amount > RATING_MAX) return `Pick a number from 0 to ${RATING_MAX}.`;
      return null;
    case "symptom":
      if (!keyOfName(d.key)) return "Say what the symptom is.";
      if (d.amount !== null && (!Number.isInteger(d.amount) || d.amount < 0 || d.amount > RATING_MAX)) return `Its strength is a number from 0 to ${RATING_MAX}.`;
      return null;
    case "tag":
      if (!keyOfName(d.key)) return "Give the tag a name.";
      if (Number.isNaN(tagAmount(d))) return "The amount is a number, or left empty.";
      return null;
    case "meal":
      return MEAL_SIZES.some((s) => s.value === d.text) ? null : "Choose the size, or “Skipped”.";
    case "session":
      return SESSIONS.some((s) => s.key === d.key) ? null : "Choose the kind of session.";
    case "note":
    case "life_event":
      return d.text.trim() ? null : "Write something first.";
  }
}

/**
 * A draft as the entry the core is asked to keep. Call only when `draftProblem` is null.
 * `recordedAt` is the same `now` the entry's own time was read against, so "written later"
 * never depends on two clocks agreeing.
 */
export function entryFromDraft(d: Draft, now: number, zone: string): NewLogEntry {
  const start = draftTime(d, now, zone) ?? now;
  const minutes = lasts(d.form) ? minutesOf(d) : null;
  const refersTo: TimeRange = { start, end: minutes ? start + Math.round(minutes * 60) : start };
  const note = d.note.trim().slice(0, TEXT_MAX);
  const text = d.text.trim().slice(0, TEXT_MAX);
  const base = { refersTo, recordedAt: now, lane: "app" as const, ...(note ? { note } : {}) };
  switch (d.form) {
    case "rating":
      return { ...base, kind: "rating", key: d.key, value: d.amount };
    case "symptom":
      return { ...base, kind: "symptom", key: keyOfName(d.key), value: d.amount };
    case "tag":
      return { ...base, kind: "tag", key: keyOfName(d.key), value: tagAmount(d) };
    case "meal":
      return { ...base, kind: "meal", key: "meal", value: d.text };
    case "session": {
      const s = SESSIONS.find((x) => x.key === d.key) ?? SESSIONS[0]!;
      return { ...base, kind: s.kind, key: s.key, value: text || null };
    }
    case "note":
      return { ...base, kind: "note", key: "note", value: text };
    case "life_event":
      return { ...base, kind: "life_event", key: "event", value: text };
  }
}

/**
 * What an edit changes: what the form holds, and never when the entry was first written down.
 *
 * Two things the form cannot show are kept from the entry as it was. A check-in, tag, meal or
 * note has no "how long" field, so one that covers a span (an afternoon's fog rating) keeps
 * the length of its span and only moves with the time. And a name the person did not retype
 * keeps the entry's own key, however it was spelled where it came from.
 */
export function patchFromDraft(d: Draft, now: number, zone: string, original?: LogEntry): Partial<Omit<LogEntry, "id" | "version">> {
  const e = entryFromDraft(d, now, zone);
  const refersTo = { ...e.refersTo };
  let key = e.key;
  if (original) {
    if (!lasts(d.form)) refersTo.end = refersTo.start + Math.max(0, original.refersTo.end - original.refersTo.start);
    if ((d.form === "symptom" || d.form === "tag") && keyOfName(d.key) === keyOfName(nameOfKey(original.key))) key = original.key;
    if (d.form === "session" && e.kind === original.kind) key = original.key;
  }
  // An emptied note is saved as empty: leaving the field out of a patch would keep the old one.
  return { kind: e.kind, key, value: e.value, refersTo, note: e.note ?? "" };
}

const FORM_OF_KIND: Partial<Record<LogKind, FormId>> = { rating: "rating", symptom: "symptom", tag: "tag", meal: "meal", strength: "session", climb: "session", study: "session", note: "note", life_event: "life_event" };

/**
 * Whether this screen's form can hold an entry without losing any of it. An entry from a
 * Shortcut or a CSV can carry a value the form has no field for (a rating with a fraction, a
 * tag whose value is a word); it is shown as it is and not offered for change here. A
 * soreness pin is changed on the body.
 */
export function canEdit(e: LogEntry): boolean {
  const v = e.value;
  switch (e.kind) {
    case "rating":
      return !!scaleOf(e.key) && typeof v === "number" && Number.isInteger(v);
    case "symptom":
      return v === null || (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= RATING_MAX);
    case "tag":
      return v === null || typeof v === "number";
    case "meal":
      return MEAL_SIZES.some((s) => s.value === v);
    case "strength":
    case "climb":
    case "study":
      return v === null || typeof v === "string";
    case "note":
    case "life_event":
      return typeof v === "string";
    case "soreness":
    // A dose is changed on the Medications screen, which knows the medicine and its schedule (NOTES U73).
    case "dose":
      return false;
  }
}

/** An entry as a filled form, for changing it. */
export function draftFromEntry(e: LogEntry, zone: string): Draft {
  const form = FORM_OF_KIND[e.kind] ?? "note";
  const span = e.refersTo.end - e.refersTo.start;
  const text = typeof e.value === "string" ? e.value : form === "tag" && typeof e.value === "number" ? String(e.value) : "";
  return {
    form,
    key: form === "session" ? (SESSIONS.find((s) => s.kind === e.kind)?.key ?? "strength") : form === "symptom" || form === "tag" ? nameOfKey(e.key).toLowerCase() : e.key,
    amount: typeof e.value === "number" && form !== "tag" ? e.value : null,
    text,
    note: e.note ?? "",
    when: "at",
    ...localFields(e.refersTo.start, zone),
    minutes: lasts(form) && span > MOMENT ? String(Math.round(span / 60)) : "",
    editing: e.id,
  };
}

// ───────────────────────────────────────────────────────────── written down later

// Whether an entry was written down at the time is the core's rule (`logTiming`, PLAN.md 23.1), shared with the store and the engine.

/** A short time span in words: "3 hours", "2 days". */
function spanWords(seconds: number): string {
  const s = Math.abs(seconds);
  if (s < 36 * 3600) {
    const h = Math.max(1, Math.round(s / 3600));
    return `${h} ${h === 1 ? "hour" : "hours"}`;
  }
  const days = Math.round(s / 86400);
  return `${days} ${days === 1 ? "day" : "days"}`;
}

export interface TimingWords {
  label: string;
  tip: string;
}

/** The mark an entry carries when it was not written down at the time, or null. */
export function timingWords(e: Pick<LogEntry, "recordedAt" | "refersTo">): TimingWords | null {
  const timing = logTiming(e);
  if (timing === "later") return { label: "Written later", tip: `Written down ${spanWords(e.recordedAt - e.refersTo.end)} after the time it is about, so it rests on memory.` };
  if (timing === "ahead") return { label: "Written ahead", tip: `Written down ${spanWords(e.refersTo.start - e.recordedAt)} before it happened.` };
  return null;
}

/** The same mark for a form that has not been saved yet, so the person sees it before saving. */
export function draftTimingNote(d: Draft, now: number, zone: string): string | null {
  const start = draftTime(d, now, zone);
  if (start === null || d.editing) return null;
  const minutes = lasts(d.form) ? minutesOf(d) : null;
  const end = minutes ? start + Math.round(minutes * 60) : start;
  const timing = logTiming({ recordedAt: now, refersTo: { start, end } });
  if (timing === "later") return "This is about a time more than 2 hours ago, so it will be marked “Written later”.";
  if (timing === "ahead") return "This has not happened yet, so it will be marked “Written ahead”.";
  return null;
}

// ───────────────────────────────────────────────────────────── an entry in words

const LANE_WORDS: Record<LogEntry["lane"], string | null> = { app: null, shortcut: "From a Shortcut", inbox: "From the inbox", csv: "From a CSV file" };

/** Where an entry came from, when that was not this app. */
export function laneWords(lane: LogEntry["lane"]): string | null {
  return LANE_WORDS[lane] ?? null;
}

function plainNumber(v: number): string {
  return formatNumber(v, Number.isInteger(v) ? 0 : 1);
}

const outOf = (v: number) => `${plainNumber(v)} of ${RATING_MAX}`;

export interface EntryWords {
  /** What kind of thing it is: "Energy", "Headache", "Note". */
  title: string;
  /** What was recorded, as saved: "6 of 10", "Large", the note's own words. Empty when there is nothing to add. */
  value: string;
  /** The value is the person's own sentence and reads as prose, not as a figure. */
  prose: boolean;
}

/** An entry as a title and a value. `regionName` gives a body region's name for a soreness pin. */
export function entryWords(e: LogEntry, regionName?: (id: string) => string | undefined): EntryWords {
  const v = e.value;
  const text = typeof v === "string" ? v : "";
  switch (e.kind) {
    case "rating":
      return { title: scaleOf(e.key)?.label ?? nameOfKey(e.key), value: typeof v === "number" ? outOf(v) : text, prose: false };
    case "symptom":
      return { title: nameOfKey(e.key), value: typeof v === "number" ? outOf(v) : text, prose: false };
    case "tag":
      return { title: nameOfKey(e.key), value: typeof v === "number" ? plainNumber(v) : text, prose: false };
    case "meal": {
      const size = MEAL_SIZES.find((s) => s.value === v);
      return { title: "Meal", value: size ? size.label : text, prose: !size && !!text };
    }
    case "strength":
    case "climb":
    case "study": {
      const s = SESSIONS.find((x) => x.kind === e.kind);
      return { title: e.kind === "climb" ? nameOfKey(e.key) : `${s?.label ?? nameOfKey(e.key)} session`, value: typeof v === "number" ? plainNumber(v) : text, prose: true };
    }
    case "note":
      return { title: "Note", value: text, prose: true };
    case "life_event":
      return { title: "Event", value: text, prose: true };
    case "soreness": {
      const where = e.pin ? regionName?.(e.pin.region) : undefined;
      const strength = e.pin ? outOf(e.pin.intensity) : typeof v === "number" ? outOf(v) : "";
      // At 0 there is no soreness to describe, so the kind of soreness is left out.
      return { title: where ? `Soreness, ${where.toLowerCase()}` : "Soreness", value: [strength, e.pin && e.pin.intensity > 0 ? e.pin.type : ""].filter(Boolean).join(" · "), prose: false };
    }
    // A dose is listed, named and changed on the Medications screen, and the Log's lists leave doses out (NOTES U73).
    // These words are for a dose that reaches a list of entries all the same: what happened and how many, as it was saved.
    case "dose": {
      const amount = e.dose?.status !== "skipped" && typeof v === "number" && v > 0 ? [plainNumber(v), e.dose?.unit ?? ""].filter(Boolean).join(" ") : "";
      return { title: "Dose of a medicine", value: [e.dose?.status === "skipped" ? "Skipped" : "Taken", amount].filter(Boolean).join(" · "), prose: false };
    }
  }
}

/** A span this short is a moment: an entry about one instant, however the lane that sent it padded it. */
const MOMENT = 60;

export interface EntryTime {
  /** "3:02 pm", "1:00 pm–5:00 pm", or both days when the span crosses midnight. */
  at: string;
  /** How long it lasted, "4h", or null for a moment. */
  lasted: string | null;
}

/** When an entry is about, for a row under its day. */
export function entryTimeParts(e: Pick<LogEntry, "refersTo">, zone: string): EntryTime {
  const { start, end } = e.refersTo;
  const clock = (t: number) => {
    const l = utcToLocal(zone, t);
    return formatClock(l.hour * 60 + l.minute);
  };
  if (end - start <= MOMENT) return { at: clock(start), lasted: null };
  const lasted = formatDuration((end - start) / 60, { short: true });
  if (localDayOf(zone, start) !== localDayOf(zone, end)) return { at: formatRange(e.refersTo, zone), lasted };
  return { at: `${clock(start)}${NDASH}${clock(end)}`, lasted };
}

/** The same as one phrase: "3:02 pm", "1:00 pm–5:00 pm (4h)". */
export function entryTime(e: Pick<LogEntry, "refersTo">, zone: string): string {
  const t = entryTimeParts(e, zone);
  return t.lasted ? `${t.at} (${t.lasted})` : t.at;
}

/** One line for screen readers and the saved message: "Energy, 6 of 10, 3:02 pm". */
export function entryLine(e: LogEntry, zone: string, regionName?: (id: string) => string | undefined): string {
  const w = entryWords(e, regionName);
  return [w.title, w.value, entryTime(e, zone)].filter(Boolean).join(", ");
}

/** The same line with the day it is about, for a place that is not under a day's heading: "Energy, 6 of 10, Sun 29 Nov, 3:02 pm". */
export function entryLineDated(e: LogEntry, zone: string, regionName?: (id: string) => string | undefined): string {
  const w = entryWords(e, regionName);
  const { start, end } = e.refersTo;
  // A time that crosses midnight already names both of its days.
  const oneDay = end - start <= MOMENT || localDayOf(zone, start) === localDayOf(zone, end);
  return [w.title, w.value, oneDay ? formatDay(isoDate(localDayOf(zone, start))) : null, entryTime(e, zone)].filter(Boolean).join(", ");
}

// ───────────────────────────────────────────────────────────── the journal

export type FilterId = "all" | "rating" | "symptom" | "tag" | "meal" | "session" | "note";

export const FILTERS: { id: FilterId; label: string; kinds: LogKind[] | null }[] = [
  { id: "all", label: "Everything", kinds: null },
  { id: "rating", label: "Check-ins", kinds: ["rating"] },
  { id: "symptom", label: "Symptoms", kinds: ["symptom", "soreness"] },
  { id: "tag", label: "Tags", kinds: ["tag"] },
  { id: "meal", label: "Meals", kinds: ["meal"] },
  { id: "session", label: "Sessions", kinds: ["strength", "climb", "study"] },
  { id: "note", label: "Notes and events", kinds: ["note", "life_event"] },
];

export function filterEntries(entries: LogEntry[], id: FilterId): LogEntry[] {
  const kinds = FILTERS.find((f) => f.id === id)?.kinds;
  return kinds ? entries.filter((e) => kinds.includes(e.kind)) : entries;
}

/** How many entries each filter would show. */
export function filterCounts(entries: LogEntry[]): Record<FilterId, number> {
  const out = {} as Record<FilterId, number>;
  for (const f of FILTERS) out[f.id] = f.kinds ? entries.filter((e) => f.kinds!.includes(e.kind)).length : entries.length;
  return out;
}

export interface JournalDay {
  date: IsoDate;
  entries: LogEntry[];
}

/** Entries under the local day they are about, newest day first and newest entry first within a day. */
export function journalDays(entries: LogEntry[], zone: string): JournalDay[] {
  const byDay = new Map<number, LogEntry[]>();
  for (const e of entries) {
    const day = localDayOf(zone, e.refersTo.start);
    const list = byDay.get(day);
    if (list) list.push(e);
    else byDay.set(day, [e]);
  }
  return [...byDay.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([day, list]) => ({
      date: isoDate(day),
      entries: list.sort((a, b) => b.refersTo.start - a.refersTo.start || b.recordedAt - a.recordedAt || (a.id < b.id ? 1 : -1)),
    }));
}

/** How many days back "Recent" reaches, today included. */
export const RECENT_DAYS = 14;

/** The last `RECENT_DAYS` local days up to the end of today. */
export function recentRange(now: number, zone: string): TimeRange {
  const today = localDayOf(zone, now);
  return { start: dayStartUtc(zone, today - (RECENT_DAYS - 1)), end: dayStartUtc(zone, today + 1) };
}

/** Whether an instant falls in a range, for saying where a saved entry went. */
export function inRange(t: number, r: TimeRange): boolean {
  return t >= r.start && t < r.end;
}

/** Names already used in the vault for one kind of entry, most used first, then the ideas offered to everyone. */
export function knownNames(entries: LogEntry[], kind: "symptom" | "tag", ideas: string[]): string[] {
  const count = new Map<string, number>();
  for (const e of entries) if (e.kind === kind && e.key) count.set(e.key, (count.get(e.key) ?? 0) + 1);
  const used = [...count.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([k]) => k);
  return [...new Set([...used, ...ideas])].slice(0, 12).map((k) => nameOfKey(k).toLowerCase());
}

/** What each earlier version of an entry said, oldest first, for the history under a changed entry. */
export function versionLines(versions: LogEntry[], zone: string, regionName?: (id: string) => string | undefined): { version: number; line: string; note: string }[] {
  return versions.map((v) => ({ version: v.version, line: entryLine(v, zone, regionName), note: v.note ?? "" }));
}
