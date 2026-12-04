/**
 * Your own definitions over the day table (PLAN.md 17.5, F5): derived metrics you build (A99)
 * and the factor vocabulary of your log (X5, PLAN.md 23.4).
 *
 * A derived metric is a short formula over day-table columns, checked for units before it is
 * saved: "max(exercise.min - workout.min, 0 min) when log.campus". The grammar is in NOTES M1. A
 * saved metric becomes the day-table column `custom.<key>`, which `query.days`, `query.dayColumns`,
 * the engine's methods and experiments read like any other column. Definitions are append-only:
 * an edit, an archive or a restore writes a new version, so every version stays readable.
 *
 * The factor vocabulary lists the tags, ratings and symptoms you have logged. A merge ("cofee"
 * into "coffee") rewrites those entries' keys through `logs.edit` (each entry keeps every version),
 * rewrites saved formulas that read the merged columns, and is recorded so it can be undone. Its
 * preview says which columns and analyses would change before anything is written.
 *
 * Formulas, labels and factor names are your text: show them with `textContent`, never as HTML.
 * Everything lives in the vault under `stores/metrics/`.
 */
import type { CanonicalUnit, IsoDate, SnapshotId, UtcSeconds } from "./types";

// ───────────────────────────────────────────────────────────── derived metrics (A99)

export interface MetricInput {
  /** Your name for the metric, at most 80 characters ("Non-workout walking minutes per campus day"). */
  label: string;
  /** The formula, at most 500 characters (grammar: NOTES M1). */
  formula: string;
  /** The unit you expect the result in. When given, a formula whose result is another kind of quantity is refused. */
  unit?: CanonicalUnit;
  /** A longer note in your words, at most 500 characters. */
  description?: string;
}

/** A problem with a formula: one sentence, and where in the formula it is (character offsets, end exclusive) when it has a place. */
export interface FormulaProblem {
  message: string;
  at: { start: number; end: number } | null;
}

/** A column a formula reads. */
export interface FormulaColumn {
  id: string;
  label: string;
  unit: CanonicalUnit;
  /** The unit as text ("count/min", "kcal/m"). */
  unitText: string;
}

export interface FormulaCheck {
  ok: boolean;
  /** Each problem as a sentence; empty when `ok`. Your text is quoted as plain text. */
  problems: FormulaProblem[];
  /** The formula read back in plain words, or null when it does not parse. */
  english: string | null;
  /** The unit the column will be stored in, or null when the formula does not check. "none" with `unitText` for units outside the canonical list. */
  unit: CanonicalUnit | null;
  /** The result's unit as text ("min", "kcal/m"), or null. */
  unitText: string | null;
  /** The result's unit in words ("minutes", "kcal per metre"), or null. */
  unitWords: string | null;
  /** The columns the formula reads, in the order they first appear. */
  columns: FormulaColumn[];
}

/** Why a day has no value. */
export interface CoverageReason {
  /** "condition": the formula's `when` left the day out; "missing": a column it reads has no value that day; "undefined": the arithmetic has no answer (a division by zero). */
  kind: "condition" | "missing" | "undefined";
  days: number;
  /** For "missing", the columns that had no value. */
  columns: string[];
  /** One sentence. */
  text: string;
  /** Up to five of those days, newest first. */
  dates: IsoDate[];
}

export interface CoveragePreview {
  snapshot: SnapshotId;
  from: IsoDate;
  to: IsoDate;
  /** Days from `from` to `to`. */
  days: number;
  /** Days the metric has a value. */
  computed: number;
  /** Days without a value, grouped by why, the largest group first. Their days add up to `days − computed`. */
  reasons: CoverageReason[];
  /** "It can be computed on 6 of 14 days, from …": the summary in plain words. */
  sentence: string;
  /** The lowest, median and highest value over the computed days, in the result unit; null with no computed day. */
  summary: { low: number; median: number; high: number } | null;
  /** The last (up to) seven computed days. */
  recent: { date: IsoDate; value: number }[];
  /** Each column the formula reads, with the days it has a value. */
  inputs: { column: string; label: string; days: number }[];
}

export interface MetricPreview {
  check: FormulaCheck;
  /** Null when the formula does not check, or when there is no snapshot yet. */
  coverage: CoveragePreview | null;
}

export interface DerivedMetric {
  /** Lower-case letters, digits and "_", made from the label when you do not give one. */
  key: string;
  /** "custom.<key>": the day-table column. */
  column: string;
  label: string;
  formula: string;
  description: string | null;
  unit: CanonicalUnit;
  unitText: string;
  unitWords: string;
  english: string;
  /** The columns the formula reads. */
  reads: string[];
  /** 1 for the first save; each edit, archive, restore or merge adds one. */
  version: number;
  createdAt: UtcSeconds;
  savedAt: UtcSeconds;
  archived: boolean;
  /** What wrote this version. */
  change: "created" | "edited" | "archived" | "restored" | "reverted" | "merge" | "merge_undone";
}

// ───────────────────────────────────────────────────────────── factor vocabulary (X5)

/** The log kinds that become day-table columns (`log.<key>`), and so can be merged. */
export type FactorKind = "tag" | "rating" | "symptom";

export interface Factor {
  logKind: FactorKind;
  /** The log key as logged ("coffee"). */
  key: string;
  /** "log.<key>". */
  column: string;
  label: string;
  /** Current, not withdrawn entries. */
  entries: number;
  /** Local days with at least one entry. */
  days: number;
  first: IsoDate;
  last: IsoDate;
}

/** A spelling variant Meridian noticed; you confirm it through `mergePreview` and `merge`. */
export interface MergeSuggestion {
  logKind: FactorKind;
  from: string[];
  /** The more used of the keys. */
  into: string;
  /** Why they look like one factor, as a sentence. */
  reason: string;
}

export interface Vocabulary {
  factors: Factor[];
  suggestions: MergeSuggestion[];
}

/**
 * A merge or rename: every current entry of kind `logKind` whose key is in `from` gets the key
 * `into` (an existing key, or a new one for a rename). Keys are log keys, not columns ("cofee",
 * not "log.cofee"); `into` is at most 60 characters and is not in `from`.
 */
export interface FactorMerge {
  logKind: FactorKind;
  from: string[];
  into: string;
}

/** An analysis that reads a merged column. */
export interface AffectedAnalysis {
  kind: "metric" | "experiment";
  /** The metric's key, or the experiment's id. */
  id: string;
  label: string;
  /** The merged columns it reads. */
  reads: string[];
  /** Days whose value changes (metrics only; null for experiments, whose readout is recomputed). */
  daysChanged: number | null;
  /** True when the merge writes a new version of the metric's formula, reading `log.<into>`. */
  rewritten: boolean;
  /** True for an experiment whose protocol is locked: the merge changes data a locked analysis reads. */
  locked: boolean;
  /** One sentence. */
  text: string;
}

export interface MergePreview {
  logKind: FactorKind;
  from: string[];
  into: string;
  /** Entries whose key would change. */
  entries: number;
  /** Withdrawn entries with a merged key; they keep their key, since a withdrawn entry cannot be edited. */
  withdrawn: number;
  columns: { column: string; label: string; change: "removed" | "changed" | "created" | "unchanged"; daysBefore: number; daysAfter: number; daysChanged: number }[];
  analyses: AffectedAnalysis[];
  /** The preview in plain sentences, the most important first. */
  lines: string[];
}

export interface MergeRecord {
  /** "merge-" and 12 hex digits. */
  id: string;
  at: UtcSeconds;
  logKind: FactorKind;
  from: string[];
  into: string;
  /** Each entry the merge changed, with its key before and the version the merge wrote. */
  entries: { id: string; from: string; version: number }[];
  /** Each metric the merge rewrote, with the versions before and after. */
  metrics: { key: string; before: number; after: number }[];
  /** When it was undone, or null. */
  undoneAt: UtcSeconds | null;
}

export interface MergeUndo {
  merge: MergeRecord;
  /** Entries put back to their old key. */
  restored: number;
  /** Metrics whose formula was put back. */
  metricsRestored: number;
  /** What was left as it is, and why: an entry edited or withdrawn since the merge, a metric edited since. */
  skipped: { id: string; reason: string }[];
  lines: string[];
}

export interface MetricsClient {
  /** Checks a formula and reads it back in words. Never throws for a bad formula: it says what is wrong. */
  check(input: MetricInput): Promise<FormulaCheck>;
  /** The check and, when it passes, on how many days the metric can be computed and why not on the others (default: every day of the snapshot). */
  preview(input: MetricInput, opts?: { from?: IsoDate; to?: IsoDate; snapshot?: SnapshotId }): Promise<MetricPreview>;
  /**
   * Saves a new metric, or a new version of the one with `key`. `invalid_query` when the formula
   * does not check, when the key is taken by an archived metric (restore it instead), or when an
   * edit would break another metric that reads this one.
   */
  save(input: MetricInput & { key?: string }): Promise<DerivedMetric>;
  /** Current versions, newest saved first; archived ones only when asked. */
  list(opts?: { archived?: boolean }): Promise<DerivedMetric[]>;
  get(key: string): Promise<DerivedMetric>;
  /** Every version, oldest first. */
  history(key: string): Promise<DerivedMetric[]>;
  /** Takes the metric out of the day table (a new version); `invalid_query` while another metric reads it. */
  archive(key: string): Promise<DerivedMetric>;
  restore(key: string): Promise<DerivedMetric>;
  /** Writes a new version with an earlier version's label, formula, unit and description (unlimited undo). */
  revert(q: { key: string; version: number }): Promise<DerivedMetric>;

  /** Every logged factor with its counts, and spelling variants worth merging. */
  vocabulary(): Promise<Vocabulary>;
  /** What a merge would change, before anything is written. `invalid_query` for a merge that cannot be applied, saying why. */
  mergePreview(q: FactorMerge): Promise<MergePreview>;
  /** Applies a merge (see `FactorMerge`); returns its record. */
  merge(q: FactorMerge): Promise<MergeRecord>;
  /** Puts the merged entries and rewritten formulas back, where nothing changed them since. `invalid_query` when already undone. */
  undoMerge(id: string): Promise<MergeUndo>;
  /** Every merge, newest first. */
  merges(): Promise<MergeRecord[]>;
}
