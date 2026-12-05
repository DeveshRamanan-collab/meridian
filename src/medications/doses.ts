/**
 * Counting doses once, and adherence against a schedule (NOTES Rx3, Rx4). Pure: doses and
 * medicines in, doses and day counts out; shared by the real core and the mock.
 */
import { MATCH_MINUTES, SLOT_MINUTES, type DayAdherence, type Dose, type Medication, type MedicationId } from "../contracts/medications";
import type { LogEntry, UtcSeconds } from "../contracts/types";
import { dayStartUtc, isoDate, localDayOf, localToUtc, civilFromDays, parseIsoDate, weekdayOf } from "../util/tz";

/** A dose read from Health in an export. `ref` is stable across exports (the record's identity). */
export interface HealthDose {
  ref: string;
  healthName: string;
  at: UtcSeconds;
  status: "taken" | "skipped";
  amount?: number;
  unit?: string;
}

/** How a Health medicine name is compared with a linked one: case, spacing and accents ignored. */
export function sameHealthName(a: string, b: string): boolean {
  const fold = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  return fold(a) === fold(b);
}

/** A dose you entered, as `Dose` before pairing. */
function entered(e: LogEntry): Dose {
  const d: Dose = { id: e.id, medication: e.key, at: e.refersTo.start, status: e.dose!.status, sources: ["meridian"], logId: e.id };
  if (typeof e.value === "number") d.amount = e.value;
  if (e.dose!.unit !== undefined) d.unit = e.dose!.unit;
  if (e.note !== undefined) d.note = e.note;
  return d;
}

/**
 * Every dose counted once. Each Health dose is matched to a medicine by its linked name. Then,
 * per medicine and status, a Health dose and an entered dose at most `MATCH_MINUTES` apart are
 * paired, closest pairs first (ties: the earlier Health dose, then the earlier entered dose), and
 * each record joins at most one pair. A pair is one dose with Health's time and amount, both
 * sources and the entered note; anything unpaired counts on its own. Oldest first.
 */
export function countDoses(enteredDoses: LogEntry[], health: HealthDose[], medications: Medication[]): Dose[] {
  const linked = medications.filter((m) => m.healthName !== undefined);
  const medOf = (name: string): MedicationId | null => linked.find((m) => sameHealthName(m.healthName!, name))?.id ?? null;
  const mine = enteredDoses.filter((e) => e.kind === "dose" && !e.withdrawn && e.dose).map(entered);
  const theirs = health.map((h) => ({ h, medication: medOf(h.healthName) }));
  const pairs: { gap: number; hi: number; ei: number }[] = [];
  theirs.forEach(({ h, medication }, hi) => {
    if (medication === null) return;
    mine.forEach((e, ei) => {
      if (e.medication !== medication || e.status !== h.status) return;
      const gap = Math.abs(h.at - e.at);
      if (gap <= MATCH_MINUTES * 60) pairs.push({ gap, hi, ei });
    });
  });
  pairs.sort((a, b) => a.gap - b.gap || theirs[a.hi]!.h.at - theirs[b.hi]!.h.at || mine[a.ei]!.at - mine[b.ei]!.at || a.hi - b.hi || a.ei - b.ei);
  const usedH = new Set<number>();
  const usedE = new Set<number>();
  const out: Dose[] = [];
  for (const p of pairs) {
    if (usedH.has(p.hi) || usedE.has(p.ei)) continue;
    usedH.add(p.hi);
    usedE.add(p.ei);
    const { h, medication } = theirs[p.hi]!;
    const e = mine[p.ei]!;
    const d: Dose = { id: e.id, medication, healthName: h.healthName, at: h.at, status: h.status, sources: ["meridian", "health"], logId: e.id, healthRef: h.ref, apartMinutes: Math.round(p.gap / 60) };
    const amount = h.amount ?? e.amount;
    const unit = h.amount !== undefined ? h.unit : e.unit;
    if (amount !== undefined) d.amount = amount;
    if (unit !== undefined) d.unit = unit;
    if (e.note !== undefined) d.note = e.note;
    out.push(d);
  }
  mine.forEach((e, ei) => {
    if (!usedE.has(ei)) out.push(e);
  });
  theirs.forEach(({ h, medication }, hi) => {
    if (usedH.has(hi)) return;
    const d: Dose = { id: `health:${h.ref}`, medication, healthName: h.healthName, at: h.at, status: h.status, sources: ["health"], healthRef: h.ref };
    if (h.amount !== undefined) d.amount = h.amount;
    if (h.unit !== undefined) d.unit = h.unit;
    out.push(d);
  });
  return out.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The version of a medicine in force at `t`: the newest recorded at or before it, else the first. */
function versionAt(versions: (Medication & { recordedAt: UtcSeconds })[], t: UtcSeconds): (Medication & { recordedAt: UtcSeconds }) | undefined {
  let v = versions[0];
  for (const x of versions) if (x.recordedAt <= t) v = x;
  return v;
}

/**
 * Day-by-day adherence for one medicine from `from` to `to` (day numbers in `zone`). Each day's
 * scheduled times come from the version of the medicine in force at that day's start (none before
 * `since`, none while archived). Taken doses are matched to scheduled times first, then skipped
 * doses to the times left, closest first, within `SLOT_MINUTES`, each dose to one time; a time
 * with nothing near it is missed once it is more than `SLOT_MINUTES` past, else upcoming. Taken
 * doses left over count as unscheduled on their own day.
 */
export function adherenceDays(versions: (Medication & { recordedAt: UtcSeconds })[], doses: Dose[], from: number, to: number, zone: string, now: UtcSeconds): DayAdherence[] {
  const slots: { at: number; day: number }[] = [];
  const since = versions.length ? parseIsoDate(versions[0]!.since) : Infinity;
  for (let day = from; day <= to; day++) {
    if (day < since) continue;
    const v = versionAt(versions, dayStartUtc(zone, day));
    if (!v || v.archived || !v.schedule) continue;
    if (v.schedule.weekdays && !v.schedule.weekdays.includes(weekdayOf(day) + 1)) continue;
    const c = civilFromDays(day);
    for (const t of v.schedule.times) {
      const [h, m] = t.split(":").map(Number) as [number, number];
      slots.push({ at: localToUtc(zone, c.year, c.month, c.day, h, m), day });
    }
  }
  const window = SLOT_MINUTES * 60;
  const lo = dayStartUtc(zone, from) - window;
  const hi = dayStartUtc(zone, to + 1) + window;
  const near = doses.filter((d) => d.at >= lo && d.at < hi);
  const slotState = new Array<"taken" | "skipped" | null>(slots.length).fill(null);
  const usedDose = new Set<number>();
  for (const status of ["taken", "skipped"] as const) {
    const pairs: { gap: number; si: number; di: number }[] = [];
    slots.forEach((s, si) => {
      if (slotState[si]) return;
      near.forEach((d, di) => {
        if (d.status !== status || usedDose.has(di)) return;
        const gap = Math.abs(d.at - s.at);
        if (gap <= window) pairs.push({ gap, si, di });
      });
    });
    pairs.sort((a, b) => a.gap - b.gap || slots[a.si]!.at - slots[b.si]!.at || near[a.di]!.at - near[b.di]!.at);
    for (const p of pairs) {
      if (slotState[p.si] || usedDose.has(p.di)) continue;
      slotState[p.si] = status;
      usedDose.add(p.di);
    }
  }
  const days = new Map<number, DayAdherence>();
  for (let day = from; day <= to; day++) days.set(day, { date: isoDate(day), scheduled: 0, taken: 0, skipped: 0, missed: 0, upcoming: 0, unscheduled: 0 });
  slots.forEach((s, si) => {
    const row = days.get(s.day)!;
    row.scheduled++;
    const st = slotState[si];
    if (st === "taken") row.taken++;
    else if (st === "skipped") row.skipped++;
    else if (s.at + window < now) row.missed++;
    else row.upcoming++;
  });
  near.forEach((d, di) => {
    if (usedDose.has(di) || d.status !== "taken") return;
    const row = days.get(localDayOf(zone, d.at));
    if (row) row.unscheduled++;
  });
  return [...days.values()];
}

/** One plain sentence about the days, numbers only from them; no advice. */
export function adherenceSentence(name: string, days: DayAdherence[]): string {
  const sum = (k: keyof Omit<DayAdherence, "date">) => days.reduce((s, d) => s + d[k], 0);
  const n = days.length;
  const span = `${n} ${n === 1 ? "day" : "days"}`;
  const scheduled = sum("scheduled");
  const taken = sum("taken");
  const extra = sum("unscheduled");
  const doseWord = (k: number) => `${k} ${k === 1 ? "dose" : "doses"}`;
  if (!scheduled) return `${name} has no scheduled times in these ${span}; ${doseWord(taken + extra)} ${taken + extra === 1 ? "was" : "were"} recorded as taken.`;
  const parts = [`${taken} of ${scheduled} scheduled ${scheduled === 1 ? "dose was" : "doses were"} recorded as taken`];
  const skipped = sum("skipped");
  const missed = sum("missed");
  const upcoming = sum("upcoming");
  if (skipped) parts.push(`${skipped} skipped`);
  if (missed) parts.push(`${missed} with nothing recorded`);
  if (upcoming) parts.push(`${upcoming} still to come`);
  const list = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `Over these ${span} of ${name}, ${list}${extra ? `, plus ${doseWord(extra)} at other times` : ""}.`;
}
