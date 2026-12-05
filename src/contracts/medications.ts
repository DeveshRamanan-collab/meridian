/**
 * The medication tracker (FEATURES M19; NOTES Rx1 to Rx4).
 *
 * You keep a list of your medicines in Meridian and record each dose, taken or skipped, by hand.
 * When an export from Apple Health carries doses from the Health app's Medications log, they are
 * read too, and a dose recorded in both places counts once: a Health dose is paired with at most
 * one dose you entered for the same medicine within `MATCH_MINUTES` of it, the pair is shown as
 * one dose with both sources, and a real second dose (nothing to pair with) still counts.
 *
 * Meridian records doses and nothing more. It gives no advice on doses, timing or changes; doses
 * never enter the day frame, insights, trials, What if? or anything sent to Claude. Medicine
 * names, strengths and notes are your text (and Health's): render them with `textContent`.
 *
 * Medicines live in the vault in `stores/medications.jsonl` (append-only, every version kept).
 * A dose you enter is a log entry of kind "dose" (`stores/logs.jsonl`), so it has the log's
 * edit, withdraw, restore and history; `logs.list` leaves doses out unless asked for them.
 */
import type { IsoDate, LogEntry, TimeRange, UtcSeconds } from "./types";

/** "med:" and a number, made by the core. */
export type MedicationId = string;

/** A Health dose and an entered dose of the same medicine this close in time are the same dose. */
export const MATCH_MINUTES = 90;
/** A dose this close to a scheduled time counts for that time in `adherence`. */
export const SLOT_MINUTES = 180;

export interface MedicationSchedule {
  /** Local clock times, "08:00" or "20:30", at most 8, each once. */
  times: string[];
  /** ISO weekdays (1 Monday to 7 Sunday) the times apply on; every day when absent. */
  weekdays?: number[];
}

export interface Medication {
  id: MedicationId;
  version: number;
  /** Your name for it, 1 to 80 characters. */
  name: string;
  /** As you write it ("10 mg", "2 puffs"), at most 40 characters. Never parsed. */
  strength?: string;
  /** "tablet", "capsule", "liquid", "inhaler", "injection", "drops", "cream", "other". */
  form?: MedicationForm;
  /** When you mean to take it; absent for "as needed". */
  schedule?: MedicationSchedule;
  /** The Health app's name for this medicine, once linked: Health doses under that name are this medicine's. */
  healthName?: string;
  /** Archived medicines leave the active list; their doses stay. */
  archived?: true;
  createdAt: UtcSeconds;
  /** The local day it was first taken or added, for adherence; days before it have nothing scheduled. */
  since: IsoDate;
}

export type MedicationForm = "tablet" | "capsule" | "liquid" | "inhaler" | "injection" | "drops" | "cream" | "other";

export interface NewMedication {
  name: string;
  strength?: string;
  form?: MedicationForm;
  schedule?: MedicationSchedule;
  healthName?: string;
  /** Today when absent. */
  since?: IsoDate;
}

export interface NewDose {
  medication: MedicationId;
  /** When it was taken (or when it was due, for a skipped dose). */
  at: UtcSeconds;
  status: "taken" | "skipped";
  /** A number in `unit`, when you note it ("2" tablets). */
  amount?: number;
  /** At most 20 characters. */
  unit?: string;
  note?: string;
}

/** Where a dose was recorded: entered in Meridian, or read from Health in an export. */
export type DoseSource = "meridian" | "health";

/** One dose as counted: an entered dose, a Health dose, or the two paired. */
export interface Dose {
  /** The log entry's id ("log:…") when you entered it, else the Health record's reference ("health:…"). */
  id: string;
  /** The linked medicine; null for a Health medicine not yet linked to one of yours. */
  medication: MedicationId | null;
  /** The medicine's name as Health writes it, for a Health dose. */
  healthName?: string;
  /** Health's time when paired (recorded on the phone at the moment); else the entered time. */
  at: UtcSeconds;
  status: "taken" | "skipped";
  amount?: number;
  unit?: string;
  note?: string;
  /** One source, or both when paired. */
  sources: DoseSource[];
  /** The entered dose's log entry, for edit, withdraw and history. */
  logId?: string;
  /** The Health record, when there is one. */
  healthRef?: string;
  /** Minutes between the two records of a pair. */
  apartMinutes?: number;
}

export interface DayAdherence {
  date: IsoDate;
  /** Scheduled times that day. */
  scheduled: number;
  /** Scheduled times with a taken dose within `SLOT_MINUTES`. */
  taken: number;
  /** Scheduled times with a skipped dose (and no taken one) within `SLOT_MINUTES`. */
  skipped: number;
  /** Scheduled times with no dose recorded near them, once the time has passed. */
  missed: number;
  /** Scheduled times still to come today. */
  upcoming: number;
  /** Taken doses not near any scheduled time ("as needed", or an extra dose). */
  unscheduled: number;
}

export interface Adherence {
  medication: MedicationId;
  days: DayAdherence[];
  /** One plain sentence, numbers from `days`; no advice. */
  summary: string;
}

/** A medicine name seen in Health doses, with how many doses and whether it is linked. */
export interface HealthMedication {
  healthName: string;
  doses: number;
  first: UtcSeconds;
  last: UtcSeconds;
  linkedTo: MedicationId | null;
}

export interface MedicationsClient {
  /** Your medicines, archived ones last, then by name. */
  list(q?: { includeArchived?: boolean }): Promise<Medication[]>;
  /** `invalid_query` with a sentence for a bad name, schedule or form, or a Health name already linked. */
  add(m: NewMedication): Promise<Medication>;
  /** Appends a version. `healthName: null` unlinks. */
  edit(id: MedicationId, patch: Partial<Omit<NewMedication, "healthName">> & { healthName?: string | null }): Promise<Medication>;
  archive(id: MedicationId): Promise<Medication>;
  unarchive(id: MedicationId): Promise<Medication>;
  /** Every version, oldest first. */
  history(id: MedicationId): Promise<Medication[]>;
  /** Medicine names in the Health doses of the newest snapshot; empty when the export has none. */
  healthMedications(): Promise<HealthMedication[]>;
  /** Records a dose you took or skipped; it is a log entry of kind "dose". */
  addDose(d: NewDose): Promise<LogEntry>;
  /** Doses whose time falls in [start, end), counted once, oldest first. */
  doses(q: { range: TimeRange; medication?: MedicationId }): Promise<Dose[]>;
  /** Day by day, for `from` to `to` inclusive (at most 400 days). */
  adherence(q: { medication: MedicationId; from: IsoDate; to: IsoDate }): Promise<Adherence>;
}
