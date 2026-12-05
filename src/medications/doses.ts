/**
 * Counting doses once, and filling scheduled slots (NOTES Rx3, Rx4). Pure: doses, medicines and
 * hand pairings in; doses and day counts out. Shared by the real core and the mock.
 */
import { MATCH_MINUTES, SLOT_MINUTES, type DayDoses, type Dose, type DoseCounts, type DoseSlot, type Medication, type MedicationId } from "../contracts/medications";
import type { LogEntry, UtcSeconds } from "../contracts/types";
import { civilFromDays, dayStartUtc, isoDate, localDayOf, localToUtc, parseIsoDate, weekdayOf } from "../util/tz";

/** A dose read from Health in an export. `ref` is the record's identity, stable across exports. */
export interface HealthDose {
  ref: string;
  healthName: string;
  at: UtcSeconds;
  status: "taken" | "skipped";
  amount?: number;
  unit?: string;
}

/** A hand pairing choice, as stored; the last word on a pair stands. */
export interface PairChoice {
  action: "pair" | "unpair";
  logId: string;
  healthRef: string;
  recordedAt: UtcSeconds;
}

/** A stored medicine version: the medicine as it was from `recordedAt`. */
export type MedicationVersion = Medication & { recordedAt: UtcSeconds };

/** How Health medicine names are compared: case, spacing and accents ignored. */
export function foldName(s: string): string {
  return s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** The medicine linked to a Health name (an active one before an archived one), or null. */
export function linkedMedication(medications: Medication[], healthName: string): MedicationId | null {
  const f = foldName(healthName);
  const has = (m: Medication) => m.healthNames?.some((n) => foldName(n) === f) ?? false;
  return medications.find((m) => !m.archived && has(m))?.id ?? medications.find(has)?.id ?? null;
}

/** The hand pairs and the pairs kept apart, after every choice in order. */
export function pairState(choices: PairChoice[]): { forced: Map<string, string>; apart: Set<string> } {
  const forced = new Map<string, string>();
  const apart = new Set<string>();
  for (const c of choices) {
    const key = `${c.logId}|${c.healthRef}`;
    if (c.action === "pair") {
      for (const [l, h] of [...forced]) if (l === c.logId || h === c.healthRef) forced.delete(l);
      forced.set(c.logId, c.healthRef);
      apart.delete(key);
    } else {
      if (forced.get(c.logId) === c.healthRef) forced.delete(c.logId);
      apart.add(key);
    }
  }
  return { forced, apart };
}

function enteredDose(e: LogEntry): Dose {
  const d: Dose = { id: e.id, medication: e.key, at: e.refersTo.start, status: e.dose!.status, sources: ["meridian"], logId: e.id };
  if (typeof e.value === "number") d.amount = e.value;
  if (e.dose!.unit !== undefined) d.unit = e.dose!.unit;
  if (e.note !== undefined) d.note = e.note;
  return d;
}

function healthDose(h: HealthDose, medication: MedicationId | null): Dose {
  const d: Dose = { id: `health:${h.ref}`, medication, healthName: h.healthName, at: h.at, status: h.status, sources: ["health"], healthRef: h.ref };
  if (h.amount !== undefined) d.amount = h.amount;
  if (h.unit !== undefined) d.unit = h.unit;
  return d;
}

function pairedDose(e: Dose, h: HealthDose, medication: MedicationId | null, how: "auto" | "hand"): Dose {
  const d: Dose = {
    id: e.id,
    medication,
    healthName: h.healthName,
    at: e.at,
    healthAt: h.at,
    // Taken wins when the two disagree: a dose recorded as taken anywhere shows as taken (NOTES Rx3).
    status: e.status === "taken" || h.status === "taken" ? "taken" : "skipped",
    sources: ["meridian", "health"],
    logId: e.logId!,
    healthRef: h.ref,
    paired: how,
  };
  if (e.status !== h.status) d.conflict = true;
  // The amount you entered, else Health's; the unit goes with whichever amount is shown.
  if (e.amount !== undefined) {
    d.amount = e.amount;
    if (e.unit !== undefined) d.unit = e.unit;
  } else if (h.amount !== undefined) {
    d.amount = h.amount;
    if (h.unit !== undefined) d.unit = h.unit;
  }
  if (e.note !== undefined) d.note = e.note;
  return d;
}

/**
 * Every dose counted once. A Health dose belongs to the medicine one of whose Health names it
 * carries. Hand pairs come first. Then, per medicine, a Health dose and an entered dose at most
 * `MATCH_MINUTES` apart and not kept apart by hand are paired: pairs that agree on taken or
 * skipped before pairs that disagree, then closest first (ties: the earlier Health dose, then the
 * earlier entered dose); each record joins at most one pair. A pair is one dose at the entered
 * time with Health's time beside it; when the two disagree it is taken. Anything unpaired counts
 * on its own. Oldest first.
 */
export function countDoses(entries: LogEntry[], health: HealthDose[], medications: Medication[], choices: PairChoice[] = []): Dose[] {
  const mine = entries.filter((e) => e.kind === "dose" && !e.withdrawn && e.dose).map(enteredDose);
  const theirs = health.map((h) => ({ h, medication: linkedMedication(medications, h.healthName) }));
  const { forced, apart } = pairState(choices);
  const usedH = new Set<number>();
  const usedE = new Set<number>();
  const out: Dose[] = [];
  const hIndex = new Map(theirs.map((t, i) => [t.h.ref, i]));
  mine.forEach((e, ei) => {
    const ref = forced.get(e.id);
    const hi = ref === undefined ? undefined : hIndex.get(ref);
    if (hi === undefined || usedH.has(hi)) return;
    usedH.add(hi);
    usedE.add(ei);
    out.push(pairedDose(e, theirs[hi]!.h, e.medication, "hand"));
  });
  const pairs: { mismatch: number; gap: number; hi: number; ei: number }[] = [];
  theirs.forEach(({ h, medication }, hi) => {
    if (medication === null || usedH.has(hi)) return;
    mine.forEach((e, ei) => {
      if (usedE.has(ei) || e.medication !== medication || apart.has(`${e.id}|${h.ref}`)) return;
      const gap = Math.abs(h.at - e.at);
      if (gap <= MATCH_MINUTES * 60) pairs.push({ mismatch: e.status === h.status ? 0 : 1, gap, hi, ei });
    });
  });
  pairs.sort((a, b) => a.mismatch - b.mismatch || a.gap - b.gap || theirs[a.hi]!.h.at - theirs[b.hi]!.h.at || mine[a.ei]!.at - mine[b.ei]!.at || a.hi - b.hi || a.ei - b.ei);
  for (const p of pairs) {
    if (usedH.has(p.hi) || usedE.has(p.ei)) continue;
    usedH.add(p.hi);
    usedE.add(p.ei);
    out.push(pairedDose(mine[p.ei]!, theirs[p.hi]!.h, theirs[p.hi]!.medication, "auto"));
  }
  mine.forEach((e, ei) => {
    if (!usedE.has(ei)) out.push(e);
  });
  theirs.forEach(({ h, medication }, hi) => {
    if (!usedH.has(hi)) out.push(healthDose(h, medication));
  });
  return out.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The version in force at `t`: the newest recorded at or before it, else the first. */
function versionAt(versions: MedicationVersion[], t: UtcSeconds): MedicationVersion | undefined {
  let v = versions[0];
  for (const x of versions) if (x.recordedAt <= t) v = x;
  return v;
}

export interface Slot {
  medication: MedicationId;
  time: string;
  at: UtcSeconds;
  day: number;
  /** A time on the day the medicine was added, before it was added: it counts only if a dose fills it. */
  beforeAdded?: true;
}

/**
 * One medicine's scheduled slots from day `from` to `to` (day numbers in `zone`), by time
 * (NOTES Rx6). Each scheduled time belongs to the version in force at that moment, so a medicine
 * stopped or rescheduled during a day keeps only the times before the change: none while
 * archived, none without a schedule or on a weekday the schedule leaves out. The newest `since`
 * holds for the whole history, as it says when the medicine was first taken. When `since` is not
 * before the day the medicine was added, that day's times before the moment it was added are
 * marked `beforeAdded`: they count only when a dose fills them, so a medicine added in the
 * afternoon has no morning time "not logged", while a morning dose entered with it still fills
 * its time. An earlier `since` keeps every slot from that day on.
 */
export function slotsOf(versions: MedicationVersion[], from: number, to: number, zone: string): Slot[] {
  const out: Slot[] = [];
  const first = versions[0];
  const newest = versions[versions.length - 1];
  if (!first || !newest) return out;
  const sinceDay = parseIsoDate(newest.since);
  const opensAt = sinceDay < localDayOf(zone, first.createdAt) ? -Infinity : first.createdAt;
  for (let day = Math.max(from, sinceDay); day <= to; day++) {
    const start = dayStartUtc(zone, day);
    const end = dayStartUtc(zone, day + 1);
    const c = civilFromDays(day);
    const today: Slot[] = [];
    versions.forEach((v, i) => {
      // In force from its `recordedAt` (the first one also before it) until the next version.
      const next = versions[i + 1];
      if ((i > 0 && v.recordedAt >= end) || (next && next.recordedAt <= start)) return;
      if (v.archived || !v.schedule) return;
      if (v.schedule.weekdays && !v.schedule.weekdays.includes(weekdayOf(day) + 1)) return;
      for (const time of v.schedule.times) {
        const [h, m] = time.split(":").map(Number) as [number, number];
        const at = localToUtc(zone, c.year, c.month, c.day, h, m);
        if (versionAt(versions, at) !== v) continue;
        today.push(at < opensAt ? { medication: v.id, time, at, day, beforeAdded: true } : { medication: v.id, time, at, day });
      }
    });
    out.push(...today.sort((a, b) => a.at - b.at));
  }
  return out;
}

const zero = (): DoseCounts => ({ scheduled: 0, taken: 0, skipped: 0, notLogged: 0, upcoming: 0, unscheduled: 0 });

/**
 * Day-by-day slots and counts from day `from` to `to` for the given medicines (every version of
 * each). Per medicine, taken doses fill slots first, then skipped doses fill the slots left,
 * closest first within `SLOT_MINUTES` (ties: the earlier slot, then the earlier dose), each dose
 * one slot. A slot nothing filled is upcoming until `SLOT_MINUTES` after its time, then not
 * logged; a time from before the medicine was added is left out instead. Taken doses left over
 * count as unscheduled on their local day. `doses` should reach `SLOT_MINUTES` beyond the days on
 * each side.
 */
export function doseDays(medications: MedicationVersion[][], doses: Dose[], from: number, to: number, zone: string, now: UtcSeconds): { days: DayDoses[]; totals: DoseCounts } {
  const window = SLOT_MINUTES * 60;
  const days = new Map<number, DayDoses>();
  for (let day = from; day <= to; day++) days.set(day, { date: isoDate(day), ...zero(), slots: [] });
  const lo = dayStartUtc(zone, from);
  const hi = dayStartUtc(zone, to + 1);
  for (const versions of medications) {
    const id = versions[0]?.id;
    if (!id) continue;
    // Slots of the day before and after too, so a dose near midnight fills the nearest slot.
    const slots = slotsOf(versions, from - 1, to + 1, zone);
    const near = doses.filter((d) => d.medication === id && d.at >= lo - 2 * window && d.at < hi + 2 * window);
    const filled = new Array<Dose | null>(slots.length).fill(null);
    const used = new Set<number>();
    for (const status of ["taken", "skipped"] as const) {
      const pairs: { gap: number; si: number; di: number }[] = [];
      slots.forEach((s, si) => {
        if (filled[si]) return;
        near.forEach((d, di) => {
          if (d.status !== status || used.has(di)) return;
          const gap = Math.abs(d.at - s.at);
          if (gap <= window) pairs.push({ gap, si, di });
        });
      });
      pairs.sort((a, b) => a.gap - b.gap || slots[a.si]!.at - slots[b.si]!.at || near[a.di]!.at - near[b.di]!.at);
      for (const p of pairs) {
        if (filled[p.si] || used.has(p.di)) continue;
        filled[p.si] = near[p.di]!;
        used.add(p.di);
      }
    }
    slots.forEach((s, si) => {
      const row = days.get(s.day);
      if (!row) return;
      const d = filled[si];
      if (!d && s.beforeAdded) return;
      const status: DoseSlot["status"] = d ? d.status : s.at + window < now ? "not_logged" : "upcoming";
      const slot: DoseSlot = { medication: s.medication, time: s.time, at: s.at, status };
      if (d) slot.doseId = d.id;
      row.slots.push(slot);
      row.scheduled++;
      if (status === "taken") row.taken++;
      else if (status === "skipped") row.skipped++;
      else if (status === "not_logged") row.notLogged++;
      else row.upcoming++;
    });
    near.forEach((d, di) => {
      if (used.has(di) || d.status !== "taken" || d.at < lo || d.at >= hi) return;
      const row = days.get(localDayOf(zone, d.at));
      if (row) row.unscheduled++;
    });
  }
  const totals = zero();
  for (const row of days.values()) {
    row.slots.sort((a, b) => a.at - b.at || (a.medication < b.medication ? -1 : a.medication > b.medication ? 1 : 0));
    for (const k of Object.keys(totals) as (keyof DoseCounts)[]) totals[k] += row[k];
  }
  return { days: [...days.values()], totals };
}

/** One plain sentence from the totals; numbers only from them, no advice. */
export function dosesSentence(name: string | null, nDays: number, t: DoseCounts): string {
  const doses = (k: number) => `${k} ${k === 1 ? "dose" : "doses"}`;
  const when = nDays === 1 ? "on this day" : `in these ${nDays} days`;
  if (!t.scheduled) return `No times were scheduled ${when}${name ? ` for ${name}` : ""}; ${doses(t.unscheduled)} ${t.unscheduled === 1 ? "was" : "were"} recorded as taken.`;
  const parts = [`${t.taken} of ${t.scheduled} scheduled ${t.scheduled === 1 ? "dose was" : "doses were"} recorded as taken`];
  if (t.skipped) parts.push(`${t.skipped} skipped`);
  if (t.notLogged) parts.push(`${t.notLogged} not logged`);
  if (t.upcoming) parts.push(`${t.upcoming} still to come`);
  const list = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  const lead = name ? `For ${name} ${nDays === 1 ? "on this day" : `over these ${nDays} days`}` : nDays === 1 ? "On this day" : `Over these ${nDays} days`;
  return `${lead}, ${list}${t.unscheduled ? `, plus ${doses(t.unscheduled)} at other times` : ""}.`;
}
