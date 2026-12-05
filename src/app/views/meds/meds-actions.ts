/**
 * What the Medications screen asks the core to do: record a dose, change or remove one, keep a
 * medicine, link a name from Apple Health, pair two records or part them. Each ends by reading
 * everything again, so the day, the grid and the lists always show what the core now holds.
 */
import type { IsoDate } from "@/contracts";
import type { Dose, Medication, MedicationId, NewMedication } from "@/contracts/medications";
import { core, invalidateResources, toCoreError } from "../../core";
import { go } from "../../routes";
import { displayZone } from "../../selection";
import { announce } from "../../ui";
import { logClock } from "../log/log-state";
import { doseEdit, doseRequest, medRequest, nearWords, newDoseForm } from "./meds-rules";
import { aboutBusy, aboutProblem, busyRow, closeDose, closeMed, dayInView, dayProblem, doseAbout, doseForm, doseNear, doseProblem, doseSaving, medForm, medProblem, medSaving } from "./meds-state";
import type { DayRow, MedLine } from "./model";

const NEAR_FALLBACK = "A dose of this medicine is already logged close to this time. Is this a second dose?";

const sentence = (e: unknown) => toCoreError(e).message;

/** Opens the dose form for a medicine at this moment, from anywhere in the app: the form lives on the Medications screen, so that is where it goes. */
export function openDoseForm(medication: MedicationId): void {
  doseForm.value = newDoseForm(medication, logClock.now(), displayZone.peek());
  doseProblem.value = null;
  doseNear.value = null;
  go("meds");
}

/** Turns the day card to the day a dose was saved for, so what was just written is what is on screen. Today and later mean today. */
function showDayOf(date: string): void {
  dayInView.value = /^\d{4}-\d{2}-\d{2}$/.test(date) ? (date as IsoDate) : null;
  dayProblem.value = null;
}

/** Saves the dose form: a new dose, or a change to one that was entered here. */
export async function saveDose(medicines: readonly Medication[], allowNear: boolean): Promise<void> {
  const c = core.peek();
  const f = doseForm.peek();
  if (!c || !f || doseSaving.peek()) return;
  const zone = displayZone.peek();
  const now = logClock.now();
  doseProblem.value = null;
  if (f.editing) {
    const asked = doseEdit(f, medicines, zone, now);
    if (!asked.ok) return void (doseProblem.value = asked.problem);
    doseSaving.value = true;
    try {
      await c.logs.edit(f.editing, asked.ask);
      closeDose();
      showDayOf(f.date);
      invalidateResources();
      announce("Dose changed");
    } catch (e) {
      doseProblem.value = sentence(e);
    } finally {
      doseSaving.value = false;
    }
    return;
  }
  const asked = doseRequest(f, medicines, zone, now);
  if (!asked.ok) return void (doseProblem.value = asked.problem);
  doseSaving.value = true;
  try {
    const got = await c.medications.addDose(allowNear ? { ...asked.ask, allowNear: true } : asked.ask);
    if (!got.entry) {
      doseNear.value = got.near ? nearWords(got.near, medicines, zone) : NEAR_FALLBACK;
      return;
    }
    closeDose();
    showDayOf(f.date);
    invalidateResources();
    announce(asked.ask.status === "taken" ? "Dose logged as taken" : "Dose logged as skipped");
  } catch (e) {
    doseProblem.value = sentence(e);
  } finally {
    doseSaving.value = false;
  }
}

/** Removes the dose in the form. It is withdrawn, not erased: the log keeps every version. */
export async function removeDose(): Promise<void> {
  const c = core.peek();
  const f = doseForm.peek();
  if (!c || !f?.editing || doseSaving.peek()) return;
  doseSaving.value = true;
  try {
    await c.logs.withdraw(f.editing);
    closeDose();
    invalidateResources();
    announce("Dose removed");
  } catch (e) {
    doseProblem.value = sentence(e);
  } finally {
    doseSaving.value = false;
  }
}

/** One press on a scheduled time: taken (at this moment, or at the scheduled time once that is well past) or skipped. */
export async function quickSlot(row: DayRow, status: "taken" | "skipped", medicines: readonly Medication[]): Promise<void> {
  const c = core.peek();
  if (!c || busyRow.peek() || row.at === null) return;
  const zone = displayZone.peek();
  const now = logClock.now();
  const at = status === "taken" && row.take === "now" ? now : row.at;
  busyRow.value = row.key;
  dayProblem.value = null;
  try {
    const got = await c.medications.addDose({ medication: row.medication, at, status });
    if (!got.entry) {
      // Another dose of it is already logged close by: the form asks before a second is written.
      doseForm.value = newDoseForm(row.medication, at, zone, status);
      doseNear.value = got.near ? nearWords(got.near, medicines, zone) : NEAR_FALLBACK;
      return;
    }
    invalidateResources();
    announce(status === "skipped" ? `${row.name} logged as skipped` : row.take === "now" ? `${row.name} logged as taken now` : `${row.name} logged as taken at ${row.time}, its scheduled time`);
  } catch (e) {
    dayProblem.value = sentence(e);
  } finally {
    busyRow.value = null;
  }
}

/** One press on a medicine taken as needed: a dose at this moment. */
export async function quickAsNeeded(m: MedLine, medicines: readonly Medication[]): Promise<void> {
  const c = core.peek();
  if (!c || busyRow.peek()) return;
  const zone = displayZone.peek();
  const now = logClock.now();
  busyRow.value = `needed:${m.id}`;
  dayProblem.value = null;
  try {
    const got = await c.medications.addDose({ medication: m.id, at: now, status: "taken" });
    if (!got.entry) {
      doseForm.value = newDoseForm(m.id, now, zone);
      doseNear.value = got.near ? nearWords(got.near, medicines, zone) : NEAR_FALLBACK;
      return;
    }
    invalidateResources();
    announce(`${m.name} logged as taken now`);
  } catch (e) {
    dayProblem.value = sentence(e);
  } finally {
    busyRow.value = null;
  }
}

/** Saves the medicine form: a new medicine, or a change to one. A field that was emptied is cleared. */
export async function saveMed(): Promise<void> {
  const c = core.peek();
  const f = medForm.peek();
  if (!c || !f || medSaving.peek()) return;
  const asked = medRequest(f);
  if (!asked.ok) return void (medProblem.value = asked.problem);
  const { clear, ...fields } = asked.ask;
  medSaving.value = true;
  medProblem.value = null;
  try {
    if (f.editing) {
      const patch: { [K in keyof NewMedication]?: NewMedication[K] | null } = { ...fields };
      for (const k of clear) patch[k] = null;
      await c.medications.edit(f.editing, patch);
    } else await c.medications.add(fields);
    closeMed();
    invalidateResources();
    announce(f.editing ? `${fields.name} changed` : `${fields.name} added`);
  } catch (e) {
    medProblem.value = sentence(e);
  } finally {
    medSaving.value = false;
  }
}

/** "No longer taking it": the medicine leaves the list and has no scheduled times from today. Its doses stay. */
export async function archiveMed(): Promise<void> {
  const c = core.peek();
  const f = medForm.peek();
  if (!c || !f?.editing || medSaving.peek()) return;
  medSaving.value = true;
  try {
    const m = await c.medications.archive(f.editing);
    closeMed();
    invalidateResources();
    announce(`${m.name} moved to no longer taken`);
  } catch (e) {
    medProblem.value = sentence(e);
  } finally {
    medSaving.value = false;
  }
}

export async function unarchiveMed(id: MedicationId): Promise<void> {
  const c = core.peek();
  if (!c) return;
  try {
    const m = await c.medications.unarchive(id);
    invalidateResources();
    announce(`${m.name} is in your list again`);
  } catch (e) {
    dayProblem.value = sentence(e);
  }
}

/** Says that a name in Apple Health is this medicine. Its doses then count as doses of it. */
export async function linkHealthName(m: Medication, healthName: string): Promise<void> {
  const c = core.peek();
  if (!c) return;
  try {
    await c.medications.edit(m.id, { healthNames: [...new Set([...(m.healthNames ?? []), healthName])] });
    invalidateResources();
    announce(`${healthName} linked to ${m.name}`);
  } catch (e) {
    dayProblem.value = sentence(e);
  }
}

/** Parts a dose's two records: they are two doses, and stay apart across imports. */
export async function unpairDose(dose: Dose): Promise<void> {
  const c = core.peek();
  if (!c || aboutBusy.peek()) return;
  aboutBusy.value = true;
  aboutProblem.value = null;
  try {
    await c.medications.unpair(dose.id);
    doseAbout.value = null;
    invalidateResources();
    announce("The two records now count as two doses");
  } catch (e) {
    aboutProblem.value = sentence(e);
  } finally {
    aboutBusy.value = false;
  }
}

/** Says that a dose entered here and a dose in Apple Health are the same dose. */
export async function pairDoses(entered: Dose, health: Dose): Promise<void> {
  const c = core.peek();
  if (!c || aboutBusy.peek() || !entered.logId || !health.healthRef) return;
  aboutBusy.value = true;
  aboutProblem.value = null;
  try {
    await c.medications.pair(entered.logId, health.healthRef);
    doseAbout.value = null;
    invalidateResources();
    announce("The two records now count as one dose");
  } catch (e) {
    aboutProblem.value = sentence(e);
  } finally {
    aboutBusy.value = false;
  }
}
