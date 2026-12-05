/**
 * What the Medications screen draws, already in words. The rules (`meds-rules.ts`) make this
 * from what the core says; the components only lay it out. Nothing here is worked out on the
 * screen: every count is the core's.
 */
import type { IsoDate } from "@/contracts";

/** What became of one scheduled dose. A slot nothing was logged for is "not logged", never "missed": the app only knows that nothing was written down. */
export type SlotStatus = "taken" | "skipped" | "not_logged" | "upcoming";

/** Where a dose is recorded. "both" is one dose that is in the app and in Apple Health, counted once. */
export type DoseSource = "app" | "health" | "both";

/** One medicine in the person's list. */
export interface MedLine {
  id: string;
  name: string;
  /** Strength and form as the person wrote them: "50 mcg · tablet". Empty when neither was given. */
  detail: string;
  /** The word for one of it, after a count: "tablet", "puff", or "dose" when no form was given. */
  unit: string;
  /** "Every day at 8:00 am and 8:00 pm", or "As needed". */
  schedule: string;
  asNeeded: boolean;
  /** "In Apple Health as “Vitamin D3”", or null when no name in Health is linked. */
  health: string | null;
  active: boolean;
}

/** One line of a day: a scheduled dose and what became of it, or a dose taken outside any schedule. */
export interface DayRow {
  key: string;
  medication: string;
  name: string;
  detail: string;
  /** The scheduled time, or the dose's own time when it was not scheduled. */
  time: string;
  scheduled: boolean;
  status: SlotStatus;
  /** "Taken 8:02 am", "Skipped", "Not logged", "Due 8:00 pm". */
  words: string;
  source: DoseSource | null;
  /** A second line, only when the two records of one dose disagree on whether it was taken. */
  note: string | null;
  doseId: string | null;
  /** False for a dose that is only in Apple Health: it is changed in the Health app. */
  editable: boolean;
  /**
   * What one press of "Taken" records for an open scheduled time: the dose at this moment
   * ("now", while the time is near), at its scheduled time ("due", once it is well past), or
   * nothing yet (null: the time is still far off).
   */
  take: "now" | "due" | null;
  /** Whether "Skipped" can be recorded yet: a time that has not come cannot have been skipped. */
  skip: boolean;
  /** The scheduled moment, for an open scheduled time. */
  at: number | null;
}

export interface DayModel {
  date: IsoDate;
  /** "Today", "Yesterday", or the weekday. */
  eyebrow: string;
  /** "Sat 5 Dec". */
  heading: string;
  /** The day in counts, from the core's totals: "2 taken", "1 not logged", "1 to come", "1 as needed". Only the kinds that happened. */
  stats: { kind: SlotStatus | "extra"; words: string }[];
  isToday: boolean;
  /** Where "now" falls among the rows: the index of the first row after now, or null on another day. */
  nowBefore: number | null;
  nowWords: string | null;
  rows: DayRow[];
  /** Medicines with no schedule, offered as one-press buttons. */
  asNeeded: MedLine[];
}

export interface HistoryCell {
  date: IsoDate;
  /** One mark per scheduled dose that day, in time order. */
  marks: SlotStatus[];
  /** Doses beyond the schedule (all of them, for a medicine taken as needed). */
  extra: number;
  /** The cell in words, for a screen reader and the tooltip. */
  label: string;
  today: boolean;
  future: boolean;
}

export interface HistoryRow {
  medication: string;
  name: string;
  /** "26 of 28 taken", from the core's totals over the days shown. */
  total: string;
  /** The core's own sentence about those totals. */
  summary: string;
  /** A medicine that is no longer taken, kept in the grid for the doses it has in the days shown. */
  stopped: boolean;
  cells: HistoryCell[];
}

export interface HistoryDay {
  date: IsoDate;
  /** "M", "T", … */
  letter: string;
  day: number;
  /** "Dec" on the first day shown and on each first of a month. */
  month: string | null;
  today: boolean;
  /** True on the first day of a week, for the wider gap before it. */
  weekStart: boolean;
}

export interface HistoryModel {
  heading: string;
  days: HistoryDay[];
  rows: HistoryRow[];
}

export interface HealthModel {
  /** What the newest export held, in one sentence. */
  sentence: string;
  /** Names in Apple Health that no medicine here is linked to. */
  unlinked: { name: string; words: string }[];
  /** Every name in Apple Health, with the medicine it is linked to, for the medicine form. */
  names: { name: string; words: string; linkedTo: string | null }[];
}

export interface MedsModel {
  day: DayModel;
  history: HistoryModel;
  medicines: MedLine[];
  archived: MedLine[];
  health: HealthModel;
}
