/**
 * The Medications screen's rules: what the core says about medicines and doses, turned into
 * the words and marks the screen draws. No DOM, so every rule is tested directly.
 *
 * Nothing is counted here. A day's counts, a medicine's totals and which dose filled which
 * scheduled time are the core's (`contracts/medications.ts`); these rules only choose words
 * for them and put rows in order.
 */
import type { IsoDate, LogEntry, TimeRange, UtcSeconds } from "@/contracts";
import { SLOT_MINUTES, type DayDoses, type Dose, type DoseCounts, type DoseDays, type HealthMedication, type Medication, type MedicationForm, type MedicationSchedule, type NewDose, type NewMedication } from "@/contracts/medications";
import { formatClock, formatDay, formatInt, formatWeekday } from "@/ui/format";
import { civilFromDays, dayStartUtc, isoDate, localDayOf, localToUtc, parseIsoDate, utcToLocal } from "@/util/tz";
import type { DoseForm, MedForm } from "./meds-state";
import type { DayModel, DayRow, DoseSource, HealthModel, HistoryCell, HistoryDay, HistoryModel, HistoryRow, MedLine, SlotStatus } from "./model";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** The forms a medicine can have, in the order the form offers them. */
export const FORMS: { id: MedicationForm; label: string }[] = [
  { id: "tablet", label: "Tablet" },
  { id: "capsule", label: "Capsule" },
  { id: "liquid", label: "Liquid" },
  { id: "inhaler", label: "Inhaler" },
  { id: "drops", label: "Drops" },
  { id: "injection", label: "Injection" },
  { id: "cream", label: "Cream" },
  { id: "other", label: "Other" },
];

/** One of a form, and several: what a count of it is a count of. A liquid is counted in millilitres. */
const UNITS: Record<MedicationForm, [string, string]> = {
  tablet: ["tablet", "tablets"],
  capsule: ["capsule", "capsules"],
  liquid: ["ml", "ml"],
  inhaler: ["puff", "puffs"],
  drops: ["drop", "drops"],
  injection: ["injection", "injections"],
  cream: ["application", "applications"],
  other: ["dose", "doses"],
};

/** "a", "a and b", "a, b and c". */
export function listWords(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** The word after a count of this medicine: "tablet", "puffs", "ml"; "dose" when it has no form. */
export function unitWord(form: MedicationForm | undefined, amount = 1): string {
  const [one, many] = UNITS[form ?? "other"];
  return amount === 1 ? one : many;
}

/** A dose's amount in words, "2 puffs", or nothing when no amount was given. A unit written on the dose replaces the form's word. */
export function amountWords(amount: number | undefined, unit: string | undefined, form: MedicationForm | undefined): string {
  if (amount === undefined || !Number.isFinite(amount) || amount <= 0) return "";
  const n = Number.isInteger(amount) ? formatInt(amount) : String(Math.round(amount * 100) / 100);
  return `${n} ${unit?.trim() || unitWord(form, amount)}`;
}

/** Strength and form as written: "10 mg · tablet". "Other" is not a form worth saying. */
export function detailWords(m: Pick<Medication, "strength" | "form">): string {
  const form = m.form && m.form !== "other" ? m.form : "";
  return [m.strength?.trim() ?? "", form].filter(Boolean).join(" · ");
}

/** "08:00" as minutes since midnight, or null when it is not a clock time. */
export function clockMinutes(time: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!m) return null;
  const [h, mi] = [Number(m[1]), Number(m[2])];
  return h > 23 || mi > 59 ? null : h * 60 + mi;
}

function clock(t: UtcSeconds, zone: string): string {
  const l = utcToLocal(zone, t);
  return formatClock(l.hour * 60 + l.minute);
}

/** The days a schedule applies on, in words: "Every day", "Weekdays", "Weekends", "Mon, Wed and Fri". */
function dayWords(weekdays: readonly number[] | undefined): string {
  const days = [...new Set(weekdays ?? [])].filter((d) => d >= 1 && d <= 7).sort((a, b) => a - b);
  if (!days.length || days.length === 7) return "Every day";
  if (days.join() === "1,2,3,4,5") return "Weekdays";
  if (days.join() === "6,7") return "Weekends";
  return listWords(days.map((d) => WEEKDAYS[d - 1]!));
}

/** "Every day at 8:00 am and 8:00 pm", "Mon, Wed and Fri at 8:00 am", or "As needed" for a medicine with no schedule. */
export function scheduleWords(schedule: MedicationSchedule | undefined): string {
  if (!schedule?.times.length) return "As needed";
  const times = schedule.times.map((t) => formatClock(clockMinutes(t)));
  return `${dayWords(schedule.weekdays)} at ${listWords(times)}`;
}

/** One medicine as the list shows it. An archived medicine says what its schedule was. */
export function medLine(m: Medication): MedLine {
  const words = scheduleWords(m.schedule);
  const names = m.healthNames ?? [];
  return {
    id: m.id,
    name: m.name,
    detail: detailWords(m),
    unit: unitWord(m.form),
    schedule: m.archived ? `Was ${words[0]!.toLowerCase()}${words.slice(1)}` : words,
    asNeeded: !m.schedule?.times.length,
    health: names.length ? `In Apple Health as ${listWords(names.map((n) => `“${n}”`))}` : null,
    active: !m.archived,
  };
}

/** Where a dose is recorded. */
export function sourceOf(dose: Pick<Dose, "sources">): DoseSource {
  const here = dose.sources.includes("meridian");
  const health = dose.sources.includes("health");
  return here && health ? "both" : health ? "health" : "app";
}

const plural = (n: number, one: string, many: string) => `${formatInt(n)} ${n === 1 ? one : many}`;

/** A day's counts as short labels, only the kinds that happened, in the order the day is read. */
export function dayStats(c: DoseCounts): DayModel["stats"] {
  const out: DayModel["stats"] = [];
  if (c.taken) out.push({ kind: "taken", words: `${formatInt(c.taken)} taken` });
  if (c.skipped) out.push({ kind: "skipped", words: `${formatInt(c.skipped)} skipped` });
  if (c.notLogged) out.push({ kind: "not_logged", words: `${formatInt(c.notLogged)} not logged` });
  if (c.upcoming) out.push({ kind: "upcoming", words: `${formatInt(c.upcoming)} to come` });
  if (c.unscheduled) out.push({ kind: "extra", words: `${formatInt(c.unscheduled)} outside a schedule` });
  return out;
}

/** What a paired dose's two records say when they disagree. Taken wins, so the row shows taken. */
export const CONFLICT_WORDS = "One record says taken and the other says skipped. It is shown as taken.";

/**
 * What the two buttons of an open scheduled time do. "Taken" records the dose at this moment
 * while the scheduled time is near (within the window in which the core lets a dose fill it),
 * and at the scheduled time once that is well past: the person is then saying it was taken as
 * planned, and can give another time. A time still far off has no "Taken" yet. "Skipped" is
 * recorded at the scheduled time, so it waits until that time has come.
 */
export function slotActions(status: SlotStatus, at: UtcSeconds, now: UtcSeconds): Pick<DayRow, "take" | "skip"> {
  if (status !== "upcoming" && status !== "not_logged") return { take: null, skip: false };
  const window = SLOT_MINUTES * 60;
  return { take: now < at - window ? null : now <= at + window ? "now" : "due", skip: at <= now + 300 };
}

export interface DayInput {
  date: IsoDate;
  /** The core's slots and counts for this day, every medicine. */
  day: DayDoses;
  /** Every dose of this day, counted once. */
  doses: Dose[];
  medicines: Medication[];
  now: UtcSeconds;
  zone: string;
}

/** The day card: every scheduled time and what became of it, and every dose outside a schedule, in time order. */
export function dayModel(input: DayInput): DayModel {
  const { date, day, doses, medicines, now, zone } = input;
  const byId = new Map(medicines.map((m) => [m.id, m]));
  const doseById = new Map(doses.map((d) => [d.id, d]));
  const today = isoDate(localDayOf(zone, now)) as IsoDate;
  const filled = new Set<string>();
  const timed: { at: UtcSeconds; row: DayRow }[] = [];

  for (const s of day.slots) {
    const m = byId.get(s.medication);
    if (!m) continue;
    const dose = s.doseId ? doseById.get(s.doseId) : undefined;
    if (s.doseId) filled.add(s.doseId);
    const due = formatClock(clockMinutes(s.time));
    const words = s.status === "taken" ? (dose ? `Taken ${clock(dose.at, zone)}` : "Taken") : s.status === "skipped" ? "Skipped" : s.status === "not_logged" ? "Not logged" : `Due ${due}`;
    timed.push({
      at: s.at,
      row: {
        key: `slot:${s.medication}:${s.time}`,
        medication: m.id,
        name: m.name,
        detail: detailWords(m),
        time: due,
        scheduled: true,
        status: s.status,
        words,
        source: dose ? sourceOf(dose) : null,
        note: dose?.conflict ? CONFLICT_WORDS : null,
        doseId: dose?.id ?? null,
        editable: !!dose?.logId,
        ...slotActions(s.status, s.at, now),
        at: s.at,
      },
    });
  }

  for (const d of doses) {
    if (filled.has(d.id)) continue;
    const m = d.medication ? byId.get(d.medication) : undefined;
    const amount = amountWords(d.amount, d.unit, m?.form);
    timed.push({
      at: d.at,
      row: {
        key: `dose:${d.id}`,
        medication: m?.id ?? "",
        name: m?.name ?? d.healthName ?? "A dose",
        detail: m ? detailWords(m) : "Not linked to a medicine here",
        time: clock(d.at, zone),
        scheduled: false,
        status: d.status,
        words: d.status === "taken" ? (amount ? `Taken, ${amount}` : "Taken") : "Skipped",
        source: sourceOf(d),
        note: d.conflict ? CONFLICT_WORDS : null,
        doseId: d.id,
        editable: !!d.logId,
        take: null,
        skip: false,
        at: null,
      },
    });
  }

  timed.sort((a, b) => a.at - b.at || a.row.name.localeCompare(b.row.name));
  const isToday = date === today;
  const n = parseIsoDate(date);
  const todayN = parseIsoDate(today);
  const after = timed.findIndex((t) => t.at > now);
  return {
    date,
    eyebrow: isToday ? "Today" : n === todayN - 1 ? "Yesterday" : formatWeekday(date, "long"),
    heading: formatDay(date, { year: civilFromDays(n).year !== civilFromDays(todayN).year }),
    stats: dayStats(day),
    isToday,
    nowBefore: isToday && timed.length ? (after === -1 ? timed.length : after) : null,
    nowWords: isToday ? `Now, ${clock(now, zone)}` : null,
    rows: timed.map((t) => t.row),
    asNeeded: medicines.filter((m) => !m.archived && !m.schedule?.times.length).map(medLine),
  };
}

/** The scheduled doses of a day that "Taken" can be pressed for at this moment, in time order: what the quick check-in offers. */
export function openDoses(input: DayInput): DayRow[] {
  return dayModel(input).rows.filter((r) => r.scheduled && r.take !== null);
}

/** The days the history grid shows: whole weeks, Monday to Sunday, ending with the week today is in. */
export function historyRange(today: IsoDate, weeks: number): { from: IsoDate; to: IsoDate } {
  const n = parseIsoDate(today);
  const monday = n - ((((n + 3) % 7) + 7) % 7);
  return { from: isoDate(monday - (weeks - 1) * 7) as IsoDate, to: isoDate(monday + 6) as IsoDate };
}

/** One medicine's totals over the days shown, as the short line under its name. */
export function totalWords(t: DoseCounts, scheduled: boolean): string {
  if (!scheduled || !t.scheduled) return t.unscheduled ? plural(t.unscheduled, "dose", "doses") : "No doses";
  const due = t.scheduled - t.upcoming;
  return `${formatInt(t.taken)} of ${formatInt(due)} taken`;
}

/** One day of one medicine in words, for a screen reader and the tooltip. */
export function cellWords(date: IsoDate, d: DoseCounts, future: boolean): string {
  const day = formatDay(date);
  if (future) return `${day}: still to come`;
  const parts: string[] = [];
  if (d.taken) parts.push(`${formatInt(d.taken)} taken`);
  if (d.skipped) parts.push(`${formatInt(d.skipped)} skipped`);
  if (d.notLogged) parts.push(`${formatInt(d.notLogged)} not logged`);
  if (d.upcoming) parts.push(`${formatInt(d.upcoming)} to come`);
  if (d.unscheduled) parts.push(`${plural(d.unscheduled, "dose", "doses")} outside a schedule`);
  return `${day}: ${parts.length ? parts.join(", ") : "nothing logged"}`;
}

/** Whether a medicine had anything in the days asked about: a scheduled time or a dose. */
function hadAny(t: DoseCounts): boolean {
  return t.scheduled > 0 || t.unscheduled > 0 || t.taken > 0 || t.skipped > 0;
}

/**
 * The history grid: one row for each medicine, one cell for each day, from the core's
 * day-by-day answer for that medicine. A medicine that is no longer taken keeps its row while
 * the days shown still hold a scheduled time or a dose of it, after the medicines in the list:
 * what was taken in those weeks is the record, whether or not it is still taken.
 */
export function historyModel(rows: { medication: Medication; days: DoseDays }[], today: IsoDate, weeks: number): HistoryModel {
  const { from, to } = historyRange(today, weeks);
  const first = parseIsoDate(from);
  const last = parseIsoDate(to);
  const todayN = parseIsoDate(today);
  const days: HistoryDay[] = [];
  for (let n = first; n <= last; n++) {
    const date = isoDate(n) as IsoDate;
    const c = civilFromDays(n);
    days.push({ date, letter: formatWeekday(date, "narrow"), day: c.day, month: n === first || c.day === 1 ? MONTHS[c.month - 1]! : null, today: n === todayN, weekStart: (n - first) % 7 === 0 });
  }
  const shown = [...rows.filter((r) => !r.medication.archived), ...rows.filter((r) => r.medication.archived && hadAny(r.days.totals))];
  const out: HistoryRow[] = shown.map(({ medication, days: answer }) => {
    const byDate = new Map(answer.days.map((d) => [d.date, d]));
    const scheduled = !!medication.schedule?.times.length;
    const cells: HistoryCell[] = days.map((d) => {
      const future = parseIsoDate(d.date) > todayN;
      const got = byDate.get(d.date);
      if (!got || future) return { date: d.date, marks: [], extra: 0, label: cellWords(d.date, { scheduled: 0, taken: 0, skipped: 0, notLogged: 0, upcoming: 0, unscheduled: 0 }, future), today: d.today, future };
      return { date: d.date, marks: got.slots.map((s) => s.status as SlotStatus), extra: got.unscheduled, label: cellWords(d.date, got, false), today: d.today, future: false };
    });
    return { medication: medication.id, name: medication.name, total: totalWords(answer.totals, scheduled), summary: answer.summary, stopped: !!medication.archived, cells };
  });
  return { heading: `The last ${weeks} weeks`, days, rows: out };
}

/** What Apple Health gave: one sentence, and the names no medicine here is linked to. */
export function healthModel(names: HealthMedication[]): HealthModel {
  if (!names.length) {
    return { sentence: "The newest export held no medication records. Doses you log here are the whole record.", unlinked: [], names: [] };
  }
  const linked = names.filter((h) => h.linkedTo !== null).length;
  const of = names.length === 1 ? "1 medication" : `${formatInt(names.length)} medications`;
  const link = linked === names.length ? (linked === 1 ? "It is linked to a medicine here." : "All are linked to a medicine here.") : linked === 0 ? (names.length === 1 ? "It is not linked to a medicine here yet." : "None is linked to a medicine here yet.") : `${formatInt(linked)} ${linked === 1 ? "is" : "are"} linked to a medicine here.`;
  const words = (h: HealthMedication) => `${plural(h.doses, "dose", "doses")}, ${h.first === h.last ? formatDay(h.first, { weekday: false }) : `${formatDay(h.first, { weekday: false })} to ${formatDay(h.last, { weekday: false })}`}`;
  return {
    sentence: `The newest export held doses of ${of}. ${link}`,
    unlinked: names.filter((h) => h.linkedTo === null).map((h) => ({ name: h.healthName, words: words(h) })),
    names: names.map((h) => ({ name: h.healthName, words: words(h), linkedTo: h.linkedTo })),
  };
}

// ───────────────────────────────────────────────────────────── the dose form

/** The local day and clock time of an instant, as the form's two fields hold them. */
export function fieldsOf(t: UtcSeconds, zone: string): { date: string; time: string } {
  const l = utcToLocal(zone, t);
  const two = (n: number) => String(n).padStart(2, "0");
  return { date: `${l.year}-${two(l.month)}-${two(l.day)}`, time: `${two(l.hour)}:${two(l.minute)}` };
}

/** An empty dose form for a medicine, at a time (now, or a scheduled time that is being filled). */
export function newDoseForm(medication: string, at: UtcSeconds, zone: string, status: "taken" | "skipped" = "taken"): DoseForm {
  return { editing: null, medication, status, ...fieldsOf(at, zone), amount: "", note: "" };
}

/** The form filled from a dose that was entered here, to change it. */
export function doseFormOf(dose: Dose, zone: string): DoseForm | null {
  if (!dose.logId || !dose.medication) return null;
  return { editing: dose.logId, medication: dose.medication, status: dose.status, ...fieldsOf(dose.at, zone), amount: dose.amount === undefined ? "" : String(dose.amount), note: dose.note ?? "" };
}

function instantOf(f: Pick<DoseForm, "date" | "time">, zone: string): UtcSeconds | null {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(f.date);
  const minutes = clockMinutes(f.time);
  if (!day || minutes === null) return null;
  const [y, mo, d] = [Number(day[1]), Number(day[2]), Number(day[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return localToUtc(zone, y, mo, d, Math.floor(minutes / 60), minutes % 60);
}

/** An amount as typed: a number above zero, undefined when the field is empty, NaN when it is not a number. */
function amountOf(text: string): number | undefined {
  const t = text.trim().replace(",", ".");
  if (!t) return undefined;
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
}

export type Asked<T> = { ok: true; ask: T } | { ok: false; problem: string };

/** What the core is asked to record for a new dose, or why the form cannot be saved yet. */
export function doseRequest(f: DoseForm, medicines: readonly Medication[], zone: string, now: UtcSeconds): Asked<NewDose> {
  const m = medicines.find((x) => x.id === f.medication);
  if (!m) return { ok: false, problem: "Choose which medicine the dose is of." };
  const at = instantOf(f, zone);
  if (at === null) return { ok: false, problem: "Give the day and the time of the dose." };
  if (at > now + 300) return { ok: false, problem: "That time has not come yet. A dose is logged once it has been taken or skipped." };
  const amount = f.status === "taken" ? amountOf(f.amount) : undefined;
  if (amount !== undefined && !(amount > 0)) return { ok: false, problem: "How many is a number above zero, or leave it empty." };
  const ask: NewDose = { medication: m.id, at, status: f.status };
  if (amount !== undefined) ask.amount = amount;
  if (m.form === "liquid" && amount !== undefined) ask.unit = "ml";
  if (f.note.trim()) ask.note = f.note.trim();
  return { ok: true, ask };
}

/** The change to a dose that was entered here, as a change to its log entry. */
export function doseEdit(f: DoseForm, medicines: readonly Medication[], zone: string, now: UtcSeconds): Asked<Partial<Pick<LogEntry, "key" | "value" | "refersTo" | "note" | "dose">>> {
  const asked = doseRequest(f, medicines, zone, now);
  if (!asked.ok) return asked;
  const d = asked.ask;
  const refersTo: TimeRange = { start: d.at, end: d.at };
  return { ok: true, ask: { key: d.medication, value: d.amount ?? null, refersTo, note: d.note ?? "", dose: { status: d.status, ...(d.unit ? { unit: d.unit } : {}) } } };
}

/** The sentence that asks before a second dose is written close to one already logged. */
export function nearWords(near: Dose, medicines: readonly Medication[], zone: string): string {
  const name = medicines.find((m) => m.id === near.medication)?.name ?? "this medicine";
  return `A dose of ${name} is already logged at ${clock(near.at, zone)}, ${near.status}. Is this a second dose?`;
}

// ───────────────────────────────────────────────────────────── the medicine form

export function newMedForm(healthName?: string): MedForm {
  return { editing: null, name: healthName ?? "", strength: "", form: "", asNeeded: false, times: ["08:00"], weekdays: [true, true, true, true, true, true, true], healthNames: healthName ? [healthName] : [] };
}

export function medFormOf(m: Medication): MedForm {
  const days = m.schedule?.weekdays;
  return {
    editing: m.id,
    name: m.name,
    strength: m.strength ?? "",
    form: m.form ?? "",
    asNeeded: !m.schedule?.times.length,
    times: m.schedule?.times.length ? [...m.schedule.times] : ["08:00"],
    weekdays: [1, 2, 3, 4, 5, 6, 7].map((d) => !days?.length || days.includes(d)),
    healthNames: [...(m.healthNames ?? [])],
  };
}

/** What the core is asked to keep for a medicine, or why the form cannot be saved yet. For a change, a cleared field is sent as null. */
export function medRequest(f: MedForm): Asked<NewMedication & { clear: ("strength" | "form" | "schedule" | "healthNames")[] }> {
  const name = f.name.trim();
  if (!name) return { ok: false, problem: "Give the medicine a name." };
  const ask: NewMedication & { clear: ("strength" | "form" | "schedule" | "healthNames")[] } = { name, clear: [] };
  if (f.strength.trim()) ask.strength = f.strength.trim();
  else ask.clear.push("strength");
  if (f.form) ask.form = f.form as MedicationForm;
  else ask.clear.push("form");
  if (f.asNeeded) ask.clear.push("schedule");
  else {
    const minutes = f.times.map(clockMinutes);
    if (!minutes.length || minutes.some((m) => m === null)) return { ok: false, problem: "Give each time of day, or remove the empty one." };
    const times = [...new Set(f.times.map((t) => t.trim().padStart(5, "0")))].sort();
    if (times.length !== f.times.length) return { ok: false, problem: "Two of the times are the same. Give each time once." };
    const days = f.weekdays.flatMap((on, i) => (on ? [i + 1] : []));
    if (!days.length) return { ok: false, problem: "Choose at least one day." };
    ask.schedule = days.length === 7 ? { times } : { times, weekdays: days };
  }
  if (f.healthNames.length) ask.healthNames = [...f.healthNames];
  else ask.clear.push("healthNames");
  return { ok: true, ask };
}

/** The local day's range, for asking for that day's doses. */
export function dayRange(date: IsoDate, zone: string): TimeRange {
  const n = parseIsoDate(date);
  return { start: dayStartUtc(zone, n), end: dayStartUtc(zone, n + 1) };
}
