/**
 * What the Medications screen is doing right now: the day in view, how far back the history
 * goes, and the two forms (a dose, a medicine). The forms hold what was typed, as text, until
 * it is saved; the rules turn it into what the core is asked.
 */
import { signal } from "@preact/signals";
import type { IsoDate } from "@/contracts";

/** The day the day card shows. Null is today, so the card follows midnight without being told. */
export const dayInView = signal<IsoDate | null>(null);

/** How many weeks the history grid shows. */
export const historyWeeks = signal<"4" | "12">("4");

/** A dose being written down or changed. */
export interface DoseForm {
  /** The log entry being changed, or null for a new dose. */
  editing: string | null;
  medication: string;
  status: "taken" | "skipped";
  /** The day and time the dose is about, as the fields hold them: "2026-12-05" and "08:05". */
  date: string;
  time: string;
  /** How many of the form: "1", "2", "0.5". Empty leaves it unsaid. */
  amount: string;
  note: string;
}

/** The dose form, or null when it is closed. */
export const doseForm = signal<DoseForm | null>(null);
/** Why the last save did not happen, in a sentence. */
export const doseProblem = signal<string | null>(null);
/** A dose of the same medicine that is already logged close to this time: the save asks before adding a second. */
export const doseNear = signal<string | null>(null);
export const doseSaving = signal(false);

/** A medicine being added or changed. */
export interface MedForm {
  editing: string | null;
  name: string;
  strength: string;
  form: string;
  asNeeded: boolean;
  /** Times of day, "08:00". At least one when the medicine has a schedule. */
  times: string[];
  /** The weekdays it is taken on, Monday first. All seven is every day. */
  weekdays: boolean[];
  /** Names in Apple Health that are this medicine. */
  healthNames: string[];
}

export const medForm = signal<MedForm | null>(null);
export const medProblem = signal<string | null>(null);
export const medSaving = signal(false);

export function patchDose(patch: Partial<DoseForm>): void {
  const f = doseForm.peek();
  if (!f) return;
  doseForm.value = { ...f, ...patch };
  doseProblem.value = null;
  doseNear.value = null;
}

export function patchMed(patch: Partial<MedForm>): void {
  const f = medForm.peek();
  if (!f) return;
  medForm.value = { ...f, ...patch };
  medProblem.value = null;
}

export function closeDose(): void {
  doseForm.value = null;
  doseProblem.value = null;
  doseNear.value = null;
}

export function closeMed(): void {
  medForm.value = null;
  medProblem.value = null;
}

/** The dose whose records are being read: a dose from Apple Health, or a dose that is in both places. Null when the panel is closed. */
export const doseAbout = signal<string | null>(null);
export const aboutProblem = signal<string | null>(null);
export const aboutBusy = signal(false);

/** The row of the day card that is being saved, so its buttons wait. */
export const busyRow = signal<string | null>(null);
/** Why the last one-press dose was not recorded, in a sentence. */
export const dayProblem = signal<string | null>(null);
