/**
 * The service interfaces the UI calls. Each one is implemented by the core behind a worker
 * (real) and by `createMockMeridian()` (synthetic, for building screens before the core lands).
 *
 * Rules for both sides
 *  - Every call is async and may reject with a `CoreError`-shaped error.
 *  - Calls that read data take a snapshot (or default to HEAD) and return results stamped with
 *    the snapshot they were computed on, so the time machine (A84) and caching work.
 *  - Long operations return a handle with progress subscription and cancel.
 *  - The UI never computes statistics; if a view needs a number, ask for it here.
 */
import type {
  AiCall,
  BaselineBand,
  BodyRegionId,
  AiCallSummary,
  AiStatus,
  AskAnswer,
  AskDelta,
  AskRequest,
  Briefing,
  BriefingDelta,
  BriefingReaction,
  CoverageMap,
  DayEvent,
  DayEventKind,
  DayColumnInfo,
  DayTable,
  EvidenceReceipt,
  Fact,
  FactId,
  ImportProgress,
  ImportReceipt,
  IsoDate,
  IsoWeek,
  LogEntry,
  MetricId,
  MetricInfo,
  MetricState,
  NightDetail,
  RawPoints,
  RegionHistory,
  ReceiptId,
  ReproduceResult,
  SeriesSlice,
  Settings,
  SettingsPreview,
  SleepSession,
  SnapshotId,
  SourceId,
  SourceInfo,
  TimeRange,
  VaultInfo,
  WorkoutDetail,
  WorkoutSummary,
  ChangeGroup,
} from "./types";
import type { CsvImportRequest, CsvImportResult, CsvInput, CsvInspection, SavedCsvMapping } from "./csv";
import type { PlannerClient } from "./planner";
import type { ForecastClient } from "./forecast";
import type { ExperimentsClient } from "./experiments";
import type { InsightsClient } from "./insights";
import type { MedicationsClient } from "./medications";
import type { LabClient } from "./lab";

export type Unsubscribe = () => void;

export interface Handle<T, P> {
  readonly id: string;
  readonly done: Promise<T>;
  onProgress(cb: (p: P) => void): Unsubscribe;
  cancel(): void;
}

// ───────────────────────────────────────────────────────────── ingest

export type ImportInput =
  | { kind: "file"; file: File | Blob; name: string } // Lane A: dropped or picked file (zip or export.xml)
  | { kind: "path"; path: string }; // Lane B: a file Meridian found on disk (desktop only)

export interface IngestController {
  /** Start an import. Resolves with the receipt; never moves HEAD unless the receipt says "published". */
  importArchive(input: ImportInput): Handle<ImportReceipt, ImportProgress>;
  /** For a snapshot staged as ambiguous: record decisions, then publish. */
  decide(importId: string, decisions: { groupId: string; decision: "accept" | "keep_previous" }[]): Promise<ImportReceipt>;
  discardStaged(importId: string): Promise<void>;
  /** Change groups of a staged or published import, for the review screen and drill-downs. */
  changes(importId: string): Promise<ChangeGroup[]>;
  /** Exact records behind one change group, paged. */
  changeRecords(importId: string, groupId: string, cursor?: string): Promise<{ rows: Record<string, unknown>[]; nextCursor: string | null }>;
  /** Every import's receipt, newest first. */
  receipts(): Promise<ImportReceipt[]>;
  /** Fires when an import finishes anywhere (auto-import, Shortcut inbox, manual). */
  onImported(cb: (r: ImportReceipt) => void): Unsubscribe;
}

// ───────────────────────────────────────────────────────────── vault

export interface VaultService {
  info(): Promise<VaultInfo>;
  /** Point reads at an older snapshot (time machine) without changing HEAD. */
  setViewSnapshot(id: SnapshotId | null): Promise<void>;
  backup(destination?: string): Handle<{ path: string; bytes: number; digest: string }, { bytes: number; total: number }>;
  restore(source: string): Handle<VaultInfo, { bytes: number; total: number }>;
  settings(): Promise<Settings>;
  updateSettings(patch: Partial<Settings>): Promise<Settings>;
  /**
   * What `updateSettings(patch)` would change in the days already imported, without writing
   * anything. `columns` defaults to the sleep totals (sleep.asleep, sleep.inbed, sleep.naps,
   * sleep.nap_min). Rejects with `invalid_query` for a bad patch or an unknown column.
   */
  previewSettings(patch: Partial<Settings>, o?: { columns?: string[] }): Promise<SettingsPreview>;
  onChange(cb: (info: VaultInfo) => void): Unsubscribe;
}

// ───────────────────────────────────────────────────────────── queries

export interface SeriesQuery {
  metric: MetricId;
  range: { start: number; end: number };
  /** Desired number of bins across the range (usually the pixel width); the core picks the level. */
  targetBins?: number;
  /** Or an explicit level in seconds per bin. */
  step?: 60 | 300 | 3600 | 86400 | 604800;
  snapshot?: SnapshotId;
  align?: { kind: "sinceWake" | "sinceWorkoutEnd" | "sinceEvent"; eventKind?: DayEventKind };
}

export interface QueryClient {
  metrics(snapshot?: SnapshotId): Promise<MetricInfo[]>;
  sources(snapshot?: SnapshotId): Promise<SourceInfo[]>;
  series(q: SeriesQuery): Promise<SeriesSlice>;
  /**
   * "Your normal" for a lane, bin for bin with `series` at the same step (day or week only: a
   * daily normal stretched over hours would hide the daily rhythm). `baselineDays` (7 to 365)
   * overrides Settings for one drawer's comparison (A85).
   */
  baselineBand(q: { metric: MetricId; range: TimeRange; step: 86400 | 604800; baselineDays?: number; snapshot?: SnapshotId }): Promise<BaselineBand>;
  /** Several series in one round trip (a panel's whole query set). */
  seriesBatch(qs: SeriesQuery[]): Promise<SeriesSlice[]>;
  raw(q: { metric: MetricId; range: TimeRange; resolved?: boolean; cursor?: string; snapshot?: SnapshotId }): Promise<RawPoints>;
  days(q: { from: IsoDate; to: IsoDate; columns?: string[]; snapshot?: SnapshotId }): Promise<DayTable>;
  /** Every day-table column the snapshot has (name, unit, family, maturity), including log and coverage columns. */
  dayColumns(snapshot?: SnapshotId): Promise<DayColumnInfo[]>;
  events(q: { range: TimeRange; kinds?: DayEventKind[]; snapshot?: SnapshotId }): Promise<DayEvent[]>;
  sleepSessions(q: { from: IsoDate; to: IsoDate; includeNaps?: boolean; snapshot?: SnapshotId }): Promise<SleepSession[]>;
  night(date: IsoDate, snapshot?: SnapshotId): Promise<NightDetail>;
  workouts(q: { range: TimeRange; snapshot?: SnapshotId }): Promise<WorkoutSummary[]>;
  workout(id: string, snapshot?: SnapshotId): Promise<WorkoutDetail>;
  coverage(q: { metric: MetricId; from: IsoDate; to: IsoDate; bySource?: boolean; snapshot?: SnapshotId }): Promise<CoverageMap>;
  /**
   * Duplicate-resolution inspector (A83): which sources were present and which won, per bin.
   * `priority` replays the day with those sources first, without saving anything.
   */
  resolution(q: { metric: MetricId; date: IsoDate; priority?: SourceId[]; snapshot?: SnapshotId }): Promise<{
    bins: { start: number; present: string[]; winner: string | null; value: number }[];
    totalsBySource: Record<string, number>;
    resolvedTotal: number;
    rule: string;
  }>;
}

// ───────────────────────────────────────────────────────────── evidence

export interface EvidenceClient {
  facts(q: { week?: IsoWeek; date?: IsoDate; metric?: MetricId; snapshot?: SnapshotId }): Promise<Fact[]>;
  fact(id: FactId, snapshot?: SnapshotId): Promise<Fact>;
  /** Several facts at once, in the order asked; rejects with not_found if any id is unknown. */
  factsByIds(ids: FactId[], snapshot?: SnapshotId): Promise<Fact[]>;
  /** Each metric's week against your normal, in the order asked (Body screen, A1). */
  /**
   * Each metric's week against your normal. Pass `weeks` to get several weeks in one call: the
   * result is ordered by week as given, then by metric. Without either, the latest week.
   */
  metricStates(q: { week?: IsoWeek; weeks?: IsoWeek[]; metrics: MetricId[]; snapshot?: SnapshotId }): Promise<MetricState[]>;
  receipt(id: ReceiptId, snapshot?: SnapshotId): Promise<EvidenceReceipt>;
  reproduce(id: ReceiptId): Promise<ReproduceResult>;
}

// ───────────────────────────────────────────────────────────── briefing

export interface BriefingClient {
  /** Built from facts with templates; always available, offline, instant. */
  deterministic(week: IsoWeek, snapshot?: SnapshotId): Promise<Briefing>;
  /** Fable's version, streamed; items arrive already validated. */
  fable(week: IsoWeek, opts?: { effort?: "medium" | "high" }): Handle<Briefing, BriefingDelta>;
  saved(week: IsoWeek): Promise<Briefing | null>;
  /** Weeks that have a briefing, newest first. */
  weeks(): Promise<IsoWeek[]>;
  /** Stores your reaction to a card; a later reaction to the same card replaces it. */
  react(r: Omit<BriefingReaction, "at">): Promise<BriefingReaction>;
  reactions(week: IsoWeek): Promise<BriefingReaction[]>;
}

// ───────────────────────────────────────────────────────────── ask

export interface AskClient {
  /** Streams one answer; the handle resolves with the finished, validated answer. */
  ask(q: AskRequest): Handle<AskAnswer, AskDelta>;
  conversations(): Promise<{ id: string; title: string; updatedAt: number }[]>;
  conversation(id: string): Promise<AskAnswer[]>;
}

// ───────────────────────────────────────────────────────────── Claude and the Transparency Ledger

export interface AiClient {
  /** Whether Claude can be asked in this view; the interface hides Fable's controls when not. */
  status(): Promise<AiStatus>;
  /** Every Claude call, newest first, without payloads (PLAN.md 24.14). `from`/`to` are UTC seconds. */
  ledger(q?: { feature?: AiCall["feature"]; from?: number; to?: number }): Promise<AiCallSummary[]>;
  /** One call in full: everything Claude was given, its raw reply and every tool call. `not_found` if unknown. */
  ledgerEntry(id: string): Promise<AiCall>;
  /** Deletes one call's record whole. `not_found` if unknown. */
  forget(id: string): Promise<void>;
}

// ───────────────────────────────────────────────────────────── logs

export interface LogService {
  /**
   * Current, not withdrawn entries whose `refersTo` overlaps [start, end), plus entries about a
   * moment (start === end) that falls in [start, end); by `refersTo.start`.
   */
  list(q: { range: TimeRange; kinds?: LogEntry["kind"][] }): Promise<LogEntry[]>;
  add(e: Omit<LogEntry, "id" | "version" | "recordedAt" | "withdrawn"> & { recordedAt?: number }): Promise<LogEntry>;
  /** `invalid_query` for a withdrawn entry (restore it first) or a patch that sets `withdrawn`. */
  edit(id: string, patch: Partial<Omit<LogEntry, "id" | "version" | "withdrawn">>): Promise<LogEntry>;
  /** Every version, oldest first, withdrawals included. */
  history(id: string): Promise<LogEntry[]>;
  /** Appends a version marked `withdrawn`; the entry leaves lists and analyses. Idempotent. */
  withdraw(id: string): Promise<LogEntry>;
  /** Appends a version without the mark; undoes `withdraw`. Idempotent. */
  restore(id: string): Promise<LogEntry>;
  /**
   * The current version of every withdrawn entry, the newest `refersTo.start` first; only those
   * `list` would keep for `range` when one is given. For a "Withdrawn entries" list to restore from.
   */
  withdrawn(q?: { range?: TimeRange }): Promise<LogEntry[]>;
  /**
   * A body region's soreness episodes with nearby sessions (A3). `label` is the region's name as
   * the Atlas shows it, used in each episode's text; without it the text says "this region".
   */
  regionHistory(q: { region: BodyRegionId; label?: string; range?: TimeRange; snapshot?: SnapshotId }): Promise<RegionHistory>;
  /**
   * Reads a CSV (PLAN.md 23.3, shapes in `./csv`): its delimiter, header, row count, first five
   * rows, what each column holds, a suggested mapping and the saved mapping for this header, if
   * any. Writes nothing. `invalid_query` for an empty file or one over `CSV_LIMITS` (the message
   * says which limit, `detail.limit` names it). Everything it returns from the file is untrusted
   * text.
   */
  csvInspect(q: CsvInput): Promise<CsvInspection>;
  /**
   * Adds the CSV's rows to the log as entries with `lane: "csv"`, `recordedAt` now and
   * `refersTo` from the mapped time (wall-clock times in `zone`, default the display zone).
   * Rows an earlier import already added are counted in `present`, not added again, so
   * importing the same file twice adds nothing. Rows that cannot be read are skipped and listed
   * with a reason. `dryRun` writes nothing and says what would happen (for the mapping screen's
   * preview); `save` keeps the mapping for files with this header. Without `mapping`, the saved
   * one is used. `invalid_query` for a bad mapping, an unknown zone or a file over the limits.
   */
  csvImport(q: CsvInput & CsvImportRequest): Promise<CsvImportResult>;
  /** Saved CSV mappings, the most recently saved first. */
  csvMappings(): Promise<SavedCsvMapping[]>;
  /** Forgets a saved mapping; the entries it imported stay. `not_found` if unknown. */
  csvRemoveMapping(id: string): Promise<void>;
}

// ───────────────────────────────────────────────────────────── engine (generic method calls)

export type EngineMethod =
  | "matched_days"
  | "analogues"
  | "lag_scan"
  | "changepoints"
  | "decompose_change"
  | "within_between"
  | "robustness"
  | "counterexamples"
  | "response_curve"
  | "pattern_search"
  | "cohort_count"
  | "backtest"
  | "baseline"
  | "trend"
  | "lookalikes"
  | "relationship_map"
  | "subgroups"
  | "overlap"
  | "competing_explanations"
  | "compare_days"
  | "relate";

export interface EngineResult<T = unknown> {
  id: ReceiptId; // tool-result id, citable as [r:…]
  method: EngineMethod;
  snapshot: SnapshotId;
  version: string;
  result: T;
  summary: string; // one plain sentence
}

export interface EngineClient {
  run<T = unknown>(method: EngineMethod, params: Record<string, unknown>, opts?: { snapshot?: SnapshotId }): Handle<EngineResult<T>, { step: string }>;
}

// ───────────────────────────────────────────────────────────── the whole core

export interface MeridianCore {
  readonly mode: "real" | "mock";
  ingest: IngestController;
  vault: VaultService;
  query: QueryClient;
  evidence: EvidenceClient;
  briefing: BriefingClient;
  logs: LogService;
  engine: EngineClient;
  ask: AskClient;
  ai: AiClient;
  /** The What if? planner (F3, `contracts/planner.ts`). */
  planner: PlannerClient;
  /** Next-night forecasts, the fan and their calibration (F4, `contracts/forecast.ts`). */
  forecasts: ForecastClient;
  /** Personal experiments: protocols, schedules, the audit trail and readouts (F5, `contracts/experiments.ts`). */
  experiments: ExperimentsClient;
  /** Insights across imports, the insight inbox, saved questions and bookmarks (F5, `contracts/insights.ts`). */
  insights: InsightsClient;
  /** Your medicines and doses, counted once across Meridian and Health (`contracts/medications.ts`). */
  medications: MedicationsClient;
  /** Lab: the question workbench and the pattern tools, one query shape for all (`contracts/lab.ts`). */
  lab: LabClient;
}
