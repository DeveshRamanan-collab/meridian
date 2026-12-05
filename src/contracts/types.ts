/**
 * Data shapes shared by the core (ingest, store, derive, engine, evidence, planner, ai) and the UI.
 *
 * Ownership: the core thread owns this file. The UI thread asks for changes; nothing here
 * changes shape without both agreeing. Additive changes (new optional fields, new union
 * members) are always safe. Everything is plain, structured-clone-safe data so it can cross
 * a worker boundary; large numeric payloads are typed arrays so they transfer without copies.
 *
 * Conventions
 *  - Instants are UTC seconds (`UtcSeconds`). Never JS Date objects across the boundary.
 *  - Calendar days are local to the display zone and written `YYYY-MM-DD` (`IsoDate`).
 *  - Weeks start on Monday and are written `YYYY-Www` (`IsoWeek`, ISO 8601 week numbering).
 *  - Missing numeric values are `NaN` inside typed arrays and `null` in JSON objects.
 *  - Units are canonical SI-ish units (`CanonicalUnit`); display conversion is a UI concern
 *    driven by `MetricInfo.displayUnits` and `Settings.units`.
 */

// ───────────────────────────────────────────────────────────── identifiers

export type UtcSeconds = number;
export type IsoDate = string; // "2026-11-24"
export type IsoWeek = string; // "2026-W48"
export type SnapshotId = string; // "s_2026-11-30T03:12:00Z_ab12"
export type MetricId = string; // "steps", "hr", "hrv.sdnn", "sleep.asleep", "sleep.onset"
export type FactId = string; // "f:sleep.onset.week.median"
export type ReceiptId = string; // "r:sleep-onset-w48" (evidence receipt) or tool result id
export type SourceId = string; // "src:3" (source + device pair)
export type EventId = string; // "ev:sleep:2026-11-24", "ev:workout:<hash>"
export type BodyRegionId = string; // owned by the Atlas; core treats it as opaque
export type CohortId = string;
export type ViewId = string;

export interface TimeRange {
  start: UtcSeconds;
  end: UtcSeconds; // exclusive
}

/** The seven evidence kinds of PLAN.md 11.5. Every value, mark and sentence carries one. */
export type Maturity =
  | "recorded_event"
  | "device_estimate"
  | "exact_arithmetic"
  | "calculated"
  | "association"
  | "experiment_result"
  | "forecast";

export type CanonicalUnit =
  | "count"
  | "count/min"
  | "ms"
  | "s"
  | "min"
  | "kcal"
  | "m"
  | "kg"
  | "%"
  | "degC"
  | "mg/dL"
  | "mmHg"
  | "mL/(kg·min)"
  | "dBASPL"
  | "lx"
  | "clock" // minutes since local midnight, may exceed 1440 for after-midnight times
  | "score"
  | "mL"
  | "mg"
  | "W"
  | "m/s"
  | "kcal/(kg·h)" // Apple's physical effort, in METs
  | "none";

/** Version stamps carried by every derived table, fact and insight (PLAN.md 16.5 step 10). */
export interface VersionStamps {
  importer: string;
  derive: string;
  method?: string;
  formula?: string;
}

// ───────────────────────────────────────────────────────────── vault and snapshots

export type SnapshotStatus = "published" | "staged" | "ambiguous" | "incomplete" | "superseded";

export interface SnapshotInfo {
  id: SnapshotId;
  status: SnapshotStatus;
  exportDate: UtcSeconds;
  importedAt: UtcSeconds;
  archiveDigest: string; // hex SHA-256 of the archive bytes
  recordCount: number;
  typeCount: number;
  firstRecord: UtcSeconds;
  lastRecord: UtcSeconds;
  versions: VersionStamps;
}

export interface VaultInfo {
  location: "desktop" | "opfs" | "indexeddb" | "memory";
  persistent: boolean;
  path?: string;
  head: SnapshotId | null;
  snapshots: SnapshotInfo[];
  encrypted: "filevault" | "volume" | "no" | "unknown";
  bytesUsed?: number;
}

// ───────────────────────────────────────────────────────────── import

export type ImportPhase =
  | "digest" // hashing archive bytes
  | "unzip"
  | "scan" // byte scanner over export.xml
  | "attachments" // GPX, ECG, clinical JSON
  | "diff" // bucket digests vs HEAD, full parse of changed buckets
  | "stage" // writing objects
  | "derive" // rebuilding derived tables for affected days
  | "facts"
  | "review" // waiting on the user (ambiguous snapshot)
  | "publish"
  | "done"
  | "failed"
  | "cancelled";

export interface ImportProgress {
  importId: string;
  phase: ImportPhase;
  bytesRead: number;
  bytesTotal: number | null;
  records: number;
  mbPerSecond: number;
  /** Per-type record counts so far, for the Portal visualization. Keys are metric family ids. */
  familyCounts?: Record<string, number>;
  elapsedMs: number;
  message?: string; // a real step: "Comparing 1,214 month buckets with your last export"
}

/**
 * `unit_change`: every record of a type was rewritten in a new unit (NOTES.md E6).
 * `source_rename`: a device or app was renamed, so every record it wrote carries the new name (E9).
 */
export type ChangeClass =
  | "new"
  | "late_addition"
  | "revision"
  | "possible_removal"
  | "unknown_type"
  | "unit_change"
  | "source_rename";

export interface ChangeGroup {
  id: string;
  cls: ChangeClass;
  type: string; // Apple type identifier
  metric?: MetricId;
  count: number;
  range: TimeRange;
  sources: string[]; // display labels
  summary: string; // receipt wording, e.g. "14 sleep intervals on 12 Nov were revised"
  /** Only for ambiguous snapshots: the user's decision, once made. */
  decision?: "accept" | "keep_previous";
  ambiguous: boolean;
}

export interface ImportReceipt {
  importId: string;
  snapshot: SnapshotId | null; // null when refused or still staged
  previous: SnapshotId | null;
  outcome: "published" | "identical" | "staged_for_review" | "refused_incomplete" | "failed" | "cancelled";
  refusalReasons: string[];
  archiveDigest: string;
  archiveName: string;
  exportDate: UtcSeconds | null;
  durationMs: number;
  mbPerSecond: number;
  recordsScanned: number;
  malformedSkipped: number;
  changes: ChangeGroup[];
  newSources: string[];
  thinCoverageDays: IsoDate[];
  affectedDays: { from: IsoDate; to: IsoDate; count: number } | null;
  versions: VersionStamps;
  /** Plain sentence for a notification or the Portal's last frame. */
  headline: string;
}

// ───────────────────────────────────────────────────────────── metrics, sources and coverage

export type MetricKind = "cumulative" | "discrete" | "category" | "interval" | "derived";

export interface MetricInfo {
  id: MetricId;
  label: string; // "Resting heart rate"
  family: MetricFamily;
  kind: MetricKind;
  unit: CanonicalUnit;
  displayUnits: string[]; // first is the default, e.g. ["kg", "lb"]
  maturity: Maturity;
  appleTypes: string[];
  first: UtcSeconds | null;
  last: UtcSeconds | null;
  sources: SourceId[];
  /** Fraction of days in the last 90 with any sample. */
  coverage90: number;
  accuracyNote?: string;
  /** Pyramid levels available for this metric, in seconds per bin. */
  resolutions: number[];
  /** Which direction counts as better than your normal; absent when the catalogue makes no judgement. */
  better?: "higher" | "lower";
}

export type MetricFamily =
  | "activity"
  | "heart"
  | "sleep"
  | "breathing"
  | "body"
  | "mobility"
  | "environment"
  | "nutrition"
  | "mind"
  | "reproductive"
  | "workouts"
  | "logs"
  | "other";

export interface SourceInfo {
  id: SourceId;
  label: string; // "Apple Watch", "iPhone", "HidrateSpark"
  category: "watch" | "phone" | "scale" | "cuff" | "app" | "other";
  name: string; // sourceName as exported
  device?: string; // device model, without the memory address
  priority: number; // lower wins
  first: UtcSeconds;
  last: UtcSeconds;
  recordCount: number;
}

// ───────────────────────────────────────────────────────────── series and the day table

/**
 * One pyramid level for one metric over one range: fixed-width bins starting at `t0`.
 * All arrays have the same length. Bins with no samples have count 0 and NaN values.
 */
export interface SeriesSlice {
  metric: MetricId;
  snapshot: SnapshotId;
  t0: UtcSeconds;
  step: number; // seconds per bin: 60, 300, 3600, 86400 or 604800
  count: Uint32Array;
  sum: Float64Array;
  min: Float64Array;
  max: Float64Array;
  last: Float64Array;
  /**
   * 0..1, how fully the bin was recorded against how fully this measure usually is (1 = as fully
   * as usual): a 5-minute or hour bin with data is 1; a day is its hours with data against the
   * measure's usual hours a day; a week is its days' coverage against the usual days a week.
   */
  coverage: Float32Array;
  /**
   * UTC start of each bin. Local days and weeks are not all the same length (a daylight-saving
   * day has 23 or 25 hours, a travel day can be longer or shorter), so for day and week steps a
   * chart should place bin i at `starts[i]`, not at `t0 + i * step`. Always present from the real
   * core; optional so older stand-ins still type-check.
   */
  starts?: Float64Array;
  unit: CanonicalUnit;
  maturity: Maturity;
}

/**
 * "Your normal" behind a series (PLAN.md 10.4, 19.1): for each day or week bin, the median of
 * the bins before it over the baseline window, and one robust spread either side. Same bins as
 * `query.series` at that step (place bin i at `starts[i]`); NaN where the window holds too few
 * values, so the band begins once there is enough history.
 */
export interface BaselineBand {
  metric: MetricId;
  snapshot: SnapshotId;
  unit: CanonicalUnit;
  t0: UtcSeconds;
  step: 86400 | 604800;
  starts: Float64Array;
  /** The median of the window: a daily or weekly total for summed measures, else the mean. */
  center: Float64Array;
  low: Float64Array;
  high: Float64Array;
  /** The baseline window used, in days. */
  windowDays: number;
  /** How the band was made, in words, for the evidence drawer and the lane's tooltip. */
  words: string;
}

/** Raw points for a short range (below a day), already source-resolved unless asked otherwise. */
export interface RawPoints {
  metric: MetricId;
  snapshot: SnapshotId;
  t: Float64Array; // UTC seconds
  dur: Float32Array; // seconds, 0 for instants
  v: Float64Array;
  source: Uint16Array; // index into `sources`
  sources: SourceId[];
  kept: Uint8Array; // 1 if this point won source resolution, 0 if overridden by a higher priority
  /**
   * The fraction of each point's value that counted after source resolution. Equal to `kept`:
   * a cumulative record now counts whole or not at all (NOTES D16), so Σ v × share over the
   * records inside a day is the day's total.
   */
  share: Float64Array;
  nextCursor: string | null;
}

export interface DayColumnInfo {
  id: string; // "steps", "sleep.asleep", "hr.resting", "log.fog", "cov.heart"
  label: string;
  unit: CanonicalUnit;
  family: MetricFamily;
  maturity: Maturity;
}

/** Columnar day table: one row per local day, `dates[i]` labels row i of every column. */
export interface DayTable {
  snapshot: SnapshotId;
  dates: IsoDate[];
  columns: Record<string, Float64Array>;
  info: DayColumnInfo[];
}

export interface CoverageMap {
  metric: MetricId;
  from: IsoDate;
  /** Samples per hour per day: hours[day * 24 + hour]. */
  hours: Uint16Array;
  days: number;
  bySource?: Record<SourceId, Uint16Array>;
}

// ───────────────────────────────────────────────────────────── events: nights, workouts, logs

export type SleepStage = "in_bed" | "asleep" | "core" | "deep" | "rem" | "awake";

export interface SleepInterval {
  start: UtcSeconds;
  end: UtcSeconds;
  stage: SleepStage;
  source: SourceId;
}

export interface SleepSession {
  id: EventId;
  date: IsoDate; // the night's label under the sleep date rule (wake date for main sleep)
  kind: "main" | "nap" | "split";
  start: UtcSeconds;
  end: UtcSeconds;
  inBedMin: number | null;
  asleepMin: number | null;
  stagesMin: Partial<Record<SleepStage, number>>;
  awakenings: number;
  wasoMin: number | null;
  efficiency: number | null; // 0..1
  onsetClock: number | null; // minutes since local midnight of the evening before, may exceed 1440
  wakeClock: number | null;
  primarySource: SourceId;
  intervals: SleepInterval[];
}

export interface WorkoutSummary {
  id: EventId;
  activity: string; // "running", "traditionalStrengthTraining", "climbing"
  label: string;
  start: UtcSeconds;
  end: UtcSeconds;
  durationMin: number;
  energyKcal: number | null;
  distanceM: number | null;
  avgHr: number | null;
  maxHr: number | null;
  effort: number | null;
  indoor: boolean | null;
  hasRoute: boolean;
  source: SourceId;
  mergedFrom?: EventId[];
}

export interface WorkoutDetail extends WorkoutSummary {
  hrCurve: { t: Float64Array; v: Float64Array }; // 30-second bins
  events: { type: string; at: UtcSeconds; durationS?: number }[];
  statistics: { type: string; sum?: number; avg?: number; min?: number; max?: number; unit: CanonicalUnit }[];
  zones?: { minimum?: number; maximum?: number; durationMin: number }[];
  route?: { lat: Float64Array; lon: Float64Array; ele: Float32Array; t: Float64Array };
  strength?: { exercise: string; sets: { reps?: number; loadKg?: number }[] }[];
}

export interface NightDetail {
  session: SleepSession | null;
  naps: SleepSession[];
  overnight: {
    hrMedian: number | null;
    hrvMedian: number | null;
    respiratory: number | null;
    wristTempDev: number | null;
    spo2: number | null;
  };
  nextDayLogs: LogEntry[];
  facts: FactId[];
}

export type DayEventKind =
  | "sleep"
  | "nap"
  | "workout"
  | "hr_notification"
  | "irregular_rhythm"
  | "ecg"
  | "symptom"
  | "meal"
  | "checkin"
  | "tag"
  | "life_event"
  | "chapter"
  | "travel"
  | "device_change"
  | "experiment"
  | "calendar";

export interface DayEvent {
  id: EventId;
  kind: DayEventKind;
  start: UtcSeconds;
  end: UtcSeconds;
  label: string;
  maturity: Maturity;
  ref?: string; // id of the session, workout or log entry this points to
}

export type LogKind = "rating" | "symptom" | "tag" | "note" | "meal" | "strength" | "climb" | "study" | "life_event" | "soreness" | "dose";

export interface LogEntry {
  id: string;
  version: number;
  kind: LogKind;
  key: string; // "fog", "energy", "mood", "caffeine", a tag name
  value: number | string | null;
  recordedAt: UtcSeconds;
  refersTo: TimeRange;
  note?: string;
  lane: "app" | "shortcut" | "inbox" | "csv";
  /**
   * A soreness pin (kind "soreness"): where on the body, how strong and what it felt like. The
   * entry's `value` repeats the intensity so lists and charts can treat it like a rating.
   */
  pin?: SorenessPin;
  /**
   * A medicine dose you recorded (kind "dose", `contracts/medications.ts`): `key` is the medicine's
   * id, `value` the amount or null, and `refersTo` the moment it was taken or skipped.
   */
  dose?: { status: "taken" | "skipped"; unit?: string };
  /**
   * Set on the version that withdrew the entry (`logs.withdraw`). A withdrawn entry leaves lists,
   * analyses and the day frame; `history` still shows every version, and `logs.restore` brings it
   * back with a new version.
   */
  withdrawn?: true;
}

export interface SorenessPin {
  region: BodyRegionId;
  /** A point on the Atlas surface in model coordinates, when the pin was placed precisely. */
  point?: [number, number, number];
  /** 0 to 10. */
  intensity: number;
  type: "ache" | "tight" | "sharp" | "stiff" | "tender" | "other";
}

/**
 * One body region's soreness over time (PLAN.md 15, A3): its pins grouped into episodes, the
 * sessions near each episode and how long it took to reach a symptom-free entry.
 */
export interface RegionHistory {
  region: BodyRegionId;
  /** Oldest first. */
  episodes: RegionEpisode[];
  /** Sessions that started this many hours before an episode's first pin, or during it, are listed beside it (72). */
  windowHours: number;
  /** A week without a pin for the region ends an episode that no symptom-free pin closed: this many days (7). */
  gapDays: number;
  /** Always "A workout label cannot tell which muscle was loaded.": show it beside the sessions. */
  note: string;
}

/**
 * An episode starts at a pin with intensity above 0 and ends at the first later pin of the same
 * region with intensity 0 (symptom-free). A pin more than `REGION_EPISODE_GAP_DAYS` (7) after
 * the episode's last pin starts a new episode, and the old one stays unresolved.
 */
export interface RegionEpisode {
  /** `refersTo.start` of the first pin. */
  start: UtcSeconds;
  /** `refersTo.end` of the last pin in the episode (the symptom-free one when resolved). */
  end: UtcSeconds;
  /** The region's pins in this episode, oldest first, the symptom-free pin included. */
  entries: LogEntry[];
  /** Highest intensity in the episode, 1 to 10. */
  peak: number;
  /** `refersTo.start` of the symptom-free pin, or null while none has been logged. */
  resolvedAt: UtcSeconds | null;
  /** (resolvedAt − start) in days to one decimal, or null while unresolved. */
  daysToSymptomFree: number | null;
  /** Sessions that started in the 72 hours before the first pin, or during the episode. */
  sessions: RegionSession[];
  /** One plain paragraph saying the above; render with textContent. */
  text: string;
}

export interface RegionSession {
  /** A workout's event id, or a log entry id for a strength or climbing entry. */
  id: string;
  source: "workout" | "log";
  /** The workout's label ("Climbing", "Strength training"), or the log entry's key as words ("Bouldering"). */
  label: string;
  /**
   * What you wrote in the Log about this session (the exercises, the climbs), from a strength or
   * climbing entry at the same time. Untrusted text: render with textContent.
   */
  detail?: string;
  /** The log entry that `detail` came from, when the session is a workout. */
  logId?: string;
  start: UtcSeconds;
  end: UtcSeconds;
  minutes: number;
  /** Hours from the session's start to the episode's first pin; negative when it came after. */
  hoursBefore: number;
}

// ───────────────────────────────────────────────────────────── evidence

export interface Fact {
  id: FactId;
  label: string;
  /** Display string already rounded as shown ("00:52", "7 h 12 min", "62"); the validator compares against this. */
  value: string;
  /** Machine value in canonical units, for charts and comparisons. */
  raw: number | null;
  unit: CanonicalUnit;
  kind: Maturity;
  /**
   * How the value compares with your normal. `per` is the span that `raw` and `baselineRaw`
   * each cover: "week" for weekly totals (7 workouts a week), "day" for daily or nightly values
   * and their medians. Draw `baselineRaw` only against bins of the same span.
   */
  comparison?: { baseline: string; baselineRaw: number | null; per: "day" | "week"; window: string; rule: string; delta?: string; z?: number };
  n: { days?: number; nights?: number; of?: number; samples?: number };
  coverage: number | null;
  sources: string[];
  exclusions: string[];
  snapshot: SnapshotId;
  versions: VersionStamps;
  receipt: ReceiptId;
  /** Where the fact applies: a week, a day, a range. */
  scope: { week?: IsoWeek; date?: IsoDate; range?: TimeRange };
  metric?: MetricId;
  /** True when the meaningful-change threshold was crossed against the baseline. */
  meaningful?: boolean;
  direction?: "up" | "down" | "flat";
}

export interface EvidenceReceipt {
  id: ReceiptId;
  factId?: FactId;
  title: string;
  formulaWords: string;
  formulaSymbols?: string;
  sources: { label: string; records: number }[];
  recordCount: number;
  distinctDays: number;
  coverageByDay: { date: IsoDate; coverage: number }[];
  exclusions: { reason: string; count: number }[];
  snapshot: SnapshotId;
  versions: VersionStamps;
  /** Serializable query that reproduces the computation (Meridian Query, PLAN.md 17.6). */
  query: unknown;
}

export interface ReproduceResult {
  receipt: ReceiptId;
  identical: boolean;
  before: string;
  after: string;
  diff?: string;
}

// ───────────────────────────────────────────────────────────── briefing

export interface BriefingItem {
  title: string;
  body: string; // text with [f:…]/[r:…] citations
  ids: string[];
  maturity: Maturity;
  contraryExample?: { date: IsoDate; body: string; ids: string[] };
  /** `step` is the bin to draw: "week" when the item's fact is a weekly total, so its baseline lines up. */
  chart?: { metric: MetricId; from: IsoDate; to: IsoDate; overlay: string | null; step: "day" | "week" };
  confidence: "low" | "medium" | "high";
}

export interface Briefing {
  week: IsoWeek;
  snapshot: SnapshotId;
  origin: "deterministic" | "fable" | "fallback_model";
  model?: string;
  headline: string;
  coverageNote: string | null;
  changed: BriefingItem[];
  heldUp: { insightId: string; status: "supported" | "weakened" | "replicated" | "retired"; body: string; ids: string[] }[];
  planVsActual: { body: string; ids: string[] } | null;
  measureNext: { question: string; smallestInput: string; why: string; ids: string[] }[];
  experimentSuggestion: { question: string; conditions: string[]; outcome: string; durationDays: number } | null;
  questionsForYou: string[];
  /** Sentences the validator removed, with the reason; the raw reply is in the Transparency Ledger. */
  removed: { text: string; reason: string }[];
  ledgerId?: string;
  createdAt: UtcSeconds;
}

/** Streaming delta while Fable writes; `item` arrives complete and already validated. */
export type BriefingDelta =
  | { type: "status"; text: string }
  | { type: "headline"; text: string }
  | { type: "item"; section: "changed" | "heldUp" | "measureNext"; index: number; item: BriefingItem }
  | { type: "removed"; text: string; reason: string }
  | { type: "done"; briefing: Briefing }
  | { type: "error"; code: string; message: string };

/** A metric's week against your normal, for the Body screen and the Week cards. */
export interface MetricState {
  metric: MetricId;
  week: IsoWeek;
  /** The week's typical value, in the day column's own unit. */
  value: number | null;
  /** Your normal before this week, in the same unit. */
  baseline: number | null;
  /** value − baseline, in the same unit. */
  deviation: number | null;
  /** The deviation in units of your usual week-to-week spread. */
  z: number | null;
  /** 0..1, share of the week's days with data. */
  coverage: number;
  /** Better or worse than your normal; absent when the catalogue makes no judgement or nothing changed meaningfully. */
  verdict?: "better" | "worse";
  /** "Resting heart rate 52 bpm, 2 below your normal". */
  label: string;
  /** The fact that backs the numbers, citable as [f:…]. */
  factId: FactId | null;
}

export type BriefingReactionKind = "useful" | "already_knew" | "wrong" | "tell_me_more" | "snooze";

/** Your reaction to one briefing card (PLAN.md 10.1); the next briefing reads them. */
export interface BriefingReaction {
  week: IsoWeek;
  /**
   * The card: "headline", "changed:<the card's first id>" (its first fact or engine result id,
   * which stays the same when the briefing is written again), "heldUp:<insightId>" or
   * "measureNext:<index>". One reaction is kept per week, origin and item.
   */
  item: string;
  /** Which briefing the card was on: the computed one (default) or Claude's. */
  origin?: "deterministic" | "fable";
  /** The card's title when the person reacted, so Claude's memory can say which card (200 characters at most). */
  title?: string;
  reaction: BriefingReactionKind;
  note?: string;
  /** For "snooze": the metric to leave out, and until when. */
  snooze?: { metric: MetricId; until: IsoDate };
  at: UtcSeconds;
}

// ───────────────────────────────────────────────────────────── ask (PLAN.md 10.8)

export type AskMode = "fable" | "fable_deep" | "offline";

/** A term the answer defined before running a query, which you can edit and ask again (A74). */
export interface AskDefinition {
  term: string; // "late"
  meaning: string; // "workout ending after 8 pm"
}

export interface AskRequest {
  question: string;
  /** Default "fable"; "offline" uses the local grammar and needs no network. */
  mode?: AskMode;
  /** Continue an earlier conversation. */
  conversationId?: string;
  /** What is on screen, so "this week" and "that spike" resolve. */
  selection?: Selection;
  /** Edited definitions from a previous answer, to run the same question again under them. */
  definitions?: AskDefinition[];
  effort?: "medium" | "high" | "xhigh";
}

export interface AskAnswer {
  id: string;
  conversationId: string;
  question: string;
  mode: AskMode;
  model?: string;
  /** Text with [f:…]/[r:…] citations, already validated. */
  body: string;
  ids: string[];
  /** The queries the answer ran, in plain English with their definitions. */
  queries: { plain: string; definitions: AskDefinition[]; receipt?: ReceiptId }[];
  /** Charts the app draws inline. */
  /** `step` as on `BriefingItem.chart`: "week" when the answer's fact is a weekly total; absent means "day". */
  charts: { metric: MetricId; from: IsoDate; to: IsoDate; overlay: string | null; step?: "day" | "week" }[];
  /** "Go to" chips that apply a selection. */
  goTo: { label: string; selection: Partial<Selection> }[];
  /** Sentences the validator removed, with the reason. */
  removed: { text: string; reason: string }[];
  /** True when a fallback model answered (labelled in the interface). */
  fallback: boolean;
  /**
   * The Transparency Ledger's record of the Claude call behind this answer: Claude's answer, or
   * the failed call before an offline answer. Absent when Claude was not asked.
   */
  ledgerId?: string;
  createdAt: UtcSeconds;
}

export type AskDelta =
  | { type: "status"; text: string }
  | { type: "query"; plain: string; definitions: AskDefinition[] }
  | { type: "text"; text: string }
  | { type: "chart"; chart: AskAnswer["charts"][number] }
  | { type: "removed"; text: string; reason: string }
  | { type: "done"; answer: AskAnswer }
  | { type: "error"; code: string; message: string };

// ───────────────────────────────────────────────────────────── Claude and the Transparency Ledger (PLAN.md 24)

/** Whether Claude can be asked in this view (the page's `sample` capability). */
export interface AiStatus {
  /** False: no Claude here (a saved copy, not granted, the demo); the deterministic briefing and offline Ask stand alone. */
  claude: boolean;
  /** Claude can call the read-only data tools while it writes. */
  tools: boolean;
  /** The model the R lane asks for. */
  model: string;
}

/** One read-only tool call during a Claude call, with the result exactly as Claude received it. */
export interface AiToolCall {
  /** The id Claude may cite ("r:tool:1a2b3c4d" or an engine receipt id); empty for an error. */
  id: string;
  name: string;
  input: unknown;
  /** JSON, or "error: …"; empty once older than the retention period. */
  result: string;
  bytes: number;
}

/** One Claude call in the Transparency Ledger (PLAN.md 24.14). */
export interface AiCall {
  id: string;
  at: UtcSeconds;
  lane: "R";
  feature: "briefing" | "ask";
  /** The week, or the conversation id, the call belongs to. */
  subject: string;
  modelRequested: string;
  /** The model that answered when it is the one requested; null when another model answered or the call failed. */
  modelApplied: string | null;
  tierApplied: string | null;
  effort: string;
  inputBytes: number;
  outputBytes: number;
  /** Everything Claude was given; null once older than the retention period (90 days). */
  payload: string | null;
  /** The raw reply (or the part kept after a failure); null once older than the retention period. */
  reply: string | null;
  tools: AiToolCall[];
  /** "ok", "invalid_reply", or the platform's error code ("rate_limited", "not_granted", "cancelled", …). */
  outcome: string;
  /** Sentences the validator removed before anything was shown. */
  removed: number;
  /** Data sections shortened to fit the input cap. */
  trimmed: string[];
}

/** A ledger row without the large fields. */
export type AiCallSummary = Omit<AiCall, "payload" | "reply" | "tools"> & {
  toolCount: number;
  /** The payload and reply were blanked after the retention period. */
  expired: boolean;
};

// ───────────────────────────────────────────────────────────── selection (PLAN.md 9.1)

export interface EventRef {
  kind: DayEventKind;
  id?: EventId;
}

export interface EntityRef {
  kind: "night" | "workout" | "log" | "claim" | "scenario" | "experiment" | "fact" | "day";
  id: string;
}

export interface Selection {
  snapshot: SnapshotId;
  ranges: TimeRange[];
  focus?: UtcSeconds;
  alignment: "clock" | "sinceWake" | "sinceWorkoutEnd" | "sinceEvent";
  alignAnchor?: EventRef;
  region?: BodyRegionId;
  metrics: MetricId[];
  cohort?: CohortId;
  entity?: EntityRef;
  origin: { view: ViewId; gesture: "brush" | "click" | "keyboard" | "query" | "link" };
}

// ───────────────────────────────────────────────────────────── settings

export interface Settings {
  displayZone: string; // IANA, default "Australia/Sydney"
  weekStart: 1 | 7; // 1 Monday (default), 7 Sunday
  sleepDateRule: "wake_date" | "start_date";
  napWindow: { earliestMin: number; latestMin: number; maxHours: number };
  units: Record<string, string>; // metric id -> display unit
  sourcePriority: SourceId[];
  baselineDays: 28 | 60 | 90;
  fullDataMode: boolean;
  goals: ("sleep" | "energy_fog" | "training")[];
  /** The person's goals in their own words (first run, step 4). Untrusted text: render with textContent. At most 2000 characters. */
  goalsInOwnWords: string;
  /**
   * Ask Claude for the week's briefing right after an import publishes (PLAN.md 9 step 5: the
   * computed briefing shows first and Claude's streams in on top). Default true; off, Claude is
   * asked only when the person asks.
   */
  briefAfterImport: boolean;
  reducedMotion: "system" | "on" | "off";
}

/**
 * What a settings change would do to the days already in the vault, before it applies
 * (PLAN.md 8 "Sleep date rule", A16, F1 acceptance test 8). Nothing is written. Applying the same
 * patch with `updateSettings` gives exactly the "after" values.
 */
export interface SettingsPreview {
  /** The settings that would apply, validated as `updateSettings` validates them. */
  settings: Settings;
  /** False when the change leaves every day as it is (units, goals, motion, baseline, full-data mode); the lists below are then empty. */
  rederives: boolean;
  /** The days compared: HEAD's first day to its last complete day. Empty strings without a snapshot. */
  from: IsoDate | "";
  to: IsoDate | "";
  /** The day-table columns compared. */
  columns: string[];
  /** Sleep sessions (naps included) whose date or kind would change, oldest first. `null` where the session exists on one side only. */
  sessions: {
    start: UtcSeconds;
    end: UtcSeconds;
    /**
     * Local clock offsets at `start` and `end`, in minutes east of UTC, in the zone the night is
     * dated in (under the settings that would apply; today's where the session exists today only).
     * Show the clock times with these to show the clock where the person slept. Always present
     * from both cores; optional so older stand-ins still type-check.
     */
    startOffsetMinutes?: number;
    endOffsetMinutes?: number;
    before: { date: IsoDate; kind: SleepSession["kind"] } | null;
    after: { date: IsoDate; kind: SleepSession["kind"] } | null;
  }[];
  /** Every day and compared column whose value would change, by date then column. NaN where the day has no value. */
  days: { date: IsoDate; column: string; before: number; after: number }[];
  /**
   * Weekly totals (the sum of a column's day values) that would change. Weeks are those of the
   * settings that would apply, labelled by their first day; `before` sums today's day values
   * over the same dates. NaN where the week has no value.
   */
  weeks: { weekStart: IsoDate; column: string; before: number; after: number }[];
}

// ───────────────────────────────────────────────────────────── errors

export type CoreErrorCode =
  | "no_snapshot"
  | "not_found"
  | "cancelled"
  | "stale_snapshot"
  | "invalid_query"
  | "storage_unavailable"
  | "permission_denied"
  | "internal";

export interface CoreError {
  code: CoreErrorCode;
  message: string;
  detail?: unknown;
}
