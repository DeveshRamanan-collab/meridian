/**
 * The mock vault and import pipeline: a history of weekly imports (one per Monday for twelve
 * weeks, plus one identical re-import, one refused archive and one export staged for review),
 * snapshots that match those receipts, and `importArchive`, which walks through the real phases
 * and publishes a new snapshot. Record counts come from the generated data, so receipts and
 * snapshots agree with what the queries return.
 */
import type { Handle, ImportInput, Unsubscribe } from "../clients";
import type { ChangeGroup, ImportPhase, ImportProgress, ImportReceipt, IsoDate, Settings, SnapshotInfo, VaultInfo } from "../types";
import { dayStartUtc, isoDate, localDayOf } from "../../util/tz";
import { hash32 } from "../../util/random";
import { METRIC_BY_ID, RAW_METRICS, SOURCES, VERSIONS } from "./catalog";
import type { DataStore, SnapView } from "./data";
import { coreError, createHandle, delay, groupThousands, hex8, isoInstant, shortDate } from "./util";
import type { World } from "./world";

/** About this many bytes of zipped export per record (Apple's exports compress to roughly this). */
const BYTES_PER_RECORD = 38;
const IMPORT_MS = 4000;

const PHASES: { phase: ImportPhase; share: number; ticks: number }[] = [
  { phase: "digest", share: 0.06, ticks: 1 },
  { phase: "unzip", share: 0.12, ticks: 2 },
  { phase: "scan", share: 0.4, ticks: 6 },
  { phase: "attachments", share: 0.04, ticks: 1 },
  { phase: "diff", share: 0.12, ticks: 2 },
  { phase: "stage", share: 0.08, ticks: 1 },
  { phase: "derive", share: 0.1, ticks: 2 },
  { phase: "facts", share: 0.05, ticks: 1 },
  { phase: "publish", share: 0.03, ticks: 1 },
];

interface SnapRec {
  info: SnapshotInfo;
  view: SnapView;
}

interface ImportRec {
  receipt: ImportReceipt;
  /** When the import ran (UTC seconds), for ordering. */
  at: number;
  /** The data the import's snapshot shows (staged or published), and the HEAD before it. */
  view: SnapView | null;
  prev: SnapView | null;
  /** Change groups are counted on first use. */
  counted: boolean;
}

interface Counts {
  /** Cumulative records starting before each local day (index = day − first), per metric and in total. */
  first: number;
  total: Float64Array;
  byMetric: Map<string, Float64Array>;
}

export const DEFAULT_SETTINGS = (zone: string): Settings => ({
  displayZone: zone,
  weekStart: 1,
  sleepDateRule: "wake_date",
  napWindow: { earliestMin: 540, latestMin: 1200, maxHours: 3 },
  units: { weight: "kg", distance: "km", "temp.wrist": "°C", water: "mL", "energy.active": "kcal" },
  sourcePriority: SOURCES.map((s) => s.id),
  baselineDays: 28,
  fullDataMode: true,
  goals: ["sleep", "energy_fog", "training"],
  reducedMotion: "system",
});

function digestOf(text: string): string {
  let out = "";
  for (let i = 0; i < 8; i++) out += hex8(hash32(`${i}|${text}`));
  return out;
}

export class MockVault {
  readonly snapshots: SnapRec[] = [];
  readonly imports: ImportRec[] = [];
  head: string | null = null;
  viewId: string | null = null;
  settings: Settings;
  private counts: Counts | null = null;
  private readonly changeSubs = new Set<(info: VaultInfo) => void>();
  private readonly importSubs = new Set<(r: ImportReceipt) => void>();
  private seq = 0;
  private clockTicks = 0;

  constructor(
    private readonly world: World,
    private readonly data: DataStore,
    zone: string,
    private readonly stepMs: () => number,
    empty: boolean,
  ) {
    this.settings = DEFAULT_SETTINGS(zone);
    if (!empty) this.buildHistory();
  }

  /** Mock time: `now` plus a minute for every import made in this session. */
  clock(): number {
    return this.world.now + 60 * this.clockTicks;
  }

  // ───────────────────────────────────────────────────────── history

  private buildHistory(): void {
    const w = this.world;
    const civil = (day: number, minutes: number) => day * 86400 + minutes * 60;
    // the Monday whose imports have all happened by now (normally today's week)
    let base = w.days.monday;
    if (civil(base, 165) > w.now) base -= 7;
    const h = (label: string, n: number) => hash32(`${w.seed}|${label}`) % n;
    let prev: SnapView | null = null;
    let prevId: string | null = null;
    const publish = (k: number, exportAt: number, importedAt: number, digest: string, initial: boolean) => {
      const id = `s_${isoInstant(importedAt)}_${digest.slice(0, 4)}`;
      const view: SnapView = { id, end: exportAt, revised: false, removal: false };
      this.addSnapshot(view, "published", importedAt, digest);
      const importId = `imp_${isoInstant(importedAt)}_${digest.slice(4, 8)}`;
      this.imports.push({ receipt: this.blankReceipt(importId, id, prevId, "published", digest, exportAt, `w${k}`, initial), at: importedAt, view, prev, counted: false });
      prev = view;
      prevId = id;
      this.head = id;
    };
    for (let k = 11; k >= 0; k--) {
      const day = base - 7 * k;
      const exportAt = k === 0 ? civil(day, 110) : civil(day, 100 + h(`export|${k}`, 16));
      const importedAt = exportAt + 120 + h(`imported|${k}`, 180);
      publish(k, exportAt, importedAt, digestOf(`${w.seed}|archive|${k}`), k === 11);
      if (k === 3) {
        // refused: an archive copied while it was still being written (before the week's import)
        const at = civil(day, 80);
        const digest = digestOf(`${w.seed}|archive|refused`);
        const rec: ImportRec = {
          receipt: this.blankReceipt(`imp_${isoInstant(at + 40)}_${digest.slice(4, 8)}`, null, this.snapshots[this.snapshots.length - 2]!.info.id, "refused_incomplete", digest, at, "refused", false),
          at: at + 40,
          view: null,
          prev: this.snapshots[this.snapshots.length - 2]!.view,
          counted: false,
        };
        rec.receipt.refusalReasons = [
          "export.xml ends part-way through a record, so the archive was probably still being written when it was copied.",
          "Nothing was imported and your data is unchanged. Export again from the Health app and import the new file.",
        ];
        this.imports.splice(this.imports.length - 1, 0, rec);
      }
      if (k === 6) {
        // the same archive imported again later that day
        const at = civil(day, 552);
        const same = this.imports[this.imports.length - 1]!;
        this.imports.push({
          receipt: this.blankReceipt(`imp_${isoInstant(at)}_${same.receipt.archiveDigest.slice(8, 12)}`, same.receipt.snapshot, same.receipt.snapshot, "identical", same.receipt.archiveDigest, same.receipt.exportDate!, "identical", false),
          at,
          view: same.view,
          prev: same.view,
          counted: false,
        });
      }
    }
    // staged for review: a newer export that revises one night and lacks some phone steps
    const stagedAt = civil(base, 161);
    const digest = digestOf(`${w.seed}|archive|staged`);
    const id = `s_${isoInstant(stagedAt + 95)}_${digest.slice(0, 4)}`;
    const view: SnapView = { id, end: stagedAt, revised: true, removal: true };
    this.addSnapshot(view, "ambiguous", stagedAt + 95, digest);
    this.imports.push({
      receipt: this.blankReceipt(`imp_${isoInstant(stagedAt + 95)}_${digest.slice(4, 8)}`, id, this.head, "staged_for_review", digest, stagedAt, "staged", false),
      at: stagedAt + 95,
      view,
      prev: prev!,
      counted: false,
    });
  }

  private addSnapshot(view: SnapView, status: SnapshotInfo["status"], importedAt: number, digest: string): SnapRec {
    if (status === "published") for (const s of this.snapshots) if (s.info.status === "published") s.info.status = "superseded";
    const rec: SnapRec = {
      view,
      info: {
        id: view.id,
        status,
        exportDate: view.end,
        importedAt,
        archiveDigest: digest,
        recordCount: 0,
        typeCount: 0,
        firstRecord: dayStartUtc(this.world.zone, this.world.firstDay) + 36000,
        lastRecord: view.end,
        versions: { ...VERSIONS },
      },
    };
    this.snapshots.push(rec);
    return rec;
  }

  private blankReceipt(importId: string, snapshot: string | null, previous: string | null, outcome: ImportReceipt["outcome"], digest: string, exportDate: number | null, label: string, initial: boolean): ImportReceipt {
    const durationMs = 3200 + (hash32(`${this.world.seed}|duration|${label}`) % 2400);
    return {
      importId,
      snapshot,
      previous,
      outcome,
      refusalReasons: [],
      archiveDigest: digest,
      archiveName: "export.zip",
      exportDate,
      durationMs,
      mbPerSecond: 0,
      recordsScanned: 0,
      malformedSkipped: 0,
      changes: [],
      newSources: initial ? SOURCES.map((s) => s.label) : [],
      thinCoverageDays: [],
      affectedDays: null,
      versions: { ...VERSIONS },
      headline: "",
    };
  }

  // ───────────────────────────────────────────────────────── record counts

  /** Per-day record counts for the whole history (generates every day once; cached). */
  private ensureCounts(): Counts {
    if (this.counts) return this.counts;
    const w = this.world;
    const latest: SnapView = { id: "count", end: w.now + 86400 * 400, revised: false, removal: false };
    const aggs = this.data.dayAggs(w.firstDay, w.lastDay, latest);
    const n = w.lastDay - w.firstDay + 2;
    const total = new Float64Array(n);
    const byMetric = new Map<string, Float64Array>();
    for (const m of RAW_METRICS) byMetric.set(m, new Float64Array(n));
    for (let i = 0; i < aggs.length; i++) {
      let t = 0;
      for (const m of RAW_METRICS) {
        const r = aggs[i]!.get(m)?.records ?? 0;
        const arr = byMetric.get(m)!;
        arr[i + 1] = arr[i]! + r;
        t += r;
      }
      total[i + 1] = total[i]! + t;
    }
    this.counts = { first: w.firstDay, total, byMetric };
    return this.counts;
  }

  /** Records of each metric whose end is at or before `end` (the snapshot's visible records). */
  recordsUpTo(view: SnapView): { total: number; byMetric: Map<string, number> } {
    const c = this.ensureCounts();
    const z = this.world.zone;
    const day = Math.min(localDayOf(z, view.end), this.world.lastDay + 1);
    const i = Math.max(0, Math.min(day - c.first, c.total.length - 1));
    const byMetric = new Map<string, number>();
    let total = 0;
    const partial = this.countBetween(dayStartUtc(z, day), view.end, view);
    for (const m of RAW_METRICS) {
      const v = c.byMetric.get(m)![i]! + (partial.get(m) ?? 0);
      byMetric.set(m, v);
      total += v;
    }
    return { total, byMetric };
  }

  /** Records starting at or after `a` and ending by `b`, per metric. */
  private countBetween(a: number, b: number, view: SnapView): Map<string, number> {
    const out = new Map<string, number>();
    if (b <= a) return out;
    for (const u of this.data.unitsFor(a, b, view)) {
      for (const m of RAW_METRICS) {
        const ps = u.points.get(m);
        if (!ps) continue;
        let n = 0;
        for (let i = 0; i < ps.n; i++) if (ps.t[i]! >= a && ps.t[i]! + ps.dur[i]! <= b) n++;
        if (n) out.set(m, (out.get(m) ?? 0) + n);
      }
    }
    return out;
  }

  /** Fills record counts on snapshots and change groups on receipts (once). */
  ensureReceipts(): void {
    for (const s of this.snapshots) {
      if (s.info.recordCount) continue;
      const r = this.recordsUpTo(s.view);
      s.info.recordCount = r.total;
      s.info.typeCount = new Set([...r.byMetric].filter(([, v]) => v > 0).flatMap(([m]) => METRIC_BY_ID.get(m)!.appleTypes)).size;
    }
    for (const rec of this.imports) if (!rec.counted) this.countImport(rec);
  }

  private countImport(rec: ImportRec): void {
    rec.counted = true;
    const r = rec.receipt;
    const z = this.world.zone;
    if (r.outcome === "refused_incomplete") {
      const prev = rec.prev ? this.recordsUpTo(rec.prev).total : 0;
      r.recordsScanned = Math.round(prev * 0.61);
      r.malformedSkipped = 1;
      r.mbPerSecond = round1((r.recordsScanned * BYTES_PER_RECORD) / 1e6 / (r.durationMs / 1000));
      r.headline = "This archive is incomplete, so nothing was imported.";
      return;
    }
    if (!rec.view) return;
    const now = this.recordsUpTo(rec.view);
    r.recordsScanned = now.total;
    r.mbPerSecond = round1((now.total * BYTES_PER_RECORD) / 1e6 / (r.durationMs / 1000));
    if (r.outcome === "identical") {
      r.headline = "This export is identical to one already imported; nothing changed.";
      return;
    }
    if (r.outcome === "cancelled" && !r.snapshot) {
      if (!r.headline) r.headline = "Import cancelled; nothing changed.";
      return;
    }
    const before = rec.prev ? this.recordsUpTo(rec.prev) : { total: 0, byMetric: new Map<string, number>() };
    const range = { start: rec.prev ? rec.prev.end : dayStartUtc(z, this.world.firstDay), end: rec.view.end };
    const groups: ChangeGroup[] = [];
    for (const m of RAW_METRICS) {
      const count = (now.byMetric.get(m) ?? 0) - (before.byMetric.get(m) ?? 0);
      if (count <= 0) continue;
      const def = METRIC_BY_ID.get(m)!;
      groups.push({
        id: `g:${r.importId}:new:${m}`,
        cls: "new",
        type: def.appleTypes[0]!,
        metric: m,
        count,
        range,
        sources: def.sources.map((s) => SOURCES[s]!.label),
        summary: `${groupThousands(count)} new ${def.label.toLowerCase()} ${count === 1 ? "record" : "records"}`,
        ambiguous: false,
      });
    }
    groups.sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
    if (rec.view.revised && rec.view.id === r.snapshot && r.outcome !== "published") groups.push(...this.stagedGroups(r.importId));
    else if (r.changes.some((g) => g.ambiguous)) groups.push(...r.changes.filter((g) => g.ambiguous));
    r.changes = groups;
    const d0 = localDayOf(z, range.start);
    const d1 = localDayOf(z, Math.max(range.start, range.end - 1));
    const extra = groups.filter((g) => g.ambiguous).map((g) => localDayOf(z, g.range.start));
    const from = Math.min(d0, ...extra);
    r.affectedDays = { from: isoDate(from), to: isoDate(d1), count: d1 - d0 + 1 + extra.filter((d) => d < d0).length };
    r.thinCoverageDays = this.world.days.thinNights.filter((d) => d >= d0 && d <= d1).map(isoDate);
    const newTotal = now.total - before.total;
    if (r.outcome === "staged_for_review") {
      r.headline = "This export changes one past night and may be missing some step records, so it is waiting for your review.";
    } else if (!rec.prev) {
      r.headline = `Imported ${groupThousands(newTotal)} records from ${shortDate(this.world.firstDay)} to ${shortDate(d1)}.`;
    } else {
      r.headline = `Imported ${groupThousands(newTotal)} new records up to ${shortDate(d1)}${r.thinCoverageDays.length ? `; ${r.thinCoverageDays.length === 1 ? "one night was" : `${r.thinCoverageDays.length} nights were`} thinly recorded` : ""}.`;
    }
  }

  /** The two ambiguous groups of the staged import, counted from the data. */
  private stagedGroups(importId: string): ChangeGroup[] {
    const w = this.world;
    const rev = this.revisionRows();
    const rem = this.removalRows();
    const nightSpan = w.unitSpan(w.days.revisedNight);
    const dayA = dayStartUtc(w.zone, w.days.removal);
    return [
      {
        id: `g:${importId}:revision`,
        cls: "revision",
        type: "HKCategoryTypeIdentifierSleepAnalysis",
        metric: "sleep",
        count: rev.length,
        range: { start: nightSpan.start, end: nightSpan.end },
        sources: [SOURCES[0]!.label],
        summary: `${rev.length} sleep intervals on the night ending ${shortDate(w.days.revisedNight)} were revised`,
        ambiguous: true,
      },
      {
        id: `g:${importId}:removal`,
        cls: "possible_removal",
        type: "HKQuantityTypeIdentifierStepCount",
        metric: "steps",
        count: rem.length,
        range: { start: dayA, end: dayStartUtc(w.zone, w.days.removal + 1) },
        sources: [SOURCES[1]!.label],
        summary: `${rem.length} iPhone step records from the morning of ${shortDate(w.days.removal)} are missing from this export`,
        ambiguous: true,
      },
    ];
  }

  revisionRows(): Record<string, unknown>[] {
    const w = this.world;
    const before = w.unit(w.days.revisedNight, "");
    const after = w.unit(w.days.revisedNight, "rev");
    const key = (iv: { start: number; end: number; stage: string }) => `${iv.start}|${iv.end}|${iv.stage}`;
    const old = new Set(before.sleeps.flatMap((s) => s.intervals.map(key)));
    const rows: Record<string, unknown>[] = [];
    for (const s of after.sleeps)
      for (const iv of s.intervals)
        if (!old.has(key(iv))) rows.push({ change: "revised", stage: iv.stage, start: isoInstant(iv.start), end: isoInstant(iv.end), minutes: Math.round((iv.end - iv.start) / 60), source: SOURCES[iv.src]!.label });
    return rows;
  }

  removalRows(): Record<string, unknown>[] {
    const w = this.world;
    const u = w.unit(w.days.removal, "");
    const ps = u.points.get("steps");
    const rows: Record<string, unknown>[] = [];
    if (!ps) return rows;
    const idx = [...this.data.removalSet(u)].sort((a, b) => a - b);
    for (const i of idx) rows.push({ change: "missing", type: "HKQuantityTypeIdentifierStepCount", start: isoInstant(ps.t[i]!), end: isoInstant(ps.t[i]! + ps.dur[i]!), value: ps.v[i]!, unit: "count", source: SOURCES[ps.src[i]!]!.label });
    return rows;
  }

  // ───────────────────────────────────────────────────────── vault reads

  info(): VaultInfo {
    this.ensureReceipts();
    const head = this.snapshots.find((s) => s.info.id === this.head);
    return {
      location: "memory",
      persistent: false,
      head: this.head,
      snapshots: [...this.snapshots].sort((a, b) => b.info.importedAt - a.info.importedAt).map((s) => ({ ...s.info, versions: { ...s.info.versions } })),
      encrypted: "no",
      bytesUsed: head ? head.info.recordCount * BYTES_PER_RECORD * 3 : 0,
    };
  }

  snapshot(id: string): SnapRec | undefined {
    return this.snapshots.find((s) => s.info.id === id);
  }

  /** The data view for a read: an explicit snapshot, else the time-machine view, else HEAD. */
  viewFor(id?: string | null): SnapView {
    if (id !== undefined && id !== null) {
      if (typeof id !== "string") throw coreError("invalid_query", "snapshot must be a snapshot id.");
      const s = this.snapshot(id);
      if (!s) throw coreError("not_found", `No snapshot ${id}.`);
      return s.view;
    }
    const use = this.viewId ?? this.head;
    if (!use) throw coreError("no_snapshot", "Nothing has been imported yet. Import a Health export to begin.");
    return this.snapshot(use)!.view;
  }

  setView(id: string | null): void {
    if (id === null) {
      this.viewId = null;
      return;
    }
    const s = this.snapshot(id);
    if (!s) throw coreError("not_found", `No snapshot ${id}.`);
    if (s.info.status !== "published" && s.info.status !== "superseded") throw coreError("invalid_query", `Snapshot ${id} is ${s.info.status}; only published snapshots can be viewed.`);
    this.viewId = id;
  }

  receipts(): ImportReceipt[] {
    this.ensureReceipts();
    return [...this.imports].sort((a, b) => b.at - a.at || this.imports.indexOf(b) - this.imports.indexOf(a)).map((r) => structuredClone(r.receipt));
  }

  importRec(importId: string): ImportRec {
    const rec = this.imports.find((r) => r.receipt.importId === importId);
    if (!rec) throw coreError("not_found", `No import ${importId}.`);
    return rec;
  }

  // ───────────────────────────────────────────────────────── events

  onChange(cb: (info: VaultInfo) => void): Unsubscribe {
    this.changeSubs.add(cb);
    return () => {
      this.changeSubs.delete(cb);
    };
  }

  onImported(cb: (r: ImportReceipt) => void): Unsubscribe {
    this.importSubs.add(cb);
    return () => {
      this.importSubs.delete(cb);
    };
  }

  emitChange(): void {
    if (!this.changeSubs.size) return;
    const info = this.info();
    for (const cb of [...this.changeSubs]) {
      try {
        cb(structuredClone(info));
      } catch {
        // a listener's error never breaks the vault
      }
    }
  }

  private emitImported(r: ImportReceipt): void {
    for (const cb of [...this.importSubs]) {
      try {
        cb(structuredClone(r));
      } catch {
        // ignore
      }
    }
  }

  // ───────────────────────────────────────────────────────── ingest

  importArchive(input: ImportInput): Handle<ImportReceipt, ImportProgress> {
    const importId = `imp_${isoInstant(this.clock() + 60)}_${hex8(hash32(`${this.world.seed}|import|${++this.seq}`)).slice(0, 4)}`;
    return createHandle<ImportReceipt, ImportProgress>(importId, async ({ emit, cancelled }) => {
      if (!input || (input.kind !== "file" && input.kind !== "path")) throw coreError("invalid_query", "importArchive needs a file or a path.");
      let digest: string;
      let bytesTotal: number | null;
      let name: string;
      if (input.kind === "file") {
        const f = input.file;
        if (!f || typeof (f as Blob).slice !== "function") throw coreError("invalid_query", "The file could not be read.");
        bytesTotal = f.size;
        name = input.name || "export.zip";
        const head = new Uint8Array(await f.slice(0, 65536).arrayBuffer());
        let h = `${f.size}|`;
        for (let i = 0; i < head.length; i += 1) h += String.fromCharCode(head[i]!);
        digest = digestOf(h);
      } else {
        if (typeof input.path !== "string" || !input.path) throw coreError("invalid_query", "The path is empty.");
        name = input.path.split("/").pop() || "export.zip";
        bytesTotal = null;
        digest = digestOf(`path|${input.path}`);
      }
      this.clockTicks++;
      const startedAt = this.clock();
      const prevId = this.head;
      const prev = prevId ? this.snapshot(prevId)!.view : null;
      const bytes = bytesTotal ?? 52_000_000;
      let elapsed = 0;
      let records = 0;
      const progress = (phase: ImportPhase, frac: number, message: string) => {
        const read = Math.round(bytes * Math.min(1, frac));
        emit({ importId, phase, bytesRead: read, bytesTotal, records, mbPerSecond: elapsed > 0 ? round1(read / 1e6 / (elapsed / 1000)) : 0, familyCounts: familyCounts(records), elapsedMs: Math.round(elapsed), message });
      };
      const base = this.receiptBase(importId, name, digest, startedAt, prevId);
      const cancelledReceipt = (): ImportReceipt => {
        const r: ImportReceipt = { ...base, outcome: "cancelled", snapshot: null, durationMs: Math.round(elapsed), headline: "Import cancelled; nothing changed." };
        this.imports.push({ receipt: r, at: startedAt, view: null, prev, counted: true });
        progress("cancelled", 0, "Cancelled");
        return structuredClone(r);
      };

      // identical archive: known after hashing
      const same = this.imports.find((r) => r.receipt.archiveDigest === digest && (r.receipt.outcome === "published" || r.receipt.outcome === "identical"));
      let target = 0;
      for (const ph of PHASES) {
        if (same && ph.phase !== "digest") break;
        for (let t = 1; t <= ph.ticks; t++) {
          await delay((IMPORT_MS * ph.share * this.stepMs()) / ph.ticks);
          if (cancelled()) return cancelledReceipt();
          elapsed += (IMPORT_MS * ph.share) / ph.ticks;
          if (ph.phase === "scan") {
            if (!target) target = this.recordsUpTo({ id: "x", end: startedAt, revised: false, removal: false }).total;
            records = Math.round((target * t) / ph.ticks);
          }
          const frac = ph.phase === "digest" ? 1 : ph.phase === "unzip" ? t / ph.ticks : 1;
          progress(ph.phase, ph.phase === "digest" ? 1 : frac, phaseMessage(ph.phase, records, bytes, t, ph.ticks));
        }
      }
      if (same) {
        const r: ImportReceipt = {
          ...base,
          outcome: "identical",
          snapshot: same.receipt.snapshot,
          previous: prevId,
          durationMs: Math.round(elapsed),
          recordsScanned: 0,
          headline: "This export is identical to one already imported; nothing changed.",
        };
        this.imports.push({ receipt: r, at: startedAt, view: same.view, prev, counted: true });
        progress("done", 1, "Identical to an earlier import");
        this.emitImported(r);
        return structuredClone(r);
      }
      // publish a new snapshot
      const id = `s_${isoInstant(startedAt)}_${digest.slice(0, 4)}`;
      const view: SnapView = { id, end: this.world.now, revised: prev?.revised ?? false, removal: prev?.removal ?? false };
      this.addSnapshot(view, "published", startedAt, digest);
      this.head = id;
      const rec: ImportRec = { receipt: { ...base, snapshot: id, outcome: "published", durationMs: Math.round(elapsed) }, at: startedAt, view, prev, counted: false };
      this.imports.push(rec);
      this.ensureReceipts();
      progress("done", 1, "Published");
      const out = structuredClone(rec.receipt);
      this.emitImported(out);
      this.emitChange();
      return out;
    });
  }

  private receiptBase(importId: string, name: string, digest: string, at: number, prevId: string | null): ImportReceipt {
    return {
      importId,
      snapshot: null,
      previous: prevId,
      outcome: "failed",
      refusalReasons: [],
      archiveDigest: digest,
      archiveName: name,
      exportDate: this.world.now,
      durationMs: 0,
      mbPerSecond: 0,
      recordsScanned: 0,
      malformedSkipped: 0,
      changes: [],
      newSources: prevId ? [] : SOURCES.map((s) => s.label),
      thinCoverageDays: [],
      affectedDays: null,
      versions: { ...VERSIONS },
      headline: "",
    };
  }

  decide(importId: string, decisions: { groupId: string; decision: "accept" | "keep_previous" }[]): ImportReceipt {
    this.ensureReceipts();
    const rec = this.importRec(importId);
    const r = rec.receipt;
    const snap = r.snapshot ? this.snapshot(r.snapshot) : undefined;
    if (r.outcome !== "staged_for_review" || !snap || snap.info.status !== "ambiguous") throw coreError("invalid_query", `Import ${importId} is not waiting for review.`);
    if (!Array.isArray(decisions)) throw coreError("invalid_query", "decisions must be a list.");
    const byId = new Map(r.changes.map((g) => [g.id, g]));
    const chosen = new Map<string, "accept" | "keep_previous">();
    for (const d of decisions) {
      if (!d || !byId.has(d.groupId)) throw coreError("invalid_query", `No change group ${String(d?.groupId)} in import ${importId}.`);
      if (d.decision !== "accept" && d.decision !== "keep_previous") throw coreError("invalid_query", "A decision must be accept or keep_previous.");
      chosen.set(d.groupId, d.decision);
    }
    const missing = r.changes.filter((g) => g.ambiguous && !chosen.has(g.id)).map((g) => g.id);
    if (missing.length) throw coreError("invalid_query", `Decide every ambiguous change before publishing; still open: ${missing.join(", ")}.`, { missing });
    for (const g of r.changes) if (chosen.has(g.id)) g.decision = chosen.get(g.id)!;
    const rev = r.changes.find((g) => g.cls === "revision");
    const rem = r.changes.find((g) => g.cls === "possible_removal");
    snap.view.revised = rev?.decision === "accept";
    snap.view.removal = rem?.decision === "accept";
    for (const s of this.snapshots) if (s.info.status === "published") s.info.status = "superseded";
    snap.info.status = "published";
    this.head = snap.info.id;
    r.outcome = "published";
    r.headline = `Published after your review: ${decisionWords(rev?.decision, "the revised night")}, ${decisionWords(rem?.decision, "the missing step records")}.`;
    const out = structuredClone(r);
    this.emitImported(out);
    this.emitChange();
    return out;
  }

  discardStaged(importId: string): void {
    const rec = this.importRec(importId);
    const r = rec.receipt;
    const snap = r.snapshot ? this.snapshot(r.snapshot) : undefined;
    if (r.outcome !== "staged_for_review" || !snap) throw coreError("invalid_query", `Import ${importId} is not waiting for review.`);
    this.snapshots.splice(this.snapshots.indexOf(snap), 1);
    r.outcome = "cancelled";
    r.snapshot = null;
    rec.view = null;
    r.headline = "You discarded this import; nothing changed.";
    this.emitChange();
  }

  changeRecords(importId: string, groupId: string, cursor?: string): { rows: Record<string, unknown>[]; nextCursor: string | null } {
    this.ensureReceipts();
    const rec = this.importRec(importId);
    const g = rec.receipt.changes.find((x) => x.id === groupId);
    if (!g) throw coreError("not_found", `No change group ${groupId} in import ${importId}.`);
    let offset = 0;
    if (cursor !== undefined) {
      const m = /^o:(\d+)$/.exec(String(cursor));
      if (!m) throw coreError("invalid_query", "Unknown cursor.");
      offset = +m[1]!;
    }
    const PAGE = 100;
    if (g.cls === "revision" || g.cls === "possible_removal") {
      const all = g.cls === "revision" ? this.revisionRows() : this.removalRows();
      const rows = all.slice(offset, offset + PAGE);
      return { rows, nextCursor: offset + PAGE < all.length ? `o:${offset + PAGE}` : null };
    }
    const view = rec.view!;
    const pts = this.data.raw(g.metric!, g.range.start, g.range.end, view, false, offset, PAGE);
    const def = METRIC_BY_ID.get(g.metric!)!;
    const rows: Record<string, unknown>[] = [];
    for (let i = 0; i < pts.t.length; i++) {
      rows.push({ change: "new", type: g.type, start: isoInstant(pts.t[i]!), end: isoInstant(pts.t[i]! + pts.dur[i]!), value: pts.v[i]!, unit: def.unit, source: SOURCES.find((s) => s.id === pts.sources[pts.source[i]!])?.label ?? pts.sources[pts.source[i]!] });
    }
    return { rows, nextCursor: pts.nextCursor };
  }

  // ───────────────────────────────────────────────────────── settings, backup, restore

  updateSettings(patch: Partial<Settings>): Settings {
    if (!patch || typeof patch !== "object") throw coreError("invalid_query", "Settings patch must be an object.");
    const next: Settings = structuredClone(this.settings);
    const bad = (msg: string) => coreError("invalid_query", msg);
    for (const [k, v] of Object.entries(patch)) {
      switch (k) {
        case "displayZone":
          if (typeof v !== "string" || !validZone(v)) throw bad(`Unknown time zone ${String(v)}.`);
          next.displayZone = v;
          break;
        case "weekStart":
          if (v !== 1 && v !== 7) throw bad("weekStart must be 1 (Monday) or 7 (Sunday).");
          next.weekStart = v;
          break;
        case "sleepDateRule":
          if (v !== "wake_date" && v !== "start_date") throw bad("sleepDateRule must be wake_date or start_date.");
          next.sleepDateRule = v;
          break;
        case "napWindow": {
          const n = v as Settings["napWindow"];
          if (!n || !(n.earliestMin >= 0 && n.latestMin <= 1440 && n.earliestMin < n.latestMin && n.maxHours > 0 && n.maxHours <= 12)) throw bad("napWindow needs 0 ≤ earliestMin < latestMin ≤ 1440 and 0 < maxHours ≤ 12.");
          next.napWindow = { earliestMin: n.earliestMin, latestMin: n.latestMin, maxHours: n.maxHours };
          break;
        }
        case "units":
          if (!v || typeof v !== "object") throw bad("units must be an object of metric id to unit.");
          next.units = { ...(v as Record<string, string>) };
          break;
        case "sourcePriority": {
          const ids = v as string[];
          if (!Array.isArray(ids) || ids.some((id) => !SOURCES.some((s) => s.id === id)) || new Set(ids).size !== ids.length) throw bad("sourcePriority must list known source ids once each.");
          next.sourcePriority = [...ids, ...SOURCES.map((s) => s.id).filter((id) => !ids.includes(id))];
          break;
        }
        case "baselineDays":
          if (v !== 28 && v !== 60 && v !== 90) throw bad("baselineDays must be 28, 60 or 90.");
          next.baselineDays = v;
          break;
        case "fullDataMode":
          if (typeof v !== "boolean") throw bad("fullDataMode must be true or false.");
          next.fullDataMode = v;
          break;
        case "goals": {
          const g = v as Settings["goals"];
          const ok = ["sleep", "energy_fog", "training"];
          if (!Array.isArray(g) || g.some((x) => !ok.includes(x)) || new Set(g).size !== g.length) throw bad("goals must be a list drawn from sleep, energy_fog and training.");
          next.goals = [...g];
          break;
        }
        case "reducedMotion":
          if (v !== "system" && v !== "on" && v !== "off") throw bad("reducedMotion must be system, on or off.");
          next.reducedMotion = v;
          break;
        default:
          throw bad(`Unknown setting ${k}.`);
      }
    }
    this.settings = next;
    this.emitChange();
    return structuredClone(next);
  }

  backup(destination?: string): Handle<{ path: string; bytes: number; digest: string }, { bytes: number; total: number }> {
    return createHandle(`backup:${++this.seq}`, async ({ emit, cancelled, signalCancelled }) => {
      if (destination !== undefined && (typeof destination !== "string" || !destination)) throw coreError("invalid_query", "destination must be a path.");
      const total = this.info().bytesUsed ?? 0;
      for (let k = 1; k <= 5; k++) {
        await delay(80 * this.stepMs());
        if (cancelled()) throw signalCancelled();
        emit({ bytes: Math.round((total * k) / 5), total });
      }
      const path = destination ?? `memory://backups/meridian-${isoDate(localDayOf(this.world.zone, this.clock()))}.meridianbackup`;
      return { path, bytes: total, digest: digestOf(`backup|${this.head}|${total}`) };
    });
  }

  restore(source: string): Handle<VaultInfo, { bytes: number; total: number }> {
    return createHandle(`restore:${++this.seq}`, async ({ emit, cancelled, signalCancelled }) => {
      if (typeof source !== "string" || !source) throw coreError("invalid_query", "source must be the path of a backup.");
      const total = this.info().bytesUsed ?? 0;
      for (let k = 1; k <= 5; k++) {
        await delay(80 * this.stepMs());
        if (cancelled()) throw signalCancelled();
        emit({ bytes: Math.round((total * k) / 5), total });
      }
      // the mock's backups hold the same vault, so restoring leaves the data as it is
      this.emitChange();
      return this.info();
    });
  }
}

function round1(x: number): number {
  return Math.round(x * 10) / 10;
}

function validZone(z: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: z });
    return true;
  } catch {
    return false;
  }
}

function decisionWords(d: "accept" | "keep_previous" | undefined, what: string): string {
  return d === "accept" ? `accepted ${what}` : `kept your earlier version of ${what}`;
}

const FAMILY_SHARE: [string, number][] = [
  ["heart", 0.46],
  ["activity", 0.31],
  ["sleep", 0.08],
  ["environment", 0.07],
  ["breathing", 0.05],
  ["mobility", 0.02],
  ["body", 0.004],
  ["nutrition", 0.006],
];

function familyCounts(records: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [f, s] of FAMILY_SHARE) out[f] = Math.round(records * s);
  return out;
}

function phaseMessage(phase: ImportPhase, records: number, bytes: number, t: number, ticks: number): string {
  switch (phase) {
    case "digest":
      return `Hashing ${(bytes / 1e6).toFixed(1)} MB`;
    case "unzip":
      return t < ticks ? "Unzipping export.xml" : "Unzipped export.xml and 3 route files";
    case "scan":
      return `Reading records: ${groupThousands(records)} so far`;
    case "attachments":
      return "Reading 3 GPX routes and 1 ECG";
    case "diff":
      return "Comparing month buckets with your last export";
    case "stage":
      return "Writing the new records";
    case "derive":
      return "Rebuilding the affected days";
    case "facts":
      return "Recomputing this week's facts";
    case "publish":
      return "Publishing the snapshot";
    default:
      return "";
  }
}

export type { IsoDate };
