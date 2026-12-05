/**
 * The medication tracker (FEATURES M19; NOTES Rx1 to Rx5).
 *
 * You keep a list of your medicines in Meridian and record each dose, taken or skipped, by hand.
 * When an export from Apple Health carries doses from the Health app's Medications log, they are
 * read too, and a dose recorded in both places counts once: a Health dose is paired with at most
 * one dose you entered for the same medicine within `MATCH_MINUTES` of it, the pair is one dose
 * with both sources, and a real second dose (nothing to pair with) still counts. You can undo a
 * pairing or pair two records by hand, and that choice is kept across imports.
 *
 * Meridian records doses and nothing more. It gives no advice on doses, timing or changes; doses
 * never enter the day frame, insights, trials, What if? or anything sent to Claude. Medicine
 * names, strengths, notes and Health's names are text from you or an export: render them with
 * `textContent`.
 *
 * Medicines live in the vault in `stores/medications.jsonl` and hand pairings in
 * `stores/dose-pairs.jsonl`, both append-only with every version kept. A dose you enter is a log
 * entry of kind "dose" (`stores/logs.jsonl`), so it has the log's edit, withdraw, restore and
 * history; `logs.list` leaves doses out unless asked for them.
 */
import type { IsoDate, LogEntry, TimeRange, UtcSeconds } from "./types";

/** "med:" and a number, made by the core. */
export type MedicationId = string;

/** A Health dose and an entered dose of the same medicine this close in time are the same dose. */
export const MATCH_MINUTES = 90;
/** A dose this close to a scheduled time fills it; a slot is upcoming until this long after its time. */
export const SLOT_MINUTES = 180;
/** `addDose` asks first when an entered dose of the same medicine is this close. */
export const NEAR_MINUTES = 30;

export interface MedicationSchedule {
  /** Local clock times, "08:00" or "20:30", 1 to 8, each once, sorted. */
  times: string[];
  /** ISO weekdays (1 Monday to 7 Sunday) the times apply on; every day when absent. */
  weekdays?: number[];
}

export type MedicationForm = "tablet" | "capsule" | "liquid" | "inhaler" | "injection" | "drops" | "cream" | "other";

export interface Medication {
  id: MedicationId;
  version: number;
  /** Your name for it, 1 to 80 characters. */
  name: string;
  /** As you write it ("20 mg", "100 µg per puff"), at most 40 characters. Text only, never parsed. */
  strength?: string;
  form?: MedicationForm;
  /** When you mean to take it; absent for "as needed". */
  schedule?: MedicationSchedule;
  /** The Health app's names for this medicine: Health doses under any of them are this medicine's. At most 8. */
  healthNames?: string[];
  /** Archived medicines leave the active list and have no slots from the moment they are archived; their doses stay. */
  archived?: true;
  createdAt: UtcSeconds;
  /**
   * The first local day it applies to; no slots before it. When it is the day the medicine was
   * added, that day's times before it was added count only if a dose fills them (NOTES Rx6).
   */
  since: IsoDate;
}

export interface NewMedication {
  name: string;
  strength?: string;
  form?: MedicationForm;
  schedule?: MedicationSchedule;
  healthNames?: string[];
  /** Today when absent. */
  since?: IsoDate;
}

export interface NewDose {
  medication: MedicationId;
  /** When it was taken, or when it was due for a skipped dose. Refused more than 5 minutes ahead (`detail.reason` "future"). */
  at: UtcSeconds;
  status: "taken" | "skipped";
  /** How many of the form: "1" tablet, "2" puffs. Above 0. */
  amount?: number;
  /** Replaces the form's word for `amount` ("ml"), at most 20 characters. */
  unit?: string;
  note?: string;
  /** Write it even when another entered dose of this medicine is within `NEAR_MINUTES`. */
  allowNear?: true;
}

/** Where a dose was recorded: entered in Meridian, or read from Health in an export. */
export type DoseSource = "meridian" | "health";

/** One dose as counted: an entered dose, a Health dose, or the two paired. */
export interface Dose {
  /** The log entry's id ("log:…") when you entered it, else "health:" and the Health record's reference. */
  id: string;
  /** The medicine; null for a Health name not linked to one of yours. */
  medication: MedicationId | null;
  /** The name Health gives it, for a dose from Health. */
  healthName?: string;
  /** The time entered here, or Health's time for a dose only in Health. */
  at: UtcSeconds;
  /** Health's time, for a paired dose. */
  healthAt?: UtcSeconds;
  /** Taken wins when a pair disagrees (`conflict`), so a dose recorded as taken anywhere shows as taken. */
  status: "taken" | "skipped";
  /** Set when the two records of a pair disagree on taken or skipped. */
  conflict?: true;
  amount?: number;
  unit?: string;
  note?: string;
  /** One source, or both when paired. */
  sources: DoseSource[];
  /** The entered dose's log entry, for edit, withdraw and history. Absent: a Health dose, read-only here. */
  logId?: string;
  /** The Health record, when there is one. */
  healthRef?: string;
  /** "auto" by the time rule, "hand" by `pair`. */
  paired?: "auto" | "hand";
}

export interface DoseSlot {
  medication: MedicationId;
  /** The scheduled local time, "08:00". */
  time: string;
  at: UtcSeconds;
  /** `upcoming` until `SLOT_MINUTES` after `at`; then `not_logged` if no dose filled it. */
  status: "taken" | "skipped" | "not_logged" | "upcoming";
  /** The dose that filled it. */
  doseId?: string;
}

export interface DoseCounts {
  scheduled: number;
  taken: number;
  skipped: number;
  notLogged: number;
  upcoming: number;
  /** Taken doses that filled no slot ("as needed", or an extra dose). */
  unscheduled: number;
}

export interface DayDoses extends DoseCounts {
  date: IsoDate;
  /** By time, then by medicine. */
  slots: DoseSlot[];
}

export interface DoseDays {
  /** Every day from `from` to `to`. */
  days: DayDoses[];
  totals: DoseCounts;
  /** One plain sentence from `totals`; no advice. */
  summary: string;
}

/** A medicine name found in Health doses, for Link or Add. */
export interface HealthMedication {
  healthName: string;
  doses: number;
  first: IsoDate;
  last: IsoDate;
  linkedTo: MedicationId | null;
}

export interface MedicationsClient {
  /** Your medicines, archived ones last, then by name. */
  list(q?: { includeArchived?: boolean }): Promise<Medication[]>;
  /** `invalid_query` with a sentence for a bad name, schedule or form, or a Health name another active medicine has. */
  add(m: NewMedication): Promise<Medication>;
  /** Appends a version; `null` clears an optional field. */
  edit(id: MedicationId, patch: { [K in keyof NewMedication]?: NewMedication[K] | null }): Promise<Medication>;
  archive(id: MedicationId): Promise<Medication>;
  unarchive(id: MedicationId): Promise<Medication>;
  /** Every version, oldest first. */
  history(id: MedicationId): Promise<Medication[]>;
  /** Medicine names in the newest snapshot's Health doses; empty when the export has none. */
  healthNames(): Promise<HealthMedication[]>;
  /** Records a dose (a log entry of kind "dose"), or returns the nearby one instead and writes nothing. */
  addDose(d: NewDose): Promise<{ entry: LogEntry | null; near?: Dose }>;
  /** Doses whose `at` falls in [start, end), counted once, oldest first. */
  doses(q: { range: TimeRange; medication?: MedicationId }): Promise<Dose[]>;
  /** Pairs an entered dose with a Health dose by hand; each leaves any other pair. */
  pair(logId: string, healthRef: string): Promise<Dose>;
  /** Splits a pair (by the dose's id) and keeps them apart across imports. */
  unpair(id: string): Promise<Dose[]>;
  /** Slots and counts day by day, `from` to `to` inclusive, at most 400 days; one medicine or all. */
  days(q: { from: IsoDate; to: IsoDate; medication?: MedicationId }): Promise<DoseDays>;
}
