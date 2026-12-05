/**
 * The real `MeridianCore`, in process: the vault, the importer, derive and its cache, the query
 * functions, the evidence system, the deterministic briefing, your log, settings, backup and
 * restore, behind the same contract the mock implements (src/contracts/clients.ts). The engine
 * worker hosts it and the UI talks to it through the contract; tests call it directly under Node.
 *
 * Plain TypeScript with no DOM: everything it touches comes in through `CoreOptions` (a vault
 * file system, a backup folder, a clock), so `src/platform/` decides where those live.
 */
import { forecastClient } from "../../forecast/client";
import { labClient } from "../../lab/client";
import { experimentsClient } from "../../experiments/client";
import { insightsClient } from "../../insights/client";
import { medicationsService, PairStore } from "../../medications/service";
import { MedicationStore } from "../../medications/store";
import { loadActualWeek, planVersusActual } from "../../planner/actual";
import { plannerClient } from "../../planner/client";
import { FORECAST_VERSION } from "../../planner/forecast";
import { PLANNER_VERSION, SavedPlanStore } from "../../planner/saved";
import { mondayOf } from "../../planner/time";
import type { MeridianCore, SeriesQuery, Unsubscribe } from "../../contracts/clients";
import type {
  AskAnswer,
  AskDelta,
  Briefing,
  BriefingDelta,
  BriefingReaction,
  BriefingReactionKind,
  CoreError,
  DayEventKind,
  DayTable,
  ImportProgress,
  ImportReceipt,
  IsoWeek,
  MetricId,
  MetricInfo,
  Settings,
  SettingsPreview,
  SnapshotId,
  WorkoutSummary,
  SnapshotInfo,
  VaultInfo,
  UtcSeconds,
} from "../../contracts/types";
import type { EngineClient } from "../../contracts/clients";
import { DERIVE_VERSION, deriveSnapshot, metricInfo, type Derived, type DeriveSettings } from "../../derive/derive";
import { thinCoverageDays } from "../../derive/thin";
import { loadMetricDetail, readDerivedCache, writeDerivedCache } from "../../derive/cache";
import { bandQueryProblem, bandsTotals, baselineBand, wideStart } from "../../derive/band";
import { DAY_METRICS, DAY_STEPS, dayMetricIds, dayMetricInfo, daySeries, isDayMetric } from "../../derive/daymetrics";
import { compareSides, PREVIEW_COLUMNS, type PreviewSide } from "../../derive/preview";
import * as Q from "../../derive/query";
import { buildBriefing, FABLE_MODEL } from "../../evidence/briefing";
import { Evidence, planWeekCheck, type PlanWeekCheck } from "../../evidence/facts";
import { evidenceInputFromDerived } from "../../evidence/fromDerived";
import { checkRegionQuery, regionHistory, regionWorkoutRange } from "../../evidence/region";
import { metricStates, planAnswer, type StatesSource } from "../../evidence/states";
import type { ByteSource } from "../../ingest/zip";
import { MemoryFs, readJson, writeAtomic, type VaultFs } from "../../store/fs";
import { decideStaged, discardStaged as discardStagedImport, importArchive as runImport, IMPORTER_VERSION } from "../../store/importer";
import { csvLogService } from "../../store/csv-logs";
import { LogStore } from "../../store/logs";
import type { SnapshotManifest } from "../../store/manifest";
import { applySettingsPatch, deriveSettingsOf, loadSettings, rederives, saveSettings } from "../../store/settings";
import { Vault } from "../../store/vault";
import { coreError, isCoreError } from "../../util/errors";
import { parseDateOrThrow } from "../../util/format";
import { createHandle } from "../../util/handle";
import { dayStartUtc, isoDate, offsetAt } from "../../util/tz";
import { openVaultFormat } from "../../store/format";
import { backupVault, restoreVault } from "./backup";
import { ENGINE_RECEIPT_PREFIX, realEngine, type EngineReceipts } from "./engine";
import { weekSections, weekWords } from "./payload";
import { fableAsk, fableBriefing, type FableCall } from "../../ai/fable";
import { Ledger, summaryOf } from "../../ai/ledger";
import { askPrompt, briefingPrompt } from "../../ai/prompt";
import { MAX_PROMPT_BYTES, type Sampler, type SamplerInfo } from "../../ai/sampler";
import { dataTools } from "../../ai/tools";
import { citableFromFact } from "../../evidence/validate";

export interface CoreOptions {
  /** The vault's folder. */
  fs: VaultFs;
  /** Where backups are written and read; default an in-memory folder (tests and previews). */
  backups?: VaultFs;
  location?: VaultInfo["location"];
  persistent?: boolean;
  path?: string;
  encrypted?: VaultInfo["encrypted"];
  /** UTC seconds now. Default the wall clock. */
  now?: () => number;
  /** Display zone of a new vault. Default Australia/Sydney. */
  zone?: string;
  /** The statistics engine. Default: the built-in engine (`src/workers/core/engine.ts`) in this worker. */
  engine?: (ctx: EngineContext) => EngineClient & Partial<EngineReceipts>;
  /** Reads a file Meridian found on disk (import lane B); without it such imports are refused. */
  openPath?: (path: string) => Promise<{ source: ByteSource; name: string }>;
  /** Claude through the artifact's `sample` capability (lane R); without it Fable's briefing and Ask reject and Ask answers offline. */
  sample?: Sampler;
  /** The model versions stamped on saved plans and forecast records (a test acts out a model update by changing them). */
  models?: { planner?: string; forecast?: string; nightForecast?: string };
}

/** What the engine sees of the core: the derived snapshot and evidence it runs on. */
export interface EngineContext {
  snapshotFor(id?: SnapshotId): Promise<SnapshotId>;
  derived(id: SnapshotId): Promise<Derived>;
  evidence(id: SnapshotId): Promise<Evidence>;
  settings(): Settings;
  now(): number;
  /** Bumped on every log write: results built on the log's columns are keyed by it. */
  logsVersion(): number;
  /** The vault, where the engine keeps its newest results (absent: this session only). */
  fs?: VaultFs;
}

const STEPS = [60, 300, 3600, 86400, 604800];
const MAX_BINS = 20000;
const RAW_MAX_SPAN = 90000;
const DAYS_MAX = 4000;
const EVENT_KINDS: DayEventKind[] = ["sleep", "nap", "workout", "hr_notification", "irregular_rhythm", "ecg", "symptom", "meal", "checkin", "tag", "life_event", "chapter", "travel", "device_change", "experiment", "calendar"];
const REACTIONS: BriefingReactionKind[] = ["useful", "already_knew", "wrong", "tell_me_more", "snooze"];
const REACTIONS_PATH = "stores/reactions.json";
const CONVERSATIONS_PATH = "stores/conversations.json";

/** Errors from the store and derive layers in the contract's codes. */
function asCoreError(e: unknown): CoreError {
  if (e instanceof Q.QueryError) return coreError(e.code === "not_found" ? "not_found" : e.code === "not_loaded" ? "internal" : "invalid_query", e.message);
  if (isCoreError(e)) {
    const known = ["no_snapshot", "not_found", "cancelled", "stale_snapshot", "invalid_query", "storage_unavailable", "permission_denied", "internal"];
    return known.includes(e.code) ? coreError(e.code, e.message, e.detail) : coreError("internal", e.message);
  }
  return coreError("internal", e instanceof Error ? e.message : String(e));
}

async function guard<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw asCoreError(e);
  }
}

function blobSource(file: Blob): ByteSource {
  return { size: file.size, read: async (o, l) => new Uint8Array(await file.slice(o, Math.min(file.size, o + l)).arrayBuffer()) };
}

function snapshotInfo(m: SnapshotManifest): SnapshotInfo {
  return {
    id: m.id,
    status: m.status,
    exportDate: m.exportDate,
    importedAt: m.importedAt,
    archiveDigest: m.archive.digest,
    recordCount: m.recordCount,
    typeCount: m.typeCount,
    firstRecord: m.firstRecord,
    lastRecord: m.lastRecord,
    versions: m.versions,
  };
}

export async function openMeridian(o: CoreOptions): Promise<MeridianCore> {
  const now = o.now ?? (() => Math.floor(Date.now() / 1000));
  // The format stamp first, before anything else reads or writes the vault: a vault saved by a
  // newer Meridian is refused untouched, an unstamped one is stamped, an older one is upgraded
  // (NOTES.md S49 to S52).
  await openVaultFormat(o.fs, { now: now() });
  let vault = await Vault.open(o.fs);
  // Undo what an import left when the app stopped part-way (NOTES.md S29). Nothing else has the
  // vault open yet, so no import is running.
  await vault.recover();
  let settings: Settings = await loadSettings(o.fs, o.zone ?? "Australia/Sydney");
  let logs = await LogStore.open(o.fs, now);
  // CSV import into the log (NOTES S32 to S37); `logs` is read on each call, so a restore's new store is used
  const csv = csvLogService({ fs: o.fs, logs: () => logs, zone: () => settings.displayZone, now });
  const backupFs: VaultFs = o.backups ?? new MemoryFs();
  let viewSnapshot: SnapshotId | null = null;
  const changeSubs = new Set<(i: VaultInfo) => void>();
  const importSubs = new Set<(r: ImportReceipt) => void>();
  let seq = 0;
  /** Next-night forecasts and their records (F4); built on the contract like the planner. */
  const models = { planner: o.models?.planner ?? PLANNER_VERSION, forecast: o.models?.forecast ?? FORECAST_VERSION };
  const forecasts = forecastClient({ core: () => core, fs: o.fs, now, version: o.models?.nightForecast });
  /** Personal experiments (F5, NOTES T1 to T7); built on the contract like the forecasts. */
  const experiments = experimentsClient({ core: () => core, fs: o.fs, now });
  /** Insights across imports, saved questions and bookmarks (F5, NOTES I1 to I10); built on the contract like the experiments. */
  const insights = insightsClient({ core: () => core, fs: o.fs, now });
  /** Lab (NOTES LC1); built on the contract, so its answers run through the engine and have receipts. */
  const lab = labClient({ core: () => core });
  // Medicines and hand pairings open on first use and again after a restore (NOTES Rx1).
  let medsP: Promise<MedicationStore> | null = null;
  let pairsP: Promise<PairStore> | null = null;
  const medications = medicationsService({
    meds: () => (medsP ??= MedicationStore.open(o.fs, now, () => settings.displayZone)),
    pairs: () => (pairsP ??= PairStore.open(o.fs)),
    logs: async () => logs,
    // No export read so far carries the Health app's medication log (NOTES Rx5).
    health: async () => [],
    zone: () => settings.displayZone,
    now,
  });
  /** Bumped by each "Save for next week", so the weekly facts read the new saved plan. */
  let plansVersion = 0;

  // ───────────────────────────────────────────────────────── snapshots, derived data, evidence

  const derivedCache = new Map<string, Promise<Derived>>();
  const evidenceCache = new Map<string, Evidence>();
  const remember = <K, V>(m: Map<K, V>, k: K, v: V, max: number) => {
    m.set(k, v);
    while (m.size > max) m.delete(m.keys().next().value as K);
  };

  const deriveSettings = (): DeriveSettings => deriveSettingsOf(settings);
  const derivedKey = (id: SnapshotId, ds: DeriveSettings) => `${id}|${JSON.stringify(ds)}`;
  /** Keys of derivations that are (or are being) written to the on-disk cache. */
  const onDisk = new Set<string>();

  const snapshotFor = async (id?: SnapshotId | null): Promise<SnapshotId> => {
    if (id !== undefined && id !== null) {
      if (typeof id !== "string") throw coreError("invalid_query", "snapshot must be a snapshot id.");
      try {
        await vault.manifest(id);
      } catch {
        throw coreError("not_found", `No snapshot ${id}.`);
      }
      return id;
    }
    if (viewSnapshot) return viewSnapshot;
    const head = await vault.head();
    if (!head) throw coreError("no_snapshot", "Nothing has been imported yet.");
    return head;
  };

  /**
   * The derived snapshot under the current settings, or under `ds` for a settings preview. A
   * preview's derivation stays in memory only (`persist` false), so previewing writes nothing;
   * applying the same settings right after reuses it and writes the cache then.
   */
  const derived = (id: SnapshotId, ds: DeriveSettings = deriveSettings(), persist = true): Promise<Derived> => {
    const key = derivedKey(id, ds);
    const hit = derivedCache.get(key);
    if (hit) {
      if (persist && !onDisk.has(key)) {
        onDisk.add(key);
        void hit.then((d) => writeDerivedCache(o.fs, d)).catch(() => undefined);
      }
      return hit;
    }
    if (persist) onDisk.add(key);
    const p = (async () => {
      const cached = await readDerivedCache(o.fs, id, ds).catch(() => null);
      if (cached) return cached;
      const d = await deriveSnapshot(vault, id, ds);
      if (persist) await writeDerivedCache(o.fs, d).catch(() => undefined);
      return d;
    })();
    p.catch(() => derivedCache.delete(key));
    remember(derivedCache, key, p, 3);
    return p;
  };

  /** A derived snapshot with the detail (samples, fine levels) of `metrics` loaded. */
  const detailed = async (id: SnapshotId, metrics: MetricId[]): Promise<Derived> => {
    const d = await derived(id);
    const need = metrics.filter((m) => d.metrics.get(m)?.partial);
    if (need.length) await loadMetricDetail(o.fs, d, need);
    return d;
  };

  const frameLogs = () =>
    // Doses never enter the day frame (NOTES Rx2).
    logs.all().filter((e) => e.kind !== "dose").map((e) => ({ at: e.refersTo.start, kind: e.kind, key: e.key, value: typeof e.value === "number" ? e.value : null }));

  /**
   * Plan versus actual for the newest plan saved for each week this snapshot has recorded to the
   * end (NOTES L12). A saved plan that cannot be read is left out of the facts; the planner's own
   * `versusActual` reports why.
   */
  const planChecks = async (id: SnapshotId, exportDate: UtcSeconds, firstDay: number): Promise<Map<IsoWeek, PlanWeekCheck>> => {
    const out = new Map<IsoWeek, PlanWeekCheck>();
    const store = new SavedPlanStore(o.fs);
    const newest = new Map<IsoWeek, string>();
    // a vault whose saved plans cannot be listed still has its facts, without the plan lines
    for (const s of await store.list().catch(() => [])) if (!newest.has(s.week)) newest.set(s.week, s.id);
    for (const [week, savedId] of newest) {
      const monday = mondayOf(week);
      if (monday === null || monday < firstDay || dayStartUtc(settings.displayZone, monday + 7) > exportDate) continue;
      try {
        const p = await store.get(savedId);
        const actual = await loadActualWeek(core, { week: p.week, zone: p.zone, snapshot: id, exportDate });
        out.set(week, planWeekCheck(planVersusActual(p, actual, models)));
      } catch {
        // left out: see above
      }
    }
    return out;
  };

  const evidenceFrom = async (id: SnapshotId, d: Derived): Promise<Evidence> => {
    const m = await vault.manifest(id);
    const input = evidenceInputFromDerived(d, {
      snapshot: id,
      zone: settings.displayZone,
      end: m.exportDate,
      importerVersion: m.versions.importer ?? IMPORTER_VERSION,
      baselineDays: settings.baselineDays,
      logs: frameLogs(),
    });
    input.plans = await planChecks(id, m.exportDate, input.frame.firstDay);
    return new Evidence(input);
  };

  const evidence = async (id: SnapshotId): Promise<Evidence> => {
    const key = `${derivedKey(id, deriveSettings())}|${settings.baselineDays}|${logs.version}|${plansVersion}`;
    const hit = evidenceCache.get(key);
    if (hit) return hit;
    const ev = await evidenceFrom(id, await derived(id));
    remember(evidenceCache, key, ev, 4);
    return ev;
  };

  const labelOf = (d: Derived, id: MetricId): string => d.days.info.find((c) => c.id === id)?.label ?? d.metrics.get(id)?.def.label ?? id;
  const statesOf = (ev: Evidence, d: Derived): StatesSource => ({ weekFacts: (w) => ev.weekFacts(w), weekMonday: (w) => ev.weekMonday(w), labelOf: (m) => labelOf(d, m) });

  const newestWeek = (ev: Evidence): IsoWeek => {
    const w = ev.weeks()[0];
    if (!w) throw coreError("not_found", "No complete week with enough history yet.");
    return w;
  };

  // ───────────────────────────────────────────────────────── vault info and change events

  const info = async (): Promise<VaultInfo> => {
    const manifests = await vault.snapshots();
    const out: VaultInfo = {
      location: o.location ?? "memory",
      persistent: o.persistent ?? false,
      head: await vault.head(),
      snapshots: manifests.map(snapshotInfo),
      encrypted: o.encrypted ?? "unknown",
    };
    if (o.path) out.path = o.path;
    return out;
  };

  const emitChange = async () => {
    if (!changeSubs.size) return;
    const i = await info();
    for (const cb of [...changeSubs]) {
      try {
        cb(i);
      } catch {
        // a subscriber's error never breaks the core
      }
    }
  };

  const subscribe = <T>(set: Set<(x: T) => void>, cb: (x: T) => void): Unsubscribe => {
    set.add(cb);
    return () => {
      set.delete(cb);
    };
  };

  /**
   * The import's derive and facts steps, before its snapshot is published (NOTES S26): the new
   * snapshot is derived (and its cache written), the receipt gets its thin days (D15), and the
   * newest week's facts are worked out, so the Week screen opens on it at once.
   */
  const prepareImport: NonNullable<Parameters<typeof runImport>[1]["prepare"]> = async (job) => {
    try {
      await prepareSnapshot(job);
      job.check();
    } catch (e) {
      // Cancelled or failed before publishing: the snapshot is taken back, so its derived data
      // goes too, from memory and from the disk cache (S29).
      for (const m of [derivedCache, evidenceCache]) for (const k of [...m.keys()]) if (k.startsWith(`${job.snapshot}|`)) m.delete(k);
      for (const k of [...onDisk]) if (k.startsWith(`${job.snapshot}|`)) onDisk.delete(k);
      await o.fs.remove(`derived/${job.snapshot}`).catch(() => undefined);
      throw e;
    }
  };
  const prepareSnapshot: typeof prepareImport = async ({ snapshot, receipt, step, check }) => {
    const changed = receipt.affectedDays;
    step("derive", changed ? `Rebuilding your days from the new export (${changed.count.toLocaleString("en-AU")} changed)` : "Rebuilding your days from the new export");
    const d = await derived(snapshot);
    check();
    if (changed) {
      const m = await vault.manifest(snapshot);
      receipt.thinCoverageDays = thinCoverageDays(d.days, { from: changed.from, to: changed.to, exportDay: d.clock.day(m.exportDate) });
      const n = receipt.thinCoverageDays.length;
      if (n) receipt.headline = `${receipt.headline.replace(/\.$/, "")}; the watch recorded much less than usual on ${n === 1 ? "one day" : `${n.toLocaleString("en-AU")} days`}.`;
    }
    step("facts", "Working out the newest week's facts");
    const ev = await evidence(snapshot);
    const week = ev.weeks()[0];
    if (week) ev.weekFacts(week);
  };

  const afterPublish = async (r: ImportReceipt) => {
    if (r.outcome !== "published") return;
    // record what this import forecasts, for later imports to score (NOTES K3), before anyone is
    // told of the new snapshot, so the reads that news sets off do not hold it up; a forecast
    // that cannot be made never fails the import
    if (r.snapshot) await forecasts.record(r.snapshot).catch(() => null);
    // re-evaluate every insight on the new snapshot (NOTES I9); the saved questions re-run behind it
    if (r.snapshot) await insights.evaluate(r.snapshot).catch(() => null);
    viewSnapshot = null;
    for (const cb of [...importSubs]) {
      try {
        cb(structuredClone(r));
      } catch {
        // ignore
      }
    }
    await emitChange();
  };

  // ───────────────────────────────────────────────────────── query validation

  const rangeOf = (r: unknown, field = "range") => {
    const x = r as { start?: unknown; end?: unknown } | undefined;
    if (!x || typeof x.start !== "number" || typeof x.end !== "number" || !Number.isFinite(x.start) || !Number.isFinite(x.end)) throw coreError("invalid_query", `${field} needs numeric start and end (UTC seconds).`);
    if (!(x.end > x.start)) throw coreError("invalid_query", `${field} must end after it starts.`);
    return { start: x.start, end: x.end };
  };
  const dayRange = (from: unknown, to: unknown) => {
    const d0 = parseDateOrThrow(from, "from");
    const d1 = parseDateOrThrow(to, "to");
    if (d1 < d0) throw coreError("invalid_query", "`to` is before `from`.");
    if (d1 - d0 + 1 > DAYS_MAX) throw coreError("invalid_query", `At most ${DAYS_MAX} days per request.`);
    return { d0, d1 };
  };
  const metricIn = (d: Derived, id: unknown): MetricId => {
    if (typeof id !== "string" || !d.metrics.has(id)) throw coreError("invalid_query", `Unknown metric ${String(id)}.`);
    return id;
  };

  const seriesOf = async (q: SeriesQuery) => {
    if (!q || typeof q !== "object") throw coreError("invalid_query", "A series query is an object.");
    const id = await snapshotFor(q.snapshot);
    const d0 = await derived(id);
    if (typeof q.metric === "string" && isDayMetric(d0, q.metric)) {
      // a day-table column: day and week bins only, from the day table
      const range = rangeOf(q.range);
      if (q.step !== undefined && !(DAY_STEPS as readonly number[]).includes(q.step)) throw coreError("invalid_query", `${q.metric} has no level of ${String(q.step)} seconds; available: ${DAY_STEPS.join(", ")}.`);
      if (q.targetBins !== undefined && !(typeof q.targetBins === "number" && q.targetBins >= 1)) throw coreError("invalid_query", "targetBins must be a positive number.");
      const s = daySeries(d0, { metric: q.metric, range, ...(q.step !== undefined ? { step: q.step } : {}), ...(q.targetBins !== undefined ? { targetBins: q.targetBins } : {}) });
      if (s.count.length > MAX_BINS) throw coreError("invalid_query", `That is more than ${MAX_BINS} bins; use a coarser step.`);
      return s;
    }
    const metric = metricIn(d0, q.metric);
    const range = rangeOf(q.range);
    const info = metricInfo(d0, metric)!;
    if (q.step !== undefined && (!STEPS.includes(q.step) || !info.resolutions.includes(q.step))) throw coreError("invalid_query", `${metric} has no level of ${String(q.step)} seconds; available: ${info.resolutions.join(", ")}.`);
    if (q.targetBins !== undefined && !(typeof q.targetBins === "number" && q.targetBins >= 1)) throw coreError("invalid_query", "targetBins must be a positive number.");
    const qq = { metric, range, ...(q.step !== undefined ? { step: q.step } : {}), ...(q.targetBins !== undefined ? { targetBins: q.targetBins } : {}) };
    const step = q.step ?? Q.chooseStep(range.end - range.start, q.targetBins ?? 600, d0.metrics.get(metric)!.def.kind === "cumulative");
    if ((range.end - range.start) / step > MAX_BINS) throw coreError("invalid_query", `That is more than ${MAX_BINS} bins; use a coarser step.`);
    const d = await detailed(id, Q.detailNeeded("series", qq));
    return Q.series(d, qq);
  };

  const metricInfos = async (id: SnapshotId): Promise<MetricInfo[]> => {
    const d = await derived(id);
    return [...[...d.metrics.keys()].map((m) => metricInfo(d, m)!).filter(Boolean), ...dayMetricIds(d).map((m) => dayMetricInfo(d, m))];
  };

  // ───────────────────────────────────────────────────────── stored JSON (reactions, conversations)

  const readStore = async <T>(path: string, empty: T): Promise<T> => (await readJson<T>(o.fs, path)) ?? empty;
  const writeStore = (path: string, value: unknown) => writeAtomic(o.fs, path, JSON.stringify(value));

  // ───────────────────────────────────────────────────────── the core

  // ───────────────────────────────────────────────────────── Claude (lane R)

  let ledgerP: Promise<Ledger> | null = null;
  const ledger = () => (ledgerP ??= Ledger.open(o.fs, now));
  /** What this view's Claude can do, or null where there is none. */
  const claude = async (): Promise<SamplerInfo | null> => {
    if (!o.sample) return null;
    const info = o.sample.info ? await o.sample.info() : { tools: true, maxPromptBytes: MAX_PROMPT_BYTES };
    return info ? { ...info, maxPromptBytes: Math.min(info.maxPromptBytes, MAX_PROMPT_BYTES) } : null;
  };
  const fableCall = async (sid: SnapshotId, ev: Evidence, cancelled: () => boolean): Promise<FableCall> => ({
    sampler: o.sample!,
    ledger: await ledger(),
    fact: (id) => {
      try {
        return citableFromFact(ev.fact(id).fact);
      } catch {
        return undefined;
      }
    },
    tools: (record, status) => dataTools({ core, snapshot: sid, zone: settings.displayZone, record, status }),
    cancelled,
    now,
  });

  const engineCtx: EngineContext = { snapshotFor: (id) => snapshotFor(id), derived: (id) => derived(id), evidence, settings: () => settings, now, logsVersion: () => logs.version, fs: o.fs };
  const engine: EngineClient & Partial<EngineReceipts> = (o.engine ?? realEngine)(engineCtx);
  const isEngineReceipt = (id: string) => typeof id === "string" && id.startsWith(ENGINE_RECEIPT_PREFIX) && !!engine.receipt;

  const core: MeridianCore = {
    mode: "real",

    ingest: {
      importArchive: (input) =>
        createHandle<ImportReceipt, ImportProgress>(`import:${++seq}`, async ({ emit, cancelled }) => {
          let source: ByteSource;
          let name: string;
          if (input?.kind === "file") {
            source = blobSource(input.file);
            name = input.name;
          } else if (input?.kind === "path") {
            if (!o.openPath) throw coreError("permission_denied", "This window cannot read files from disk; drop the export instead.");
            ({ source, name } = await o.openPath(input.path));
          } else throw coreError("invalid_query", "An import needs a file or a path.");
          const signal = {
            get aborted() {
              return cancelled();
            },
          };
          const r = await runImport(vault, { source, name, importedAt: now(), zone: settings.displayZone, onProgress: emit, signal, versions: { derive: DERIVE_VERSION }, prepare: prepareImport });
          await afterPublish(r);
          return r;
        }),
      decide: (importId, decisions) =>
        guard(async () => {
          if (typeof importId !== "string" || !Array.isArray(decisions)) throw coreError("invalid_query", "decide needs an import id and a list of decisions.");
          const r = await decideStaged(vault, importId, decisions, { prepare: prepareImport });
          await afterPublish(r);
          return r;
        }),
      discardStaged: (importId) => guard(() => discardStagedImport(vault, importId)),
      changes: (importId) =>
        guard(async () => {
          const r = (await vault.receipts()).find((x) => x.importId === importId);
          if (!r) throw coreError("not_found", `No import ${importId}.`);
          return structuredClone(r.changes);
        }),
      changeRecords: (importId, groupId, cursor) =>
        guard(async () => {
          const review = await vault.readStagingJson<{ ambiguous: Record<string, { key: string; added: string[]; removed: string[] }[]> }>(importId, "review.json");
          const r = (await vault.receipts()).find((x) => x.importId === importId);
          if (!r) throw coreError("not_found", `No import ${importId}.`);
          if (!r.changes.some((g) => g.id === groupId)) throw coreError("not_found", `No change group ${groupId}.`);
          const rows: Record<string, unknown>[] = [];
          for (const b of review?.ambiguous[groupId] ?? []) {
            for (const identity of b.added) rows.push({ bucket: b.key, identity, change: "added" });
            for (const identity of b.removed) rows.push({ bucket: b.key, identity, change: "removed" });
          }
          const start = cursor === undefined ? 0 : Number(/^o:(\d+)$/.exec(String(cursor))?.[1] ?? NaN);
          if (!Number.isInteger(start)) throw coreError("invalid_query", "Unknown cursor.");
          const page = rows.slice(start, start + 100);
          return { rows: page, nextCursor: start + 100 < rows.length ? `o:${start + 100}` : null };
        }),
      receipts: () => guard(async () => (await vault.receipts()).reverse()),
      onImported: (cb) => subscribe(importSubs, cb),
    },

    vault: {
      info: () => guard(info),
      setViewSnapshot: (id) =>
        guard(async () => {
          viewSnapshot = id === null ? null : await snapshotFor(id);
          await emitChange();
        }),
      backup: (destination) =>
        createHandle(`backup:${++seq}`, async ({ emit, cancelled, signalCancelled }) => {
          if (destination !== undefined && (typeof destination !== "string" || !destination)) throw coreError("invalid_query", "destination must be a folder name.");
          const r = await backupVault(o.fs, backupFs, { name: destination, now: now(), onProgress: emit, cancelled });
          if (cancelled()) throw signalCancelled();
          return { path: o.backups ? r.path : `memory://${r.path}`, bytes: r.bytes, digest: r.digest };
        }),
      restore: (source) =>
        createHandle(`restore:${++seq}`, async ({ emit }) => {
          if (typeof source !== "string" || !source) throw coreError("invalid_query", "restore needs the path a backup returned.");
          await restoreVault(backupFs, source.replace(/^memory:\/\//, ""), o.fs, { onProgress: emit });
          // A backup from before the stamp, or from an older format, is brought up to date like any vault (S52).
          await openVaultFormat(o.fs, { now: now() });
          vault = await Vault.open(o.fs);
          settings = await loadSettings(o.fs, settings.displayZone);
          logs = await LogStore.open(o.fs, now);
          medsP = null;
          pairsP = null;
          derivedCache.clear();
          onDisk.clear();
          ledgerP = null;
          engine.reload?.();
          evidenceCache.clear();
          viewSnapshot = null;
          await emitChange();
          return info();
        }),
      settings: () => guard(() => structuredClone(settings)),
      updateSettings: (patch) =>
        guard(async () => {
          const head = await vault.head();
          const known = head ? (await derived(head)).sources.list.map((s) => s.id) : [];
          const next = applySettingsPatch(settings, patch, known);
          await saveSettings(o.fs, next);
          settings = next;
          await emitChange();
          return structuredClone(next);
        }),
      previewSettings: (patch, po) =>
        guard(async (): Promise<SettingsPreview> => {
          const head = await vault.head();
          const nowD = head ? await derived(head) : null;
          const known = nowD ? nowD.sources.list.map((s) => s.id) : [];
          const next = applySettingsPatch(settings, patch, known);
          const columns = po?.columns ?? PREVIEW_COLUMNS;
          if (!Array.isArray(columns) || columns.some((c) => typeof c !== "string")) throw coreError("invalid_query", "columns must be a list of column ids.");
          const base = { settings: structuredClone(next), rederives: rederives(settings, next), from: "", to: "", columns: [...columns], sessions: [], days: [], weeks: [] };
          if (!head || !nowD) return base;
          for (const c of columns) if (!nowD.days.columns[c]) throw coreError("invalid_query", `Unknown day-table column ${c}.`);
          if (!base.rederives) return { ...base, from: nowD.days.dates[0] ?? "", to: nowD.days.dates[nowD.days.dates.length - 1] ?? "" };
          const nextD = await derived(head, deriveSettingsOf(next), false);
          const span = [nowD, nextD].flatMap((d) => (d.days.dates.length ? [d.days.dates[0]!, d.days.dates[d.days.dates.length - 1]!] : [])).sort();
          if (!span.length) return base;
          const from = span[0]!;
          const to = span[span.length - 1]!;
          const side = (d: Derived): PreviewSide => {
            const t = Q.days(d, { from, to, columns });
            const d0 = parseDateOrThrow(from, "from");
            const d1 = parseDateOrThrow(to, "to");
            const first = t.dates.length ? parseDateOrThrow(t.dates[0], "date") : d1 + 1;
            const dates: string[] = [];
            for (let k = d0; k <= d1; k++) dates.push(isoDate(k));
            const cols: Record<string, Float64Array> = {};
            for (const c of columns) {
              const out = new Float64Array(dates.length).fill(NaN);
              out.set(t.columns[c]!, first - d0);
              cols[c] = out;
            }
            return { dates, columns: cols, sessions: Q.sleepSessions(d, { from, to, includeNaps: true }), offsetMinutes: (at) => offsetAt(d.clock.zoneAt(at), at) / 60 };
          };
          const cmp = compareSides(side(nowD), side(nextD), { columns, firstWeekday: deriveSettingsOf(next).firstWeekday });
          return { ...base, from, to, ...cmp };
        }),
      onChange: (cb) => subscribe(changeSubs, cb),
    },

    query: {
      metrics: (snapshot) => guard(async () => metricInfos(await snapshotFor(snapshot))),
      sources: (snapshot) => guard(async () => (await derived(await snapshotFor(snapshot))).sources.infos()),
      series: (q) => guard(() => seriesOf(q)),
      baselineBand: (q) =>
        guard(async () => {
          if (!q || typeof q !== "object") throw coreError("invalid_query", "A baseline band query is an object.");
          const problem = bandQueryProblem(q.step, q.baselineDays);
          if (problem) throw coreError("invalid_query", problem);
          const range = rangeOf(q.range);
          const days = q.baselineDays ?? settings.baselineDays;
          const asked = await seriesOf({ metric: q.metric, range, step: q.step, snapshot: q.snapshot });
          const wide = await seriesOf({ metric: q.metric, range: { start: wideStart(range.start, q.step, days), end: range.end }, step: q.step, snapshot: asked.snapshot });
          const dd = await derived(asked.snapshot);
          const total = bandsTotals(dd.metrics.get(asked.metric)?.def.kind ?? DAY_METRICS[asked.metric]!.kind);
          return baselineBand(asked, wide, { total, baselineDays: days });
        }),
      seriesBatch: (qs) =>
        guard(async () => {
          if (!Array.isArray(qs)) throw coreError("invalid_query", "seriesBatch takes a list of queries.");
          const out = [];
          for (const q of qs) out.push(await seriesOf(q));
          return out;
        }),
      raw: (q) =>
        guard(async () => {
          const id = await snapshotFor(q?.snapshot);
          const metric = metricIn(await derived(id), q?.metric);
          const range = rangeOf(q.range);
          if (range.end - range.start > RAW_MAX_SPAN) throw coreError("invalid_query", `Raw points cover at most ${RAW_MAX_SPAN} seconds per request; use series for longer ranges.`);
          const d = await detailed(id, [metric]);
          return Q.raw(d, { metric, range, ...(q.resolved !== undefined ? { resolved: q.resolved } : {}), ...(q.cursor !== undefined ? { cursor: q.cursor } : {}) });
        }),
      days: (q) =>
        guard(async (): Promise<DayTable> => {
          const { d0, d1 } = dayRange(q?.from, q?.to);
          const d = await derived(await snapshotFor(q.snapshot));
          if (q.columns !== undefined) {
            if (!Array.isArray(q.columns)) throw coreError("invalid_query", "columns must be a list of column ids.");
            for (const c of q.columns) if (!d.days.columns[c]) throw coreError("invalid_query", `Unknown day-table column ${String(c)}.`);
          }
          // Rows outside the snapshot's days are NaN, so the table always spans [from, to].
          const t = Q.days(d, { from: q.from, to: q.to, ...(q.columns ? { columns: q.columns } : {}) });
          const first = t.dates.length ? parseDateOrThrow(t.dates[0], "date") : d1 + 1;
          const dates: string[] = [];
          for (let k = d0; k <= d1; k++) dates.push(isoDate(k));
          const columns: Record<string, Float64Array> = {};
          for (const [cid, col] of Object.entries(t.columns)) {
            const full = new Float64Array(dates.length).fill(NaN);
            full.set(col, first - d0);
            columns[cid] = full;
          }
          const ids = q.columns ?? d.days.info.map((c) => c.id);
          return { snapshot: d.snapshot, dates, columns, info: ids.map((cid) => d.days.info.find((c) => c.id === cid)!) };
        }),
      dayColumns: (snapshot) => guard(async () => structuredClone((await derived(await snapshotFor(snapshot))).days.info)),
      events: (q) =>
        guard(async () => {
          const range = rangeOf(q?.range);
          if (q.kinds !== undefined && (!Array.isArray(q.kinds) || q.kinds.some((k) => !EVENT_KINDS.includes(k)))) throw coreError("invalid_query", "Unknown event kind.");
          const qq = { range, ...(q.kinds ? { kinds: q.kinds } : {}) };
          const d = await detailed(await snapshotFor(q.snapshot), Q.detailNeeded("events", qq as unknown as Record<string, unknown>));
          return Q.events(d, qq);
        }),
      sleepSessions: (q) =>
        guard(async () => {
          dayRange(q?.from, q?.to);
          const d = await derived(await snapshotFor(q.snapshot));
          return Q.sleepSessions(d, { from: q.from, to: q.to, includeNaps: q.includeNaps === true });
        }),
      night: (date, snapshot) =>
        guard(async () => {
          parseDateOrThrow(date, "date");
          return Q.night(await derived(await snapshotFor(snapshot)), date);
        }),
      workouts: (q) =>
        guard(async () => {
          const range = rangeOf(q?.range);
          return Q.workouts(await derived(await snapshotFor(q.snapshot)), { range });
        }),
      workout: (id, snapshot) =>
        guard(async () => {
          if (typeof id !== "string" || !id.startsWith("ev:workout:")) throw coreError("not_found", `No workout ${String(id)}.`);
          const sid = await snapshotFor(snapshot);
          const d0 = await derived(sid);
          if (!d0.workouts.some((w) => w.id === id)) throw coreError("not_found", `No workout ${id}.`);
          return Q.workout(await detailed(sid, Q.detailNeeded("workout", {})), id);
        }),
      coverage: (q) =>
        guard(async () => {
          const sid = await snapshotFor(q?.snapshot);
          const metric = metricIn(await derived(sid), q?.metric);
          dayRange(q.from, q.to);
          return Q.coverage(await detailed(sid, [metric]), { metric, from: q.from, to: q.to, bySource: q.bySource === true });
        }),
      resolution: (q) =>
        guard(async () => {
          const sid = await snapshotFor(q?.snapshot);
          const metric = metricIn(await derived(sid), q?.metric);
          parseDateOrThrow(q.date, "date");
          if (q.priority !== undefined && (!Array.isArray(q.priority) || q.priority.some((s) => typeof s !== "string"))) throw coreError("invalid_query", "priority must be a list of source ids.");
          return Q.resolution(await detailed(sid, [metric]), { metric, date: q.date, ...(q.priority ? { priority: q.priority } : {}) });
        }),
    },

    evidence: {
      facts: (q) =>
        guard(async () => {
          const ev = await evidence(await snapshotFor(q?.snapshot));
          let facts = q?.date !== undefined ? ev.dayFacts(parseDateOrThrow(q.date, "date")).facts : ev.weekFacts(q?.week ?? newestWeek(ev)).facts;
          if (q?.metric !== undefined) facts = facts.filter((f) => f.metric === q.metric || f.id.startsWith(`f:${q.metric}.`));
          return structuredClone(facts);
        }),
      fact: (id, snapshot) => guard(async () => structuredClone((await evidence(await snapshotFor(snapshot))).fact(id).fact)),
      factsByIds: (ids, snapshot) =>
        guard(async () => {
          if (!Array.isArray(ids)) throw coreError("invalid_query", "ids must be a list of fact ids.");
          const ev = await evidence(await snapshotFor(snapshot));
          return ids.map((id) => structuredClone(ev.fact(id).fact));
        }),
      metricStates: (q) =>
        guard(async () => {
          if (!q || !Array.isArray(q.metrics)) throw coreError("invalid_query", "metrics must be a list of metric ids.");
          if (q.weeks !== undefined && !Array.isArray(q.weeks)) throw coreError("invalid_query", "weeks must be a list of ISO weeks.");
          const sid = await snapshotFor(q.snapshot);
          const ev = await evidence(sid);
          const src = statesOf(ev, await derived(sid));
          const weeks = q.weeks ?? [q.week ?? newestWeek(ev)];
          return weeks.flatMap((w) => metricStates(src, w, q.metrics));
        }),
      receipt: (id, snapshot) =>
        guard(async () => {
          if (isEngineReceipt(id)) {
            await engine.ready?.();
            if (!engine.has?.(id)) throw coreError("not_found", `No engine result ${id}. The newest 500 results are kept; this one was not run in this vault, or is older.`);
            return engine.receipt!(id);
          }
          return (await evidence(await snapshotFor(snapshot))).receipt(id);
        }),
      reproduce: (id) =>
        guard(async () => {
          if (isEngineReceipt(id) && engine.reproduce) {
            await engine.ready?.();
            // a fresh read: derive again from the vault's objects, not from any cache
            return engine.reproduce(id, async (sid) => {
              const fresh = await deriveSnapshot(vault, sid, deriveSettings());
              const ev = await evidenceFrom(sid, fresh);
              return { frame: ev.input.frame, zone: ev.input.zone, end: ev.input.end, versions: ev.input.versions, workouts: Q.workouts(fresh, { range: { start: -Infinity, end: Infinity } }) };
            });
          }
          const sid = await snapshotFor();
          const ev = await evidence(sid);
          // a fresh read: derive again from the vault's objects, not from any cache
          const fresh = await deriveSnapshot(vault, sid, deriveSettings());
          return ev.reproduce(id, (await evidenceFrom(sid, fresh)).input);
        }),
    },

    briefing: {
      deterministic: (week, snapshot) =>
        guard(async () => {
          const sid = await snapshotFor(snapshot);
          return buildBriefing(await evidence(sid), week, { snapshot: sid, baselineDays: settings.baselineDays, createdAt: now() }).briefing;
        }),
      fable: (week, fo) =>
        createHandle<Briefing, BriefingDelta>(`fable:${week}:${++seq}`, async ({ emit, cancelled }) => {
          if (typeof week !== "string" || !/^\d{4}-W\d{2}$/.test(week)) throw coreError("invalid_query", "week must be an ISO week like 2026-W48.");
          const can = await claude();
          if (!can) throw coreError("permission_denied", "Claude is not available in this view; the deterministic briefing is available.");
          const sid = await snapshotFor();
          const ev = await evidence(sid);
          if (!ev.weeks().includes(week)) throw coreError("not_found", `No complete week ${week} in this snapshot.`);
          const d = await derived(sid);
          emit({ type: "status", text: "Gathering the week's facts and data" });
          const earlier: Briefing[] = [];
          for (const w of ev.weeks().filter((x) => x < week).slice(0, 12)) {
            const b = await readJson<Briefing>(o.fs, `ai/briefings/${w}.json`);
            if (b) earlier.push(b);
          }
          const reactions = Object.values(await readStore<Record<string, BriefingReaction[]>>(REACTIONS_PATH, {})).flat();
          const sections = await weekSections({ core, ev, d, snapshot: sid, week, zone: settings.displayZone, settings, earlier, reactions });
          const det = buildBriefing(ev, week, { snapshot: sid, baselineDays: settings.baselineDays, createdAt: now() }).briefing;
          const { prompt, trimmed } = briefingPrompt({ week, weekWords: weekWords(ev.weekMonday(week)), sections, deterministic: JSON.stringify({ headline: det.headline, changed: det.changed.map((c) => ({ title: c.title, body: c.body })) }), budgetBytes: can.maxPromptBytes });
          const b = await fableBriefing(await fableCall(sid, ev, cancelled), { week, snapshot: sid, prompt, trimmed, effort: fo?.effort, columns: new Set([...d.days.info.map((c) => c.id), ...ev.columns()]), emit });
          await writeAtomic(o.fs, `ai/briefings/${week}.json`, JSON.stringify(b));
          return structuredClone(b);
        }),
      saved: (week) =>
        guard(async () => {
          if (typeof week !== "string" || !/^\d{4}-W\d{2}$/.test(week)) throw coreError("invalid_query", "week must be an ISO week like 2026-W48.");
          return readJson<Briefing>(o.fs, `ai/briefings/${week}.json`);
        }),
      weeks: () => guard(async () => (await evidence(await snapshotFor())).weeks()),
      react: (r) =>
        guard(async () => {
          if (!r || typeof r.week !== "string" || typeof r.item !== "string" || !REACTIONS.includes(r.reaction)) throw coreError("invalid_query", "A reaction needs a week, a card and one of useful, already_knew, wrong, tell_me_more or snooze.");
          if (r.reaction === "snooze" && !r.snooze) throw coreError("invalid_query", "A snooze needs a metric and an end date.");
          if (r.origin !== undefined && r.origin !== "deterministic" && r.origin !== "fable") throw coreError("invalid_query", "origin must be deterministic or fable.");
          if (r.title !== undefined && (typeof r.title !== "string" || r.title.length > 200)) throw coreError("invalid_query", "title is the card's title, 200 characters at most.");
          const all = await readStore<Record<string, BriefingReaction[]>>(REACTIONS_PATH, {});
          const saved: BriefingReaction = { ...structuredClone(r), at: now() };
          all[r.week] = [...(all[r.week] ?? []).filter((x) => !(x.item === r.item && (x.origin ?? "deterministic") === (r.origin ?? "deterministic"))), saved];
          await writeStore(REACTIONS_PATH, all);
          return structuredClone(saved);
        }),
      reactions: (week) => guard(async () => (await readStore<Record<string, BriefingReaction[]>>(REACTIONS_PATH, {}))[week] ?? []),
    },

    ask: {
      ask: (q) =>
        createHandle<AskAnswer, AskDelta>(`ask:${++seq}`, async ({ emit, cancelled, signalCancelled }) => {
          if (!q || typeof q.question !== "string" || !q.question.trim()) throw coreError("invalid_query", "Ask needs a question.");
          const conversations = await readStore<Record<string, AskAnswer[]>>(CONVERSATIONS_PATH, {});
          if (q.conversationId !== undefined && !conversations[q.conversationId]) throw coreError("not_found", `No conversation ${q.conversationId}.`);
          const sid = await snapshotFor();
          const ev = await evidence(sid);
          const n = Object.values(conversations).reduce((a, c) => a + c.length, 0) + 1;
          const conversationId = q.conversationId ?? `conv:${Object.keys(conversations).length + 1}`;
          const can = q.mode === "offline" ? null : await claude();
          let failedLedgerId: string | undefined;
          if (can) {
            const history = (conversations[conversationId] ?? []).slice(-6).map((x) => ({ question: x.question, answer: x.body }));
            const week = newestWeek(ev);
            const sections = await weekSections({ core, ev, d: await derived(sid), snapshot: sid, week, zone: settings.displayZone, settings, earlier: [], reactions: [] });
            const { prompt, trimmed } = askPrompt({ question: q.question, selectionWords: q.selection ? `selection ${JSON.stringify(q.selection)}` : undefined, history, sections, budgetBytes: can.maxPromptBytes });
            try {
              const answer = await fableAsk(await fableCall(sid, ev, cancelled), { answerId: `ask:${n}`, conversationId, question: q.question, prompt, trimmed, effort: q.effort, emit });
              conversations[conversationId] = [...(conversations[conversationId] ?? []), answer];
              await writeStore(CONVERSATIONS_PATH, conversations);
              return structuredClone(answer);
            } catch (e) {
              // Fable is an upgrade, never a dependency: say why, then answer offline (the ledger has the failure).
              if ((e as CoreError).code === "cancelled") throw e;
              const failed = ((e as CoreError).detail as { ledgerId?: unknown } | undefined)?.ledgerId;
              if (typeof failed === "string") failedLedgerId = failed;
              emit({ type: "status", text: (e as CoreError).message ?? "Claude could not answer; this is the offline answer." });
            }
          }
          // Without Claude (offline, not connected, or failed) the answer is the offline one, and says so.
          const plan = planAnswer(statesOf(ev, await derived(sid)), { ...q, mode: "offline" }, newestWeek(ev), { answer: `ask:${n}`, conversation: conversationId }, now(), { model: "offline", baselineDays: settings.baselineDays });
          const answer: AskAnswer = { ...plan.answer, fallback: q.mode !== "offline", ...(failedLedgerId ? { ledgerId: failedLedgerId } : {}) };
          for (const d of plan.deltas) {
            if (cancelled()) throw signalCancelled();
            emit(d);
          }
          conversations[conversationId] = [...(conversations[conversationId] ?? []), answer];
          await writeStore(CONVERSATIONS_PATH, conversations);
          emit({ type: "done", answer });
          return structuredClone(answer);
        }),
      conversations: () =>
        guard(async () =>
          Object.entries(await readStore<Record<string, AskAnswer[]>>(CONVERSATIONS_PATH, {}))
            .map(([id, answers]) => ({ id, title: answers[0]!.question.slice(0, 80), updatedAt: answers[answers.length - 1]!.createdAt }))
            .sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : -1)),
        ),
      conversation: (id) =>
        guard(async () => {
          const c = (await readStore<Record<string, AskAnswer[]>>(CONVERSATIONS_PATH, {}))[id];
          if (!c) throw coreError("not_found", `No conversation ${id}.`);
          return c;
        }),
    },

    ai: {
      status: () =>
        guard(async () => {
          const can = await claude();
          return { claude: !!can, tools: !!can?.tools, model: FABLE_MODEL };
        }),
      ledger: (q) =>
        guard(async () => {
          if (q?.feature !== undefined && q.feature !== "briefing" && q.feature !== "ask") throw coreError("invalid_query", "feature must be briefing or ask.");
          return (await ledger()).list(q ?? {}).map(summaryOf);
        }),
      ledgerEntry: (id) =>
        guard(async () => {
          const e = (await ledger()).get(id);
          if (!e) throw coreError("not_found", `No Claude call ${id} in the ledger.`);
          return e;
        }),
      forget: (id) =>
        guard(async () => {
          if (!(await (await ledger()).remove(id))) throw coreError("not_found", `No Claude call ${id} in the ledger.`);
        }),
    },

    logs: {
      list: (q) => guard(() => logs.list(rangeOf(q?.range), q.kinds)),
      add: (e) => guard(() => logs.add(e)),
      edit: (id, patch) => guard(() => logs.edit(id, patch)),
      history: (id) => guard(() => logs.history(id)),
      withdraw: (id) => guard(() => logs.withdraw(id)),
      restore: (id) => guard(() => logs.restore(id)),
      withdrawn: (q) => guard(() => logs.withdrawnList(q?.range === undefined ? undefined : rangeOf(q.range))),
      regionHistory: (q) =>
        guard(async () => {
          let asked: { region: string; label?: string };
          try {
            asked = checkRegionQuery(q);
          } catch (e) {
            throw coreError("invalid_query", (e as Error).message);
          }
          const range = q.range === undefined ? { start: -Infinity, end: Infinity } : rangeOf(q.range);
          const pins = logs.list(range, ["soreness"]);
          const span = regionWorkoutRange(pins, asked.region);
          let workouts: WorkoutSummary[] = [];
          if (span) {
            let sid: SnapshotId | null = null;
            try {
              sid = await snapshotFor(q.snapshot);
            } catch (e) {
              if ((e as CoreError).code !== "no_snapshot") throw e;
            }
            if (sid) workouts = Q.workouts(await derived(sid), { range: span });
          }
          const logSessions = span ? logs.list(span, ["strength", "climb"]) : [];
          return regionHistory({ ...asked, zone: settings.displayZone, pins, logSessions, workouts });
        }),
      csvInspect: (q) => guard(() => csv.inspect(q)),
      csvImport: (q) => guard(() => csv.import(q)),
      csvMappings: () => guard(() => csv.mappings()),
      csvRemoveMapping: (id) => guard(() => csv.removeMapping(id)),
    },

    engine,

    lab: {
      vocabulary: (q) => guard(() => lab.vocabulary(q)),
      parse: (q) => guard(() => lab.parse(q)),
      describe: (q) => guard(() => lab.describe(q)),
      amend: (q) => guard(() => lab.amend(q)),
      run: (q) => guard(() => lab.run(q)),
    },

    forecasts: {
      next: (q) => guard(() => forecasts.next(q)),
      fan: (q) => guard(() => forecasts.fan(q)),
      calibration: (q) => guard(() => forecasts.calibration(q)),
      records: () => guard(() => forecasts.records()),
      trends: (q) => guard(() => forecasts.trends(q)),
    },

    medications: {
      list: (q) => guard(() => medications.list(q)),
      add: (m) => guard(() => medications.add(m)),
      edit: (id, patch) => guard(() => medications.edit(id, patch)),
      archive: (id) => guard(() => medications.archive(id)),
      unarchive: (id) => guard(() => medications.unarchive(id)),
      history: (id) => guard(() => medications.history(id)),
      healthNames: () => guard(() => medications.healthNames()),
      addDose: (d) => guard(() => medications.addDose(d)),
      doses: (q) => guard(() => medications.doses(q)),
      pair: (logId, healthRef) => guard(() => medications.pair(logId, healthRef)),
      unpair: (id) => guard(() => medications.unpair(id)),
      days: (q) => guard(() => medications.days(q)),
    },

    experiments: {
      check: (p) => guard(() => experiments.check(p)),
      schedule: (p) => guard(() => experiments.schedule(p)),
      precision: (p, q) => guard(() => experiments.precision(p, q)),
      lock: (p) => guard(() => experiments.lock(p)),
      list: () => guard(() => experiments.list()),
      get: (id) => guard(() => experiments.get(id)),
      today: (q) => guard(() => experiments.today(q)),
      shown: (q) => guard(() => experiments.shown(q)),
      mark: (q) => guard(() => experiments.mark(q)),
      stop: (q) => guard(() => experiments.stop(q)),
      readout: (q) => guard(() => experiments.readout(q)),
      audit: (id) => guard(() => experiments.audit(id)),
      replication: (q) => guard(() => experiments.replication(q)),
    },

    insights: {
      inbox: () => guard(() => insights.inbox()),
      list: (q) => guard(() => insights.list(q)),
      get: (id) => guard(() => insights.get(id)),
      report: (q) => guard(() => insights.report(q)),
      dismiss: (id) => guard(() => insights.dismiss(id)),
      snooze: (q) => guard(() => insights.snooze(q)),
      restore: (id) => guard(() => insights.restore(id)),
      pin: (q) => guard(() => insights.pin(q)),
      thresholds: () => guard(() => insights.thresholds()),
      setThreshold: (q) => guard(() => insights.setThreshold(q)),
      answer: (q) => guard(() => insights.answer(q)),
      saveQuestion: (q) => guard(() => insights.saveQuestion(q)),
      editQuestion: (q) => guard(() => insights.editQuestion(q)),
      questions: () => guard(() => insights.questions()),
      question: (id) => guard(() => insights.question(id)),
      removeQuestion: (id) => guard(() => insights.removeQuestion(id)),
      bookmark: (b) => guard(() => insights.bookmark(b)),
      bookmarks: () => guard(() => insights.bookmarks()),
      openBookmark: (id) => guard(() => insights.openBookmark(id)),
      rerunBookmark: (q) => guard(() => insights.rerunBookmark(q)),
      removeBookmark: (id) => guard(() => insights.removeBookmark(id)),
    },

    planner: (() => {
      const p = plannerClient({ core: () => core, fs: o.fs, now, versions: models });
      return {
        usualWeek: (week, opts) => guard(() => p.usualWeek(week, opts)),
        arithmetic: (q) => guard(() => p.arithmetic(q)),
        scenarios: () => guard(() => p.scenarios()),
        scenario: (id) => guard(() => p.scenario(id)),
        save: (s) => guard(() => p.save(s)),
        archive: (id) => guard(() => p.archive(id)),
        history: (q) => guard(() => p.history(q)),
        forecast: (q) => guard(() => p.forecast(q)),
        minimumChange: (q) => guard(() => p.minimumChange(q)),
        substitute: (q) => guard(() => p.substitute(q)),
        frontier: (q) => guard(() => p.frontier(q)),
        compare: (q) => guard(() => p.compare(q)),
        saveForWeek: (q) =>
          guard(async () => {
            const r = await p.saveForWeek(q);
            plansVersion++;
            return r;
          }),
        savedPlans: (q) => guard(() => p.savedPlans(q)),
        savedPlan: (id) => guard(() => p.savedPlan(id)),
        versusActual: (q) => guard(() => p.versusActual(q)),
        calendarRules: () => guard(() => p.calendarRules()),
        setCalendarRules: (rules) => guard(() => p.setCalendarRules(rules)),
        calendarWeek: (q) => guard(() => p.calendarWeek(q)),
      };
    })(),
  };
  return core;
}
