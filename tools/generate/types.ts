/**
 * Public types of the synthetic Apple Health export generator: options, snapshot
 * specifications and the ground-truth manifest. See docs/synthetic-data.md.
 */

/** The simulated person lives here; every "local day" in the ground truth is a day in this zone. */
export const HOME_ZONE = "Australia/Sydney";

/** Unit preferences in force at export time. Apple rewrites every value of a type when one changes. */
export interface Units {
  /** Active and basal energy, workout energy, ActivitySummary. */
  energy: "kJ" | "kcal";
  /** Walking/running and cycling distance, workout distance. */
  distance: "km" | "mi";
  /** Body mass and lean body mass. */
  mass: "kg" | "lb";
  /** Sleeping wrist temperature and water temperature. */
  temperature: "degC" | "degF";
  /** Dietary water. */
  water: "mL" | "fl_oz_us";
}

export type UnitDim = keyof Units;

export const BASE_UNITS: Units = { energy: "kJ", distance: "km", mass: "kg", temperature: "degC", water: "mL" };

/** One trip away from home. Day numbers are offsets from the world's first day. */
export interface TripSpec {
  /** IANA zone of the destination. */
  zone: string;
  /** Day (home calendar) on which the outbound flight leaves. */
  departDay: number;
  /** Day (destination calendar) on which the return flight leaves. */
  returnDay: number;
  /** Flight length in hours, each way. */
  flightHours: number;
  /** Local departure hour of the outbound flight (home clock). Default 14. */
  departHour?: number;
  /** Local departure hour of the return flight (destination clock). Default 12. */
  returnHour?: number;
}

/** Watch records that reach the phone days late, so they first appear in a later export. */
export interface LateSyncSpec {
  /** Day whose Watch records are held back. */
  day: number;
  /** Held-back window, in hours after that day's local midnight. */
  fromHour: number;
  toHour: number;
  /** Day and hour (home clock) at which the Watch finally syncs. */
  syncDay: number;
  syncHour?: number;
}

/** A historical night whose sleep intervals are replaced at a later instant. */
export interface SleepCorrectionSpec {
  /** Wake day of the night. */
  day: number;
  /**
   * "stage": some intervals keep their creation, start and end dates but change stage value.
   * "times": the whole night is replaced by intervals with different boundaries and a new
   * creation date.
   */
  kind: "stage" | "times";
  /** Day and hour (home clock) at which the correction lands. */
  atDay: number;
  atHour?: number;
}

/** A scale weight that is corrected in place: same dates, different value, sync version 1 to 2. */
export interface WeightCorrectionSpec {
  /** A day on or after which the first scale reading is the wrong one. */
  day: number;
  atDay: number;
  atHour?: number;
  /** How far off the first value was, in kilograms. */
  wrongByKg: number;
}

/** A third-party source whose records for a period disappear at a later instant. */
export interface RemoveSourceSpec {
  source: "steps-app";
  /** Records starting on days [fromDay, toDay) vanish. */
  fromDay: number;
  toDay: number;
  atDay: number;
  atHour?: number;
}

/**
 * An operating system update on a planned day, in addition to the ones that happen by
 * themselves every couple of months. Each update moves the device to the next version.
 */
export interface SoftwareUpdateSpec {
  device: "watch" | "phone";
  day: number;
  hour?: number;
}

/** New Watch hardware, with a period in which the old and new Watch both write. */
export interface DeviceChangeSpec {
  /** First day on which the new Watch writes. */
  day: number;
  /** Number of days on which both write (the old one overnight, the new one in the afternoon). */
  overlapDays: number;
  hardware?: string;
}

/** A device renamed in Settings. Exports made after `atDay`/`atHour` show the new name on every record. */
export interface RenameSpec {
  device: "watch" | "phone";
  to: string;
  atDay: number;
  atHour?: number;
}

/** Planted statistical patterns. `null` switches one off. */
export interface PatternOptions {
  /** Resting heart rate steps up by `delta` beats per minute from `day` onward. */
  rhrChange: { day: number; delta: number } | null;
  /** The night after an "alcohol" tag, the nightly HRV median changes by `effect` ms. */
  alcoholHrv: { effect: number } | null;
  /** Deep sleep changes by `slope` minutes per standard deviation of daylight two days earlier. */
  lag2: { slope: number } | null;
  /**
   * Steps and walking heart rate: within each period more steps go with a lower walking heart
   * rate (`withinSlope` bpm per 1000 steps, negative), while periods with more steps have a
   * higher walking heart rate (`betweenSteps` steps and `betweenHr` bpm between alternate periods).
   */
  reversal: { periodDays: number; withinSlope: number; betweenSteps: number; betweenHr: number } | null;
  /** The mood rating is logged with probability `pBad` on bad days (rating 3 or lower) and `pGood` otherwise. */
  recordingBias: { pBad: number; pGood: number } | null;
  /**
   * The 3 pm fog rating is high (5 to 7) after nights under six hours with probability `pShort`,
   * and after longer nights with probability `pLong`.
   */
  fog: { pShort: number; pLong: number } | null;
  /**
   * Stretches of days that differ from the person's usual, for the AI evaluation set (PLAN.md
   * 28.4). Absent means none.
   */
  weekShifts?: WeekShift[];
}

/**
 * From `day` for `days` days (default 7): steps change by `amount` a day, resting heart rate by
 * `amount` bpm, or the nightly HRV by `amount` ms; or, by the night's wake day, the first
 * `amount` nights start after 1 am and the rest at a plain weekday bedtime (`late`), or the
 * first `amount` nights the watch is off its wrist (`off`).
 */
export interface WeekShift {
  day: number;
  days?: number;
  kind: "steps" | "rhr" | "hrv" | "late" | "off";
  amount: number;
}

export interface ContentOptions {
  /** A third-party sleep app writing InBed and AsleepUnspecified for the same nights. */
  sleepApp: boolean;
  /** A third-party step counter on the iPhone (priority class "other"). */
  stepsApp: boolean;
  /** A scale app writing body mass, body fat, lean mass and BMI. */
  scale: boolean;
  /** A smart water bottle writing dietary water. */
  bottle: boolean;
  /** A running app that logs some runs a second time, in the older attribute style. */
  runApp: boolean;
  /** Blood pressure correlations from a cuff. */
  bloodPressure: boolean;
  /** Fatigue and headache category records with severity values. */
  symptoms: boolean;
  /** ClinicalRecord elements with FHIR R4 lab Observation files. */
  clinical: boolean;
  audiogram: boolean;
  /** Number of ECG CSV files. */
  ecgs: number;
  /** Two record types and one element that no registry knows. */
  unknownTypes: boolean;
  /** Number of legitimately identical readings (each is written twice). */
  duplicates: number;
  /** Write a Workout's nested effort-score Record at top level as well (the DTD says Apple does). */
  workoutRecordsAlsoTopLevel: boolean;
  /** Day of one multi-sport workout with WorkoutActivity children, or null. */
  multisportDay: number | null;
  /** Write a GPX file for every outdoor workout. */
  routes: boolean;
}

export interface TimeOptions {
  trip: TripSpec | null;
  /** Wake days whose night starts after 1 am. More happen by chance. */
  lateNights: number[];
  /**
   * Day with a short sleep that starts after midnight and ends well before the main sleep. It
   * starts outside Meridian's nap window (9 am to 8 pm), so Meridian counts it as split sleep.
   */
  napAfterMidnight: number | null;
  /** Days that start with a walk across midnight and records exactly on local midnight. */
  midnightRecords: number[];
  /** Wake days whose night the Watch spent on its charger. */
  watchOffNights: number[];
  /**
   * Day ranges [from, to] (inclusive) that have data; null means every day. Days outside them
   * have no records at all, as if both devices were left in a drawer: this lets a cheap
   * fixture cover dates months apart.
   */
  dataDays: [number, number][] | null;
}

export interface EventOptions {
  lateSync: LateSyncSpec[];
  sleepCorrections: SleepCorrectionSpec[];
  weightCorrection: WeightCorrectionSpec | null;
  removeSource: RemoveSourceSpec | null;
  softwareUpdates: SoftwareUpdateSpec[];
  deviceChange: DeviceChangeSpec | null;
  /** The user renames a device; from then on every record it ever wrote carries the new name (NOTES.md E9). */
  rename: RenameSpec | null;
}

export interface WorldOptions {
  seed: number;
  /** First local day of the history, "YYYY-MM-DD". */
  startDate: string;
  /** 1 gives about 2,100 records a day. Lower values thin the high-frequency types. */
  density: number;
  content: ContentOptions;
  time: TimeOptions;
  events: EventOptions;
  patterns: PatternOptions;
  /** Produce the `logs` array (tags and ratings) in the ground truth. */
  logs: boolean;
}

/** Options as callers write them: every group may be partial. */
export interface WorldOptionsInput {
  seed?: number;
  startDate?: string;
  density?: number;
  content?: Partial<ContentOptions>;
  time?: Partial<TimeOptions>;
  events?: Partial<EventOptions>;
  patterns?: Partial<PatternOptions>;
  logs?: boolean;
}

/** One export of a world. */
export interface SnapshotSpec {
  label: string;
  /** The export happens on this day (offset from the world's first day) ... */
  day: number;
  /** ... at this home wall-clock time, "HH:MM:SS". */
  clock: string;
  /** Index of the snapshot this one is reconciled against in the ground truth. */
  previous?: number;
  units?: Partial<Units>;
  /** Number of malformed elements of each of the five kinds to inject. */
  malformed?: number;
  /** Cut export.xml in the middle of the element after this fraction of top-level elements. */
  truncateXml?: number;
  /** Size of a filler export_cda.xml, in bytes. */
  cdaFillerBytes?: number;
  /**
   * "byType": records grouped by type across the whole history (what Apple writes).
   * "chunked": grouped by type inside 28-day chunks, for very long histories.
   * Default: byType up to 800 days, chunked beyond.
   */
  order?: "byType" | "chunked";
  /** Damage applied to the zip archive. */
  zipCorrupt?: boolean;
  /** Keep only this fraction of the zip archive's bytes. */
  zipTruncate?: number;
}

/* ------------------------------------------------------------------------------------------ */
/* Ground truth                                                                                */
/* ------------------------------------------------------------------------------------------ */

/** Totals of one cumulative metric on one local day. */
export interface CumulativeTruth {
  /** What the person really did (before any device bias), in the snapshot's unit. */
  actual: number;
  /** The reference source-resolution total (see `resolveReference`). */
  resolved: number;
  /** Per source name: the sum of that source's minute bins on this day, without resolution. */
  bySource: Record<string, number>;
}

export interface SleepTruth {
  /** UTC seconds: start of the first and end of the last interval of any stage. */
  bed: number;
  wake: number;
  /** UTC seconds: start of the first and end of the last asleep interval (core, deep, REM, unspecified). */
  onset: number | null;
  finalWake: number | null;
  source: string;
  timeZone: string;
  intervals: number;
  asleepSeconds: number;
  /** Seconds per stage: core, deep, rem, awake, inBed, unspecified (absent stages are omitted). */
  seconds: Record<string, number>;
}

export interface NapTruth {
  start: number;
  end: number;
  source: string;
  asleepSeconds: number;
  afterMidnight: boolean;
}

export interface WorkoutTruth {
  type: string;
  source: string;
  start: number;
  end: number;
  durationMinutes: number;
  /** In the snapshot's distance unit; absent for workouts without distance. */
  distance?: number;
  /** Active energy in the snapshot's energy unit. */
  energy?: number;
  /** Path of the GPX file inside the archive, when there is a route. */
  route?: string;
  /** Identifier of the course; the same number means the same route was repeated. */
  routeId?: number;
  /** True for the older style with totals as attributes. */
  legacyAttributes?: boolean;
  /** True when this is a second log of a Watch workout by another app. */
  duplicateOfWatch?: boolean;
}

export interface DayTruth {
  /** Local date in the home zone. */
  date: string;
  /** Offset of this day from the world's first day. */
  day: number;
  /** 23, 24 or 25. */
  hours: number;
  /** Where the person was at local noon. */
  zone: string;
  flags: string[];
  steps: CumulativeTruth;
  distance: CumulativeTruth;
  flights: CumulativeTruth;
  activeEnergy: CumulativeTruth;
  exerciseMinutes: CumulativeTruth;
  basalEnergy: CumulativeTruth;
  /** Hours with a "stood" AppleStandHour record that starts on this day. */
  standHours: number;
  /** The main sleep session that ends (wakes) on this day, from its primary source. */
  sleep: SleepTruth | null;
  naps: NapTruth[];
  workouts: WorkoutTruth[];
  /**
   * The day's RestingHeartRate and WalkingHeartRateAverage records. Each is written once for the
   * person's day: its end falls on this date in this day's `zone` (during a trip, not always in
   * Sydney). None are written on a day with a flight.
   */
  restingHeartRate: number | null;
  walkingHeartRate: number | null;
  /** Median of the night's HRV SDNN records that start between `sleep.onset` and `sleep.finalWake` (NOTES.md D7). */
  hrvNightMedian: number | null;
  /** How many records that median is taken over. */
  hrvNightCount: number;
  /**
   * Median (not mean) of the night's respiratory-rate records that start between `sleep.onset`
   * and `sleep.finalWake` (NOTES.md D7), like `hrvNightMedian`.
   */
  respiratoryRateNight: number | null;
  /** Sum of TimeInDaylight records starting on this day, minutes. */
  daylightMinutes: number;
  /** Body mass readings starting on this day, in the snapshot's mass unit. */
  bodyMass: number[];
  /** What the ActivitySummary element for this day holds, or null when there is none. */
  activitySummary: { activeEnergy: number; exerciseMinutes: number; standHours: number } | null;
}

export interface LogEntry {
  /** UTC seconds. */
  time: number;
  kind: "tag" | "rating";
  name: string;
  value: number;
}

export interface TypeCounts {
  total: number;
  byType: Record<string, number>;
}

export interface Reconciliation {
  /** Label and export instant (UTC seconds) of the snapshot compared against. */
  previousLabel: string;
  previousExport: number;
  /** Added elements that end at or after the previous export (NOTES.md S13, S17). */
  added: TypeCounts;
  /** Added elements that ended before the previous export. `planted` counts those from the planted late-sync windows. */
  late: TypeCounts & { planted: number };
  /** Pairs of a removed and an added element with the same kind, type, source, start and end. */
  revised: TypeCounts;
  /** Removed elements with no replacement. */
  removed: TypeCounts;
  /** Elements present in both whose unit (and so value) changed with a unit preference, and nothing else. */
  unitChanged: TypeCounts;
  /** Elements present in both whose source name changed because the device was renamed (NOTES.md E9). */
  renamed: TypeCounts;
  /**
   * Workouts present in both whose route file name changed because the export offset changed.
   * Not a category of its own: the file name is left out of the comparison, like the offset,
   * so these workouts are also counted as unchanged (or under whatever else changed).
   */
  routePathChanged: number;
  /** Elements present and identical in both. */
  unchanged: number;
}

export interface PlantedRecord {
  type: string;
  source: string;
  creationDate: number;
  startDate: number;
  endDate: number;
  value: string;
  metadata?: Record<string, string>;
}

export interface MalformedTruth {
  kind: "bad-date" | "non-numeric-value" | "missing-attribute" | "unterminated-attribute" | "stray-lt";
  /** The exact text injected (one or two lines). */
  text: string;
  /** The injected text follows this many complete records of `afterType`. */
  afterType: string;
  afterCount: number;
  /** True when a well-formed record with all required attributes survives (the non-numeric value is kept as text). */
  recordKept: boolean;
  /** True when a parser can read no record from the text (the element is lost). */
  elementLost: boolean;
}

/** Facts about one rendered export.xml that are only known once it is written. */
export interface FileTruth {
  bytes: number;
  lines: number;
  /** One entry per malformed element, in file order. Line numbers start at 1. */
  malformed: { kind: string; line: number; byteOffset: number }[];
  /** Present when the XML was cut short. */
  truncated?: { completeTopLevel: number; byType: Record<string, number> };
}

export interface Truth {
  generator: { version: number };
  options: WorldOptions;
  snapshot: {
    label: string;
    /** UTC seconds. */
    exportDate: number;
    /** The value of the ExportDate element. */
    exportDateText: string;
    /** Seconds east of UTC written on every date in this export. */
    offset: number;
    units: Units;
    order: "byType" | "chunked";
    firstDate: string;
    lastDate: string;
  };
  /** Source names in resolution priority order (Watch, then iPhone, then others by name). */
  sourcePriority: string[];
  counts: {
    /** Every element under HealthData by element name, at any depth. */
    elements: Record<string, number>;
    /** Top-level elements by "Kind:type" (ActivitySummary has no type). */
    topLevel: TypeCounts;
    /** Record elements at top level, by type. */
    records: TypeCounts;
    /** Record elements nested in a Workout or a Correlation, by type. */
    nestedRecords: TypeCounts;
    /** Top-level Record elements by source name. */
    recordsBySource: Record<string, number>;
    workouts: TypeCounts;
    attachments: { routes: number; ecgs: number; clinical: number };
  };
  days: DayTruth[];
  /** Tags and ratings the person logged. These are not Apple data and are not in the XML. */
  logs: LogEntry[];
  planted: {
    daylightSaving: { date: string; hours: number; at: number }[];
    trip: { zone: string; departs: number; arrives: number; returnDeparts: number; returnArrives: number; days: string[] } | null;
    lateNights: string[];
    napAfterMidnight: { date: string; start: number; end: number } | null;
    midnightRecords: PlantedRecord[];
    watchOffNights: string[];
    duplicates: (PlantedRecord & { copies: number })[];
    unknownTypes: string[];
    unknownElements: string[];
    lateSync: { date: string; from: number; to: number; syncedAt: number; visible: boolean; records: TypeCounts }[];
    sleepCorrections: {
      date: string;
      kind: "stage" | "times";
      at: number;
      applied: boolean;
      before: PlantedRecord[];
      after: PlantedRecord[];
    }[];
    weightCorrection: { date: string; at: number; applied: boolean; before: PlantedRecord; after: PlantedRecord } | null;
    removedSource: { source: string; from: string; to: string; at: number; applied: boolean; records: TypeCounts } | null;
    sourceRename: { from: string; to: string; at: number; applied: boolean } | null;
    softwareUpdates: { device: string; at: number; version: string }[];
    deviceChange: { at: number; overlapEnds: number; oldHardware: string; newHardware: string } | null;
    repeatedRoute: { routeId: number; workouts: number } | null;
    malformed: MalformedTruth[];
    patterns: Record<string, unknown>;
  };
  reconciliation: Reconciliation | null;
  /** Filled in by `generate()` and by the CLI once export.xml has been rendered. */
  file: FileTruth | null;
}
