/**
 * Insights across imports, the insight inbox, saved questions and bookmarks (PLAN.md 20.3 and 20.6;
 * F5: A73, A76, A80, A90 and the bookmarks of B6).
 *
 * An insight is a pattern the core found in your data: a measure that moved away from your usual
 * weeks ("change"), or an outcome that differs on days after something you logged
 * ("association"). Each import re-evaluates every insight that is not retired on the new snapshot
 * and records what it decided, with the numbers it decided on. Its lifecycle:
 *
 *   candidate → shown → supported / weakened / replicated / retired
 *
 * A candidate is big enough to matter but has not passed the false-discovery check; it is shown
 * once it passes. Later imports read the weeks after it was shown (weeks that were not used to
 * find it): it replicates when they show the same thing, and retires when they rule out a
 * difference as large as your threshold. You can also dismiss or snooze an insight; it is still
 * re-evaluated, and a dismissed one comes back only when its estimate moves by more than its
 * threshold or it replicates.
 *
 * A saved question and a bookmark both store a definition: a tagged, versioned union that one
 * function runs (today an engine method with its parameters, or a day-table read). Each import
 * re-runs every saved question's current version and records the answer, saying separately
 * whether your edit (the definition) or new or revised data (the evidence) changed it. A bookmark
 * keeps the answer it was saved with, reopens exactly as saved, and can be re-run on the newest
 * snapshot with what changed.
 *
 * Everything lives in the vault under `stores/insights/`. Question text, names and labels you type
 * are untrusted text: show them with `textContent`. Every number in a sentence comes from the core.
 */
import type { CohortFilter } from "./engine";
import type { EngineMethod } from "./clients";
import type { CanonicalUnit, IsoDate, IsoWeek, Maturity, ReceiptId, Selection, SnapshotId, UtcSeconds } from "./types";

// ───────────────────────────────────────────────────────────── insights (A73, A76)

/** "ins:" + the pattern's key + "@" + where it was found (a week, or the last day read). Made by the core. */
export type InsightId = string;

export type InsightKind = "change" | "association";

/** What the evidence says (PLAN.md 20.3). */
export type InsightStatus = "candidate" | "shown" | "supported" | "weakened" | "replicated" | "retired";

/** What the inbox shows: the status, unless you dismissed or snoozed the insight. */
export type InsightState = InsightStatus | "snoozed" | "dismissed";

/** One comparison of two sets of days, in the outcome's unit (minutes for clock times). */
export interface InsightEstimate {
  /**
   * A change: the mean of the weekly means since it was found (or in the holdout) minus the mean
   * of the usual weeks before it. An association: the mean on days after the exposure minus the
   * mean on other days.
   */
  estimate: number;
  /** 95% interval for the difference. */
  low: number;
  high: number;
  /** Two-sided p-value of the difference. */
  p: number;
  /** One-sided p-value in the insight's own direction (for a holdout: does it point the same way?). */
  pSameWay: number;
  /** Weeks (a change) or days (an association) on each side: `a` the weeks since or days exposed, `b` the usual weeks or other days. */
  n: { a: number; b: number };
  /** The two means compared, in the outcome's unit: `a` since (or exposed), `b` usual (or other days). */
  means: { a: number; b: number };
  /** A change: weeks past the threshold in its direction. An association: weeks with at least one exposed day. */
  weeksSeen: number;
  /** Days the estimate rests on (for a change, the usable days in the weeks since). */
  days: number;
  /** Complete calendar weeks from `from` to `to`. */
  weeks: number;
  /** The days read. */
  from: IsoDate;
  to: IsoDate;
}

/** The false-discovery gate's decision (PLAN.md 19.8; NOTES I4). */
export interface InsightGateDecision {
  /** Cleared false-discovery control within its family, at least the threshold, on the data it was found on. */
  found: boolean;
  /** Reproduced on the complete weeks after it was found, which were not used to find it. */
  replicated: boolean;
  /** Benjamini–Hochberg q-value within its family. */
  q: number;
  /** Complete weeks of holdout so far. */
  holdoutWeeks: number;
  /** One plain sentence: where it stands and why. */
  words: string;
  /** Which rule decided: the engine's promotion gate (NOTES N37, I4). */
  rule: string;
}

/** What one import decided about one insight. */
export interface InsightEvaluation {
  at: UtcSeconds;
  snapshot: SnapshotId;
  /** The last complete day the snapshot holds (the day before its export). */
  through: IsoDate;
  /** Every day in the window: a change since the week it was found, an association over the last 120 days. */
  full: InsightEstimate | null;
  /** The days after the import that first showed it, which were not used to find it; null before it was shown. */
  holdout: InsightEstimate | null;
  /** The last four weeks, which decide whether a replicated insight still holds. */
  recent: InsightEstimate | null;
  /** The threshold used, in the outcome's unit. */
  threshold: number;
  gate: InsightGateDecision | null;
  status: InsightStatus;
  /** Why, in one plain sentence with its numbers. */
  reason: string;
}

export type InsightCause = "import" | "dismiss" | "snooze" | "restore" | "snooze_ended" | "returned" | "pin";

/** A change of what the inbox shows, with the evidence it was decided on. */
export interface InsightTransition {
  at: UtcSeconds;
  /** The import's snapshot; null for something you did. */
  snapshot: SnapshotId | null;
  from: InsightState | null;
  to: InsightState;
  cause: InsightCause;
  reason: string;
  /** The estimate the transition was decided on (null for something you did that read no data). */
  evidence: InsightEstimate | null;
}

/** The parts of an insight's score (each 0 to 1; PLAN.md 20.3). */
export interface InsightScore {
  total: number;
  /** The estimate against your threshold (1 at three times the threshold or more). */
  size: number;
  /** From the p-value and the number of days. */
  confidence: number;
  /** The share of the weeks read that point the same way. */
  robustness: number;
  /** 1 when this import found or changed it, less with each import since. */
  novelty: number;
  /** 1 when the outcome is one of your goals (Settings.goals). */
  relevance: number;
  /** 1 for something you log and can change, less for a measure that only moved. */
  actionability: number;
}

export interface InsightSummary {
  id: InsightId;
  /** The pattern: "change:hr.resting:up", "assoc:log.alcohol>hrv.night". One open insight per key. */
  key: string;
  kind: InsightKind;
  /** The family it was tested in: "week:2026-W20" (one week across the measures) or "exposure:log.alcohol" (one exposure across the outcomes). */
  family: string;
  /** Tests in that family. */
  familySize: number;
  state: InsightState;
  status: InsightStatus;
  pinned: boolean;
  /** "Resting heart rate has been higher". */
  title: string;
  /** Plain sentences with the latest numbers. */
  body: string;
  maturity: Maturity;
  outcome: { column: string; label: string; unit: CanonicalUnit };
  /** An association's exposure, with its timing rule in words. */
  exposure?: { column: string; label: string; rule: string };
  direction: "up" | "down";
  found: { snapshot: SnapshotId; at: UtcSeconds; week?: IsoWeek; through: IsoDate };
  shown: { snapshot: SnapshotId; at: UtcSeconds; through: IsoDate } | null;
  latest: InsightEvaluation;
  /** For a dismissed insight: the estimate when you dismissed it, and how far it must move to come back. */
  dismissed?: { at: UtcSeconds; estimate: number; threshold: number };
  /** For a snoozed insight: the last day of the snooze. */
  snoozedUntil?: IsoDate;
  score: InsightScore;
  /** Imports that evaluated it. */
  evaluations: number;
}

export interface Insight extends InsightSummary {
  /** Every change of what the inbox shows, oldest first. */
  transitions: InsightTransition[];
  /** What each import decided, oldest first (the newest 60). */
  history: InsightEvaluation[];
}

/** A threshold for one measure: how big a difference must be to matter to you. */
export interface InsightThreshold {
  column: string;
  label: string;
  unit: CanonicalUnit;
  /** In force: yours, or the default. */
  value: number;
  /** The default: the measure's meaningful-change floor (PLAN.md 19.1). For a weekly change the larger of half a baseline spread and this floor is used unless you set your own. */
  default: number;
  custom: boolean;
}

export interface InsightInbox {
  /** The newest snapshot the lifecycle has evaluated; null before the first import. */
  snapshot: SnapshotId | null;
  /**
   * Pinned insights first (whatever their state), then shown, supported, replicated and weakened
   * ones by score, then those retired by the newest import, so you see what ended.
   */
  insights: InsightSummary[];
  /** Saved questions you pinned, with their latest answers. */
  questions: SavedQuestionSummary[];
  /** How many insights are in each state. */
  counts: Record<InsightState, number>;
  /** Plain sentences: what the newest import changed. */
  lines: string[];
}

/** What one import did to the insights (A73). */
export interface InsightReport {
  snapshot: SnapshotId | null;
  at: UtcSeconds | null;
  /** Shown for the first time. */
  shown: InsightSummary[];
  replicated: InsightSummary[];
  retired: InsightSummary[];
  weakened: InsightSummary[];
  supported: InsightSummary[];
  /** Dismissed or snoozed insights that came back. */
  returned: InsightSummary[];
  /** New candidates, not shown yet. */
  candidates: InsightSummary[];
  /** Saved questions whose answer this import changed. */
  questions: SavedQuestionSummary[];
  lines: string[];
}

// ───────────────────────────────────────────────────────────── definitions (A80, A90)

/**
 * What a saved question or a bookmark runs: a tagged, versioned union. One function runs it
 * (`src/insights/definitions.ts`), so a new kind is one case. The Meridian query (PLAN.md 17.6)
 * joins as `{ kind: "mq"; version; query }` when it lands.
 */
export type QueryDefinition =
  /** An engine method with its parameters, run on the snapshot (`core.engine.run`). */
  | { kind: "engine"; version: 1; method: EngineMethod; params: Record<string, unknown> }
  /** Day-table columns over a date range (`core.query.days`), as a chart or table shows them. */
  | { kind: "days"; version: 1; from: IsoDate; to: IsoDate; columns: string[] };

/** Filters on days, in the engine's cohort shape: `where` rules all hold, and the day is one of `weekdays` (Monday = 0). */
export interface QueryFilters {
  where?: CohortFilter[];
  weekdays?: number[];
}

/**
 * A term the question uses and what it means (A74's definitions). `where`, when given, is the
 * rule the term stands for; for a day-table read or a cohort count it filters the days, so editing
 * it changes the definition. Words are untrusted text, at most 200 characters each.
 */
export interface QueryTerm {
  term: string;
  meaning: string;
  where?: CohortFilter[];
}

/** One run of a definition on one snapshot. */
export interface QueryAnswer {
  snapshot: SnapshotId;
  /** The last complete day of that snapshot. */
  through: IsoDate;
  /** The main number, where the definition has one (a median, a count, a difference); null otherwise. */
  value: number | null;
  unit: CanonicalUnit | null;
  /** The answer in plain words: the engine's own sentence, or what the day table shows. */
  text: string;
  /** The engine result, citable as [r:…]; absent for a day-table read. */
  receipt?: ReceiptId;
  /** The engine's result, or for a day-table read the rows: each date, whether it passed the filters, and one value per column (null when missing). */
  result: unknown;
  /** The day-table columns the definition read, and the days, for explaining what changed. */
  reads: { columns: string[]; from: IsoDate; to: IsoDate };
  /** SHA-256 of the canonical result: two answers are the same answer when these match. */
  digest: string;
}

/** What changed between two answers, by date (day-table columns only; your log is not kept per snapshot). */
export interface EvidenceDiff {
  /** Days that had no value before and have one now, in the columns read. */
  newDays: IsoDate[];
  /** Days whose value changed: the revised history. At most 60 listed, with the count in `revisedCount`. */
  revisedDays: { date: IsoDate; column: string; before: number | null; after: number | null }[];
  revisedCount: number;
  /** True when the definition reads your log, which may also have changed. */
  readsLog: boolean;
}

// ───────────────────────────────────────────────────────────── saved questions (A80)

export interface QuestionInput {
  /** Your question, in your words, at most 300 characters. */
  question: string;
  definition: QueryDefinition;
  terms?: QueryTerm[];
  filters?: QueryFilters;
}

export interface QuestionVersion {
  version: number;
  at: UtcSeconds;
  question: string;
  definition: QueryDefinition;
  terms: QueryTerm[];
  filters: QueryFilters;
  /** SHA-256 of the definition, terms and filters written canonically. */
  hash: string;
}

export interface QuestionAnswerRecord {
  version: number;
  at: UtcSeconds;
  /** "saved" when you saved it, "edit" when you changed it, "import" when an import re-ran it. */
  cause: "saved" | "edit" | "import";
  answer: QueryAnswer;
  /** Compared with the answer before. */
  changed: {
    /** Your edit changed the answer: the new version and the old one give different answers on the same snapshot. */
    definition: boolean;
    /** New or revised data changed the answer: the same version gives a different answer than before. */
    evidence: boolean;
    /** The answer before, when there is one. */
    previous: { version: number; snapshot: SnapshotId; value: number | null; text: string } | null;
    /** For an evidence change, what changed in the days read. */
    diff: EvidenceDiff | null;
  };
  /** Plain sentences. */
  lines: string[];
}

export interface SavedQuestionSummary {
  id: string;
  question: string;
  version: number;
  pinned: boolean;
  latest: QuestionAnswerRecord;
}

export interface SavedQuestion extends SavedQuestionSummary {
  current: QuestionVersion;
  versions: QuestionVersion[];
  /** Every answer recorded, oldest first. */
  answers: QuestionAnswerRecord[];
}

// ───────────────────────────────────────────────────────────── bookmarks (A90, B6)

export interface BookmarkInput {
  /** Your name for it, at most 120 characters. */
  name: string;
  /** What was on screen (PLAN.md 9.1). */
  selection: Selection;
  definition: QueryDefinition;
  filters?: QueryFilters;
  /** The snapshot to run on; default the one you are viewing (HEAD unless the time machine is open). */
  snapshot?: SnapshotId;
}

export interface BookmarkSummary {
  id: string;
  name: string;
  createdAt: UtcSeconds;
  snapshot: SnapshotId;
  kind: QueryDefinition["kind"];
  text: string;
}

export interface Bookmark extends BookmarkSummary {
  selection: Selection;
  definition: QueryDefinition;
  filters: QueryFilters;
  /** The answer as it was saved. */
  answer: QueryAnswer;
}

export interface BookmarkView {
  bookmark: Bookmark;
  /** Exactly as saved. */
  answer: QueryAnswer;
  /** Running it again on its own snapshot now gives the same answer (false when your log or a day setting changed since; the saved answer is still the one shown). */
  reproduced: boolean;
  lines: string[];
}

export interface BookmarkRerun {
  bookmark: Bookmark;
  saved: QueryAnswer;
  latest: QueryAnswer;
  /** The answers are the same. */
  same: boolean;
  /** latest − saved, where both have a main number. */
  valueChange: number | null;
  diff: EvidenceDiff;
  lines: string[];
}

// ───────────────────────────────────────────────────────────── the service

export interface InsightsClient {
  /** The inbox (A76): pinned first, then by score. Snoozes that have ended end here. */
  inbox(): Promise<InsightInbox>;
  /** Insights in the given states (default all but candidates and retired), by score. */
  list(q?: { states?: InsightState[] }): Promise<InsightSummary[]>;
  /** One insight with every transition and evaluation. `not_found` if unknown. */
  get(id: InsightId): Promise<Insight>;
  /** What an import did (default the newest evaluated one). `not_found` for a snapshot the lifecycle did not evaluate. */
  report(q?: { snapshot?: SnapshotId }): Promise<InsightReport>;
  /** Hides an insight until its estimate moves by more than its threshold or it replicates. */
  dismiss(id: InsightId): Promise<Insight>;
  /** Hides an insight until the end of `until` (today or a later date); it is still evaluated at each import. */
  snooze(q: { id: InsightId; until: IsoDate }): Promise<Insight>;
  /** Undoes a dismissal or a snooze. */
  restore(id: InsightId): Promise<Insight>;
  /** Pins or unpins an insight or a saved question, which keeps it at the top of the inbox. */
  pin(q: { id: string; pinned: boolean }): Promise<void>;
  thresholds(): Promise<InsightThreshold[]>;
  /** Sets your threshold for a measure (above 0, in its unit), or with null goes back to the default. Applies from the next evaluation on. */
  setThreshold(q: { column: string; value: number | null }): Promise<InsightThreshold[]>;

  /** Runs a definition without saving it (a preview). Default snapshot: the one you are viewing. */
  answer(q: { definition: QueryDefinition; terms?: QueryTerm[]; filters?: QueryFilters; snapshot?: SnapshotId }): Promise<QueryAnswer>;
  /** Saves a question and answers it on the newest snapshot. */
  saveQuestion(q: QuestionInput): Promise<SavedQuestion>;
  /** A new version: answered at once on the snapshot of the last answer, so an edit that changes the answer is flagged as a definition change. */
  editQuestion(q: QuestionInput & { id: string }): Promise<SavedQuestion>;
  questions(): Promise<SavedQuestionSummary[]>;
  question(id: string): Promise<SavedQuestion>;
  /** Stops monitoring a question; its answers stay in the vault's history file. */
  removeQuestion(id: string): Promise<void>;

  bookmark(b: BookmarkInput): Promise<Bookmark>;
  bookmarks(): Promise<BookmarkSummary[]>;
  /** Reopens exactly as saved. */
  openBookmark(id: string): Promise<BookmarkView>;
  /** Runs it on the newest snapshot (or `snapshot`) and says what changed. */
  rerunBookmark(q: { id: string; snapshot?: SnapshotId }): Promise<BookmarkRerun>;
  removeBookmark(id: string): Promise<void>;
}
