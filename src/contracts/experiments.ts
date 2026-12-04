/**
 * Personal experiments (PLAN.md 22, F5: A61 to A69).
 *
 * A trial compares two conditions of a low-risk routine, one day at a time: "a 10-minute walk after
 * lunch" against "no walk", read on one primary outcome chosen in advance (a day-table column such
 * as `sleep.asleep`, or a logged rating such as `log.fog`). Days are allocated to the conditions at
 * random within blocks, from a stored seed, so the schedule can be drawn again and checked. Before
 * the first day the protocol is written canonically and hashed, and every later event appends a
 * record carrying the previous record's hash, so an edit to the history is detected. The readout
 * gives the difference with an interval from randomisation inference, a week-block bootstrap
 * beside it as a check, and one of four verdicts against the difference that matters, chosen in
 * advance.
 *
 * Medicines, supplements, doses and anything needing clinical supervision are refused with one
 * sentence (A61). Experiments live in the vault under `stores/experiments/<id>/`. Values are in
 * the outcome's unit (the day table's: minutes for durations, wall-clock minutes for times).
 */
import type { CanonicalUnit, IsoDate, SnapshotId, UtcSeconds } from "./types";

/** "exp-" and 12 hex digits, made by the core, never from your text. */
export type ExperimentId = string;

/** "a" is the change being tried; "b" is what it is compared with. */
export type ConditionKey = "a" | "b";

export interface ProtocolInput {
  /** Your question, in your words (shown with `textContent`), at most 200 characters. */
  question: string;
  /** Labels for condition a (the change) and condition b (the comparison), in your words, at most 80 characters each. */
  conditions: [string, string];
  /**
   * The primary outcome: a day-table column (`sleep.asleep`, `hr.resting`, …) or a rating you log
   * (`log.fog`), read on each trial day. `measuredAt` is when you rate it, in your words ("3 pm").
   */
  outcome: { column: string; measuredAt?: string };
  /** Which way is better for the outcome. */
  better: "higher" | "lower";
  /** The smallest difference that would matter to you, in the outcome's unit, chosen before the first day (A65). Above 0. */
  meaningfulDifference: number;
  design: {
    /** The first trial day; today or later when the trial is locked. */
    start: IsoDate;
    /** 14 to 84 days. */
    days: number;
    /** "weekday": each weekday gets both conditions equally often. "none": the whole trial is balanced. */
    blocking: "weekday" | "none";
    /** Days after a switch of condition left out of the primary analysis, because yesterday's routine may carry over (A63). 0 to 2. */
    carryoverDays: number;
  };
  /** Other columns read and reported separately, labelled exploratory. At most 5. */
  exploratory?: string[];
  /** The randomisation seed; made by the core when left out. Letters, digits, "-" and "_", at most 40. */
  seed?: string;
}

export interface ProtocolCheck {
  ok: boolean;
  /** Set when the question is outside what Meridian will run (A61): one sentence, saying why. */
  refused: string | null;
  /** Each problem with the input, as a sentence. Empty when `ok`. */
  problems: string[];
  /** The outcome's label and unit, when its column is known. */
  outcome: { label: string; unit: CanonicalUnit } | null;
}

export interface Assignment {
  date: IsoDate;
  condition: ConditionKey;
  /** False on a carryover day: it follows a switch and is left out of the primary analysis. */
  analysed: boolean;
}

/** A62: the allocation the seed gives, for showing before the trial is locked. */
export interface SchedulePreview {
  seed: string;
  assignments: Assignment[];
  /** Per weekday (0 Monday … 6 Sunday), how many days each condition got. */
  balance: { weekday: number; a: number; b: number }[];
  /** Days that count in the primary analysis, per condition. */
  analysed: { a: number; b: number };
  /** A sentence when fewer than half the days count once the days after each switch are left out; else null. */
  warning: string | null;
}

/** A66: how precise trials of a few lengths would be, from your own past values of the outcome. */
export interface PrecisionPreview {
  outcome: string;
  /**
   * The recorded past days the model was fitted on, its day-to-day carry (AR(1) φ), its spread around
   * the weekday profile and the share of days missing. Null when the outcome has fewer than 28
   * recorded days in the last 180: then `lengths` is empty and `lines` says so.
   */
  fit: { days: number; phi: number; sd: number; missingShare: number } | null;
  /** One per length (14, 28 and 42 days, and the protocol's own length if different). */
  lengths: {
    days: number;
    /**
     * Median width of the readout's 95% interval across simulated trials with no true difference.
     * NaN when at least half the simulated trials of this length could not bound the difference
     * (too few counted days for an estimate or a 95% interval); that length's line then says so.
     */
    medianWidth: number;
    /**
     * Share of simulated trials with a true difference of the meaningful size whose interval lay
     * wholly on the right side of zero, smoothed across the simulations (NOTES T14); trials that
     * could not bound the difference count as unable to tell it.
     */
    detect: number;
    /** The same width worked out on paper for independent days with no carryover days left out, as a check. */
    analyticWidth: number;
  }[];
  /** One sentence per length, e.g. "With 2 weeks you would usually be unable to tell a 1-point difference." */
  lines: string[];
}

export type ExperimentStatus = "scheduled" | "running" | "finished" | "stopped";

export type Adherence = "done" | "not_done";

export interface Experiment {
  id: ExperimentId;
  protocol: Required<Omit<ProtocolInput, "exploratory">> & { exploratory: string[] };
  /** SHA-256 of the protocol written canonically, fixed at lock. */
  protocolHash: string;
  lockedAt: UtcSeconds;
  status: ExperimentStatus;
  assignments: (Assignment & { adherence: Adherence | null; shown: boolean })[];
  /** When it was stopped and why (your words), if it was. */
  stopped: { at: UtcSeconds; reason: string | null } | null;
  /** A67: adherence and missing outcomes per condition, so far. */
  adherence: AdherenceSummary;
}

export interface AdherenceSummary {
  perCondition: Record<ConditionKey, { assigned: number; done: number; notDone: number; unknown: number; outcomeMissing: number }>;
  /** Set when one condition keeps losing its busiest days (by steps) to missing outcomes or not done: one sentence. */
  warning: string | null;
}

export interface ExperimentSummary {
  id: ExperimentId;
  question: string;
  status: ExperimentStatus;
  start: IsoDate;
  end: IsoDate;
}

/** Today's (or a date's) condition in each running trial. */
export interface TodayAssignment {
  id: ExperimentId;
  question: string;
  date: IsoDate;
  condition: ConditionKey;
  /** The condition's label, your words. */
  label: string;
}

export type Verdict = "better" | "worse" | "no_meaningful_difference" | "inconclusive";

export interface ReadoutEstimate {
  /** Mean of condition a minus mean of condition b, in the outcome's unit. */
  difference: number;
  /** The 95% interval the verdict uses: the randomisation interval (every difference a randomisation test does not reject). ±Infinity when no difference is rejected. */
  low: number;
  high: number;
  /** The same interval, with the randomisation test's p-value for no difference. */
  randomisation: { low: number; high: number; p: number };
  /** A week-block bootstrap interval, widened for few weeks, as a check; NaN with fewer than 2 weeks. */
  bootstrap: { low: number; high: number };
  n: { a: number; b: number };
  /** Weeks with analysed days in both conditions (the independent blocks). */
  blocks: number;
}

export interface Readout {
  id: ExperimentId;
  snapshot: SnapshotId;
  outcome: { column: string; label: string; unit: CanonicalUnit };
  /** Under the locked carryover rule. */
  primary: ReadoutEstimate;
  verdict: Verdict;
  meaningfulDifference: number;
  better: "higher" | "lower";
  /** A63: the same estimate with 0, 1 and 2 carryover days left out. */
  carryover: { days: number; estimate: ReadoutEstimate | null }[];
  /** Every observation: the date, its condition, its value (null when missing) and whether it was analysed. */
  observations: { date: IsoDate; condition: ConditionKey; value: number | null; analysed: boolean; adherence: Adherence | null }[];
  /** Exploratory outcomes, each labelled as such; never given a verdict. */
  exploratory: { column: string; label: string; estimate: ReadoutEstimate | null }[];
  adherence: AdherenceSummary;
  /** Plain sentences: the verdict and why, the interval against the meaningful difference, blocks, adherence, carryover. */
  lines: string[];
  /** True while days remain: the readout is interim. */
  interim: boolean;
}

export interface AuditRecord {
  seq: number;
  at: UtcSeconds;
  kind: "locked" | "assignment_shown" | "adherence" | "stopped";
  data: Record<string, unknown>;
  /** The previous record's hash; the locked record carries the protocol's hash. */
  prev: string;
  /** SHA-256 of this record written canonically without `hash`. */
  hash: string;
}

export interface AuditCheck {
  id: ExperimentId;
  records: number;
  intact: boolean;
  /** The first record whose hash or link does not hold, or null. */
  brokenAt: number | null;
  line: string;
}

/** A69: the original and its repeats combined by inverse variance. */
export interface Replication {
  outcome: string;
  trials: { id: ExperimentId; start: IsoDate; difference: number; low: number; high: number; weight: number }[];
  combined: { difference: number; low: number; high: number };
  lines: string[];
}

export interface ExperimentsClient {
  /** Checks a protocol and refuses what is out of bounds (A61). Never throws for a bad protocol: it says what is wrong. */
  check(p: ProtocolInput): Promise<ProtocolCheck>;
  /** The allocation the protocol's seed gives (A62). `invalid_query` for a protocol that does not check. */
  schedule(p: ProtocolInput): Promise<SchedulePreview>;
  /** Simulated precision for trials of a few lengths (A66). */
  precision(p: ProtocolInput, opts?: { snapshot?: SnapshotId }): Promise<PrecisionPreview>;
  /** Locks the protocol (A64) and starts the audit trail. `invalid_query` for a protocol that does not check, with the refusal or first problem. */
  lock(p: ProtocolInput): Promise<Experiment>;
  list(): Promise<ExperimentSummary[]>;
  get(id: ExperimentId): Promise<Experiment>;
  /** Each running trial's condition on `date` (default today in the vault's zone). */
  today(q?: { date?: IsoDate }): Promise<TodayAssignment[]>;
  /** Records that the day's assignment was shown; once per date. */
  shown(q: { id: ExperimentId; date: IsoDate }): Promise<void>;
  /** Records whether the assigned condition was followed on a trial day (A67); a later mark replaces an earlier one, both kept in the trail. */
  mark(q: { id: ExperimentId; date: IsoDate; adherence: Adherence }): Promise<Experiment>;
  /** Stops a trial; recorded, never hidden. */
  stop(q: { id: ExperimentId; reason?: string }): Promise<Experiment>;
  /** The readout on a snapshot (A68), interim while days remain. */
  readout(q: { id: ExperimentId; snapshot?: SnapshotId }): Promise<Readout>;
  /** Re-checks the audit trail's hashes (A64). */
  audit(id: ExperimentId): Promise<AuditCheck>;
  /** Combines trials of the same outcome (A69). `invalid_query` when their outcomes differ or fewer than two are given. */
  replication(q: { ids: ExperimentId[]; snapshot?: SnapshotId }): Promise<Replication>;
}
