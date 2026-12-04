/**
 * The import pipeline: archive bytes in, a published (or staged, or refused) snapshot out
 * (PLAN.md 16.5 and 16.6).
 *
 *   digest → unzip → scan → attachments → diff → stage → publish
 *
 * HEAD moves only at the very end, through the vault's atomic publish, so a failed or cancelled
 * import changes nothing ("rollback is do nothing"). An archive identical to HEAD's is noticed
 * from its digest before anything is unzipped. A snapshot that fails a completeness check is
 * refused; one with possible removals or large revisions to old periods waits in staging for
 * the user's decisions (`decideStaged`).
 */

import type { ChangeGroup, ImportPhase, ImportProgress, ImportReceipt, SnapshotId, VersionStamps } from "../contracts/types";
import { Hash4, LANES } from "../util/hash";
import { Sha256 } from "../util/sha256";
import { digestHex } from "../util/hash";
import { HealthScanner, makeGenericElement, type ScanResult } from "../ingest/scanner";
import { type ByteSource, readZipDirectory, readZipEntry, readZipEntryBytes, ZipError, type ZipEntry } from "../ingest/zip";
import { type GenericElement, monthKey, RecordTable } from "../ingest/model";
import { decodeElementBucket, decodeRecordBucket, digestOfElements, encodeElementBucket, encodeRecordBucket } from "./codec";
import {
  type BucketRef,
  elementKey,
  importIdFor,
  MANIFEST_SCHEMA,
  parseKey,
  personFromMe,
  recordKey,
  type SnapshotManifest,
  snapshotIdFor,
} from "./manifest";
import { affectedRange, type BucketPair, type ElementSide, elementIdentity, elementUnitIndex, type GroupDetail, type ItemKind, reconcile, type RecordSide } from "./reconcile";
import { copyRow, identityHex } from "./table";
import type { PackWriter, Vault } from "./vault";
import { count, rangeText } from "./words";

export const IMPORTER_VERSION = "importer-1";

export interface ImportOptions {
  source: ByteSource;
  /** The file name as the user sees it; shown in receipts, never used as a path. */
  name: string;
  /** UTC seconds of the import (the caller's clock). */
  importedAt: number;
  zone?: string;
  onProgress?: (p: ImportProgress) => void;
  signal?: { aborted: boolean };
  versions?: Partial<VersionStamps>;
  /** Milliseconds clock for durations. Default `performance.now`. */
  clock?: () => number;
  isKnownType?: (type: string) => boolean;
  /**
   * Runs once the new snapshot's objects are in place and before HEAD moves (PLAN.md 16.5 step
   * 8): the core derives the snapshot and works out its facts here, reporting each step, so a
   * snapshot is published only once it can be shown. It may fill the receipt (thin days). A throw
   * or a cancel fails the import and leaves HEAD where it was.
   */
  prepare?: (p: { snapshot: SnapshotId; receipt: ImportReceipt; step: (phase: "derive" | "facts", message?: string) => void; check: () => void }) => Promise<void>;
}

/** What a staged (ambiguous) import keeps so the user can decide later, even after a restart. */
interface ReviewState {
  manifest: SnapshotManifest;
  packs: string[];
  receipt: ImportReceipt;
  /** For each ambiguous group: per bucket, the identities it added and removed. */
  ambiguous: Record<string, { key: string; added: string[]; removed: string[] }[]>;
}

export class ImportCancelled extends Error {
  constructor() {
    super("The import was cancelled.");
    this.name = "ImportCancelled";
  }
}

const XML_NAMES = /(^|\/)export\.xml$/;
const ATTACHMENT = /^(?:[^/]+\/)?(workout-routes\/[^/]+\.gpx|electrocardiograms\/[^/]+\.csv|clinical-records\/[^/]+\.json)$/;

function now(): number {
  return globalThis.performance?.now() ?? 0;
}

/** Imports one archive (a zip or a bare export.xml) into `vault`. Never throws for bad input: it returns a receipt. */
export async function importArchive(vault: Vault, opts: ImportOptions): Promise<ImportReceipt> {
  const clock = opts.clock ?? now;
  const zone = opts.zone ?? "Australia/Sydney";
  const t0 = clock();
  const src = opts.source;
  const versions: VersionStamps = { importer: IMPORTER_VERSION, derive: "none", ...opts.versions };
  let phase: ImportPhase = "digest";
  let bytesRead = 0;
  let records = 0;
  let importId = "i_pending";
  const progress = (message?: string, total: number | null = src.size) => {
    const elapsedMs = clock() - t0;
    opts.onProgress?.({
      importId,
      phase,
      bytesRead,
      bytesTotal: total,
      records,
      mbPerSecond: elapsedMs > 0 ? bytesRead / 1e6 / (elapsedMs / 1000) : 0,
      elapsedMs,
      message,
    });
  };
  const check = () => {
    if (opts.signal?.aborted) throw new ImportCancelled();
  };
  const base = (digest: string): ImportReceipt => ({
    importId,
    snapshot: null,
    previous: null,
    outcome: "failed",
    refusalReasons: [],
    archiveDigest: digest,
    archiveName: opts.name,
    exportDate: null,
    durationMs: 0,
    mbPerSecond: 0,
    recordsScanned: 0,
    malformedSkipped: 0,
    changes: [],
    newSources: [],
    thinCoverageDays: [],
    affectedDays: null,
    versions,
    headline: "",
  });
  const finish = async (r: ImportReceipt, journal = true): Promise<ImportReceipt> => {
    r.durationMs = Math.round(clock() - t0);
    r.mbPerSecond = r.durationMs > 0 ? +(src.size / 1e6 / (r.durationMs / 1000)).toFixed(1) : 0;
    phase = r.outcome === "cancelled" ? "cancelled" : r.outcome === "failed" ? "failed" : r.outcome === "staged_for_review" ? "review" : "done";
    progress(r.headline);
    if (journal) await vault.appendReceipt(r);
    return r;
  };

  let digest = "";
  /** The snapshot once its packs may have moved into place, so a failure can take it back. */
  let placed: { manifest: SnapshotManifest; packs: string[] } | null = null;
  try {
    // ── digest
    const sha = new Sha256();
    const step = 4 << 20;
    for (let at = 0; at < src.size; at += step) {
      check();
      const chunk = await src.read(at, Math.min(step, src.size - at));
      sha.update(chunk);
      bytesRead = at + chunk.length;
      if ((at / step) % 8 === 0) progress("Checking the archive’s fingerprint");
    }
    digest = sha.hex();
    importId = importIdFor(opts.importedAt, digest);
    const head = await vault.headManifest();
    if (head && head.archive.digest === digest) {
      const r = base(digest);
      r.outcome = "identical";
      r.snapshot = head.id;
      r.previous = head.id;
      r.exportDate = head.exportDate;
      r.headline = `This export is identical to the one imported on ${rangeText(zone, head.importedAt, head.importedAt)}. Nothing changed.`;
      return await finish(r);
    }

    // ── unzip and scan
    const scanner = new HealthScanner();
    const attachments: { entry: ZipEntry; path: string }[] = [];
    let zipEntries: ZipEntry[] | null = null;
    const head4 = await src.read(0, 4);
    const isZip = head4[0] === 0x50 && head4[1] === 0x4b;
    bytesRead = 0;
    phase = "unzip";
    progress("Opening the archive");
    if (isZip) {
      zipEntries = await readZipDirectory(src);
      const xml = zipEntries.find((e) => !e.isDirectory && XML_NAMES.test(e.name) && !/export_cda/.test(e.name));
      if (!xml) {
        const r = base(digest);
        r.outcome = "refused_incomplete";
        r.refusalReasons = ["The archive has no export.xml. Is this an Apple Health export?"];
        r.headline = r.refusalReasons[0]!;
        return await finish(r);
      }
      for (const e of zipEntries) {
        const m = ATTACHMENT.exec(e.name);
        if (m && !e.isDirectory) attachments.push({ entry: e, path: m[1]! });
      }
      phase = "scan";
      progress("Reading health records", xml.compressedSize);
      let compressedSeen = 0;
      let lastReport = 0;
      await readZipEntry(
        src,
        xml,
        (chunk) => {
          check();
          scanner.push(chunk);
          compressedSeen += chunk.length;
          bytesRead = Math.min(xml.compressedSize, Math.round((compressedSeen / Math.max(1, xml.size)) * xml.compressedSize));
          if (compressedSeen - lastReport > 16 << 20) {
            lastReport = compressedSeen;
            progress(`Reading ${Math.round(compressedSeen / 1e6)} of ${Math.round(xml.size / 1e6)} MB of health records`, xml.compressedSize);
          }
        },
        { signal: opts.signal },
      );
    } else {
      phase = "scan";
      const step2 = 1 << 20;
      for (let at = 0; at < src.size; at += step2) {
        check();
        const chunk = await src.read(at, Math.min(step2, src.size - at));
        scanner.push(chunk);
        bytesRead = at + chunk.length;
        if ((at / step2) % 32 === 0) progress(`Reading ${Math.round(bytesRead / 1e6)} MB of health records`);
      }
    }
    check();
    const scan = scanner.finish();
    records = scan.records.n;
    progress(`Read ${count(records)} records`);

    // ── completeness, part one: the file itself
    const refusals: string[] = [];
    if (!scan.stats.closed || scan.stats.truncated) refusals.push("The export file stops part-way through, so this snapshot is incomplete. Export again from the Health app.");
    if (scan.records.n === 0 && scan.elements.length === 0) refusals.push("The export holds no health records.");
    if (head && scan.header.exportDate === scan.header.exportDate && scan.header.exportDate < head.exportDate) {
      refusals.push(`This export (${rangeText(zone, scan.header.exportDate, scan.header.exportDate)}) is older than the one you already have (${rangeText(zone, head.exportDate, head.exportDate)}).`);
    }

    // ── attachments
    phase = "attachments";
    progress(attachments.length ? `Storing ${attachments.length} attached files` : "No attached files");
    const attachmentRefs: SnapshotManifest["attachments"] = {};
    if (zipEntries && refusals.length === 0) {
      let k = 0;
      for (const a of attachments) {
        check();
        const bytes = await readZipEntryBytes(src, a.entry, 64 << 20);
        const d = new Sha256().update(bytes).hex();
        const ext = a.path.slice(a.path.lastIndexOf(".") + 1).toLowerCase();
        const path = await vault.putAttachment(d, ext, bytes);
        attachmentRefs[a.path] = { digest: d, bytes: bytes.length, path };
        if (++k % 10 === 0) progress(`Stored ${k} of ${attachments.length} attached files`);
      }
    }
    // A route file's name follows the export's clock (NOTES.md E10), and a stored workout keeps
    // the name it was first stored with, so older names stay listed beside the new ones.
    for (const [name, ref] of Object.entries(head?.attachments ?? {})) {
      if (name.startsWith("workout-routes/") && !(name in attachmentRefs)) attachmentRefs[name] = ref;
    }

    // ── diff
    phase = "diff";
    progress("Comparing with your last export");
    const next = bucketsOfScan(scan);
    const prevBuckets = head?.buckets ?? {};
    const changedKeys: string[] = [];
    for (const [key, b] of next) if (prevBuckets[key]?.digest !== b.digest) changedKeys.push(key);
    for (const key of Object.keys(prevBuckets)) if (!next.has(key)) changedKeys.push(key);
    changedKeys.sort();
    progress(`Comparing ${count(next.size)} month buckets with your last export: ${count(changedKeys.length)} changed`);

    // Completeness, part two: a type with many records in HEAD that vanished entirely.
    if (head) {
      const before = typeCounts(prevBuckets);
      const after = new Map<string, number>();
      for (const b of next.values()) if (b.kind === "records") after.set(b.type, (after.get(b.type) ?? 0) + b.count);
      for (const [type, n] of before) {
        if (n >= 1000 && !after.has(type)) refusals.push(`All ${count(n)} records of one type (${type}) are missing from this export.`);
      }
    }
    if (refusals.length > 0) {
      const r = base(digest);
      r.outcome = "refused_incomplete";
      r.previous = head?.id ?? null;
      r.refusalReasons = refusals;
      r.recordsScanned = scan.records.n;
      r.malformedSkipped = scan.stats.malformed;
      r.exportDate = finiteOrNull(scan.header.exportDate);
      r.headline = `Not imported: ${refusals[0]}`;
      return await finish(r);
    }

    const pairs: BucketPair[] = [];
    for (const key of changedKeys) {
      check();
      const nb = next.get(key);
      const pref = prevBuckets[key];
      const k = parseKey(key);
      const pair: BucketPair = { key, kind: k.kind, type: k.type, next: null, prev: null };
      if (k.kind === "records") {
        if (nb) pair.next = { table: scan.records, rows: nb.rows! } satisfies RecordSide;
        if (pref) {
          const d = await vault.readRecordBucket(pref);
          pair.prev = { table: d.table, rows: allRows(d.table.n) } satisfies RecordSide;
        }
      } else {
        if (nb) pair.next = { elements: nb.elements! } satisfies ElementSide;
        if (pref) pair.prev = { elements: await elementsOf(vault, pref) } satisfies ElementSide;
      }
      pairs.push(pair);
    }
    const unitIndex = typeUnitIndex(scan.records);
    let elementUnits: Set<string> | null = null;
    const rec = reconcile(pairs, {
      zone,
      previousExportDate: head ? head.exportDate : null,
      nextHasUnit: (type, unit) => unitIndex.has(`${type}\u0000${unit}`),
      nextHasElementUnit: (type, unit) => {
        elementUnits ??= elementUnitIndex([...next.values()].flatMap((b) => b.elements ?? []));
        return elementUnits.has(`${type}\u0000${unit}`);
      },
      nextHasSource: (source) => scan.records.strings.find(source) !== 0 && sourceUsed(scan.records, source),
      isKnownType: opts.isKnownType,
    });
    const groups = rec.groups.map((g) => g.group);
    const ambiguous = groups.some((g) => g.ambiguous);

    // ── stage
    phase = "stage";
    progress(`Saving ${count(changedKeys.length)} changed buckets`);
    const writer = vault.packWriter(importId);
    const buckets: Record<string, BucketRef> = {};
    // Newest months first, so the buckets a weekly import touches cluster in few packs.
    const keys = [...next.keys()].sort((a, b) => (parseKey(b).month < parseKey(a).month ? -1 : parseKey(b).month > parseKey(a).month ? 1 : a < b ? -1 : 1));
    let staged = 0;
    for (const key of keys) {
      check();
      const nb = next.get(key)!;
      const pref = prevBuckets[key];
      if (pref && pref.digest === nb.digest) {
        buckets[key] = pref;
        continue;
      }
      const k = parseKey(key);
      const bytes = k.kind === "records" ? encodeRecordBucket(scan.records, nb.rows!, k.type, k.month) : encodeElementBucket(nb.elements!, k.type, k.month);
      const where = await writer.add(bytes);
      buckets[key] = { digest: nb.digest, count: nb.count, ...where, first: nb.first, last: nb.last };
      if (++staged % 50 === 0) progress(`Saved ${count(staged)} of ${count(changedKeys.length)} changed buckets`);
    }
    await writer.flush();

    const exportDate = scan.header.exportDate;
    const id = snapshotIdFor(exportDate, digest);
    const manifest = buildManifest(id, head?.id ?? null, importId, digest, opts, scan, buckets, attachmentRefs, versions);
    manifest.status = ambiguous ? "ambiguous" : "staged";

    const r = base(digest);
    r.snapshot = ambiguous ? null : id;
    r.previous = head?.id ?? null;
    r.exportDate = finiteOrNull(exportDate);
    r.recordsScanned = scan.records.n;
    r.malformedSkipped = scan.stats.malformed;
    r.changes = groups;
    r.newSources = newSources(scan, head ? await sourcesOf(vault, head) : new Set());
    r.affectedDays = affectedRange(rec.affectedDays);
    r.headline = headline(rec.groups, scan.records.n, head === null, ambiguous);

    if (ambiguous) {
      r.outcome = "staged_for_review";
      const review: ReviewState = { manifest, packs: writer.packs, receipt: r, ambiguous: ambiguousIdentities(rec.groups, pairs) };
      await vault.writeStagingJson(importId, "review.json", review);
      return await finish(r);
    }
    placed = { manifest, packs: writer.packs };
    if (opts.prepare) {
      await vault.place(manifest, writer.packs, importId);
      const step = (p: "derive" | "facts", message?: string) => {
        check();
        phase = p;
        progress(message);
      };
      await opts.prepare({ snapshot: id, receipt: r, step, check });
      check();
    }
    phase = "publish";
    progress("Publishing the new snapshot");
    await vault.publish(manifest, writer.packs, importId);
    placed = null;
    r.outcome = "published";
    return await finish(r);
  } catch (e) {
    // Undo a placed snapshot first (S29). If that fails too, the staging folder stays, so the
    // next open finds the import unfinished and finishes undoing it.
    const undone = placed === null || (await vault.unplace(placed.manifest, placed.packs, importId).then(() => true, () => false));
    if (undone) await vault.discardStaging(importId).catch(() => undefined);
    const r = base(digest);
    // The zip reader reports a cancel (or an error thrown from our chunk callback) as its own error.
    if (e instanceof ImportCancelled || opts.signal?.aborted) {
      r.outcome = "cancelled";
      r.headline = "Import cancelled. Nothing changed.";
    } else if (e instanceof ZipError) {
      r.outcome = "refused_incomplete";
      r.refusalReasons = [`The archive is damaged: ${e.message}`];
      r.headline = `Not imported: the archive is damaged (${e.message})`;
    } else {
      r.outcome = "failed";
      r.refusalReasons = [e instanceof Error ? e.message : String(e)];
      r.headline = `The import failed: ${r.refusalReasons[0]}`;
    }
    return await finish(r, r.outcome !== "cancelled" || digest !== "");
  }
}

/** Applies the user's decisions to a staged import and publishes it. */
export async function decideStaged(
  vault: Vault,
  importId: string,
  decisions: { groupId: string; decision: "accept" | "keep_previous" }[],
  o: Pick<ImportOptions, "prepare"> = {},
): Promise<ImportReceipt> {
  const review = await vault.readStagingJson<ReviewState>(importId, "review.json");
  if (review === null) throw Object.assign(new Error(`No staged import ${importId}`), { code: "not_found" });
  const head = await vault.headManifest();
  if ((head?.id ?? null) !== review.manifest.parent) {
    throw Object.assign(new Error("Another export was published since this one was staged; import it again."), { code: "stale_snapshot" });
  }
  const groups = review.receipt.changes.map((g) => ({ ...g }));
  const rejected = new Set<string>();
  for (const d of decisions) {
    const g = groups.find((x) => x.id === d.groupId);
    if (!g) throw Object.assign(new Error(`No change group ${d.groupId}`), { code: "not_found" });
    if (!g.ambiguous) throw Object.assign(new Error(`Change group ${d.groupId} does not need a decision`), { code: "invalid_query" });
    g.decision = d.decision;
    if (d.decision === "keep_previous") rejected.add(d.groupId);
  }
  for (const g of groups) if (g.ambiguous && !g.decision) g.decision = "accept";

  const manifest: SnapshotManifest = { ...review.manifest, buckets: { ...review.manifest.buckets }, decisions };
  const stagingDir = `staging/${importId}`;
  if (rejected.size > 0) {
    // Per bucket: identities to take back out of the new version and to restore from the old one.
    const perKey = new Map<string, { drop: Map<string, number>; restore: Map<string, number> }>();
    for (const gid of rejected) {
      for (const m of review.ambiguous[gid] ?? []) {
        let e = perKey.get(m.key);
        if (!e) {
          e = { drop: new Map(), restore: new Map() };
          perKey.set(m.key, e);
        }
        for (const id of m.added) e.drop.set(id, (e.drop.get(id) ?? 0) + 1);
        for (const id of m.removed) e.restore.set(id, (e.restore.get(id) ?? 0) + 1);
      }
    }
    // Pack names must not collide with the ones already staged.
    const writer: PackWriter = vault.packWriter(importId, `${importId}_d`);
    for (const [key, e] of perKey) {
      const k = parseKey(key);
      const newRef = review.manifest.buckets[key];
      const oldRef = head?.buckets[key];
      if (k.kind === "records") {
        const out = new RecordTable(1 << 10);
        const h = new Hash4();
        if (newRef) {
          const t = decodeRecordBucket(await vault.readObject(newRef, stagingDir)).table;
          for (let i = 0; i < t.n; i++) {
            const id = identityHex(t, i);
            const left = e.drop.get(id) ?? 0;
            if (left > 0) e.drop.set(id, left - 1);
            else copyRow(t, i, out, h);
          }
        }
        if (oldRef) {
          const t = (await vault.readRecordBucket(oldRef)).table;
          for (let i = 0; i < t.n; i++) {
            const id = identityHex(t, i);
            const left = e.restore.get(id) ?? 0;
            if (left > 0) {
              e.restore.set(id, left - 1);
              copyRow(t, i, out, h);
            }
          }
        }
        if (out.n === 0) {
          delete manifest.buckets[key];
          continue;
        }
        const rows = allRows(out.n);
        const bytes = encodeRecordBucket(out, rows, k.type, k.month);
        const where = await writer.add(bytes);
        let first = Infinity;
        let last = -Infinity;
        for (let i = 0; i < out.n; i++) {
          first = Math.min(first, out.start[i]!);
          last = Math.max(last, out.end[i]!);
        }
        manifest.buckets[key] = { digest: digestRows(out), count: out.n, ...where, first, last };
      } else {
        const kept: GenericElement[] = [];
        if (newRef) {
          for (const el of await elementsOf(vault, newRef, stagingDir)) {
            const id = elementIdentity(el);
            const left = e.drop.get(id) ?? 0;
            if (left > 0) e.drop.set(id, left - 1);
            else kept.push(el);
          }
        }
        if (oldRef) {
          for (const el of await elementsOf(vault, oldRef)) {
            const id = elementIdentity(el);
            const left = e.restore.get(id) ?? 0;
            if (left > 0) {
              e.restore.set(id, left - 1);
              kept.push(el);
            }
          }
        }
        if (kept.length === 0) {
          delete manifest.buckets[key];
          continue;
        }
        const where = await writer.add(encodeElementBucket(kept, k.type, k.month));
        manifest.buckets[key] = { digest: digestOfElements(kept), count: kept.length, ...where, first: kept[0]!.start || 0, last: kept[kept.length - 1]!.start || 0 };
      }
    }
    await writer.flush();
    review.packs.push(...writer.packs);
  }
  // Only packs some bucket still points at are kept; the id stays tied to the archive digest.
  const used = new Set(Object.values(manifest.buckets).map((b) => b.pack));
  const packs = review.packs.filter((p) => used.has(p));
  recount(manifest);
  const kept = groups.filter((g) => g.decision === "keep_previous").length;
  const receipt: ImportReceipt = {
    ...review.receipt,
    snapshot: manifest.id,
    outcome: "published",
    changes: groups,
    headline: `${review.receipt.headline.replace(/ It waits for your review\.$/, "")} Published after review${kept ? `, keeping ${kept} ${kept === 1 ? "group" : "groups"} as before` : ""}.`,
  };
  // Derived before publishing, as an import is. A failure, here or while publishing, leaves the
  // import staged for review, its packs and manifest back in staging (S29).
  try {
    if (o.prepare) {
      await vault.place(manifest, packs, importId);
      await o.prepare({ snapshot: manifest.id, receipt, step: () => undefined, check: () => undefined });
    }
    await vault.publish(manifest, packs, importId);
  } catch (e) {
    await vault.unplace(manifest, packs, importId).catch(() => undefined);
    throw e;
  }
  await vault.appendReceipt(receipt);
  return receipt;
}

export async function discardStaged(vault: Vault, importId: string): Promise<void> {
  const review = await vault.readStagingJson<ReviewState>(importId, "review.json");
  await vault.discardStaging(importId);
  if (review) {
    await vault.appendReceipt({ ...review.receipt, outcome: "cancelled", headline: "Staged import discarded. Nothing changed." });
  }
}

// ───────────────────────────────────────────────────────────── helpers

interface NextBucket {
  kind: "records" | "elements";
  type: string;
  month: string;
  digest: string;
  count: number;
  rows?: Uint32Array;
  elements?: GenericElement[];
  first: number;
  last: number;
}

/** Groups a scan's records and elements into buckets with digests and time ranges. */
export function bucketsOfScan(scan: ScanResult): Map<string, NextBucket> {
  const out = new Map<string, NextBucket>();
  const t = scan.records;
  const nb = scan.buckets.length;
  const counts = new Uint32Array(nb);
  for (let i = 0; i < t.n; i++) counts[t.bucket[i]!]!++;
  const rows = scan.buckets.map((_, b) => new Uint32Array(counts[b]!));
  const fill = new Uint32Array(nb);
  const first = new Float64Array(nb).fill(Infinity);
  const last = new Float64Array(nb).fill(-Infinity);
  for (let i = 0; i < t.n; i++) {
    const b = t.bucket[i]!;
    rows[b]![fill[b]!++] = i;
    const s = t.start[i]!;
    const e = t.end[i]!;
    if (s < first[b]!) first[b] = s;
    if (e > last[b]!) last[b] = e;
  }
  scan.buckets.forEach((b, id) => {
    if (b.count === 0) return;
    const type = t.strings.get(b.typeId);
    const month = monthKey(b.monthIndex);
    out.set(recordKey(type, month), {
      kind: "records",
      type,
      month,
      digest: digestHex(b.count, scan.bucketSums, id * LANES),
      count: b.count,
      rows: rows[id],
      first: first[id]!,
      last: last[id]!,
    });
  });
  const byKey = new Map<string, GenericElement[]>();
  for (const e of scan.elements) {
    const key = elementKey(e.tag, e.month);
    const list = byKey.get(key);
    if (list) list.push(e);
    else byKey.set(key, [e]);
  }
  for (const [key, list] of byKey) {
    const k = parseKey(key);
    let f = Infinity;
    let l = -Infinity;
    for (const e of list) {
      if (e.start === e.start) {
        f = Math.min(f, e.start);
        l = Math.max(l, e.start);
      }
    }
    out.set(key, {
      kind: "elements",
      type: k.type,
      month: k.month,
      digest: digestOfElements(list),
      count: list.length,
      elements: list,
      first: f === Infinity ? 0 : f,
      last: l === -Infinity ? 0 : l,
    });
  }
  return out;
}

function allRows(n: number): Uint32Array {
  const r = new Uint32Array(n);
  for (let i = 0; i < n; i++) r[i] = i;
  return r;
}

function digestRows(t: RecordTable): string {
  const sums = new Uint32Array(LANES);
  for (let i = 0; i < t.n; i++) for (let k = 0; k < LANES; k++) sums[k] = sums[k]! + t.hash[i * LANES + k]!;
  return digestHex(t.n, sums, 0);
}

async function elementsOf(vault: Vault, ref: BucketRef, stagingDir?: string): Promise<GenericElement[]> {
  const d = decodeElementBucket(await vault.readObject(ref, stagingDir));
  // dated exactly as the scanner dates the new export's elements, so the two sides pair
  return d.nodes.map((node) => ({ ...makeGenericElement(node), month: d.header.month }));
}

function typeCounts(buckets: Record<string, BucketRef>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [key, b] of Object.entries(buckets)) {
    const k = parseKey(key);
    if (k.kind === "records") out.set(k.type, (out.get(k.type) ?? 0) + b.count);
  }
  return out;
}

function typeUnitIndex(t: RecordTable): Set<string> {
  const seen = new Set<number>();
  const out = new Set<string>();
  for (let i = 0; i < t.n; i++) {
    const key = t.type[i]! * 65536 + t.unit[i]!;
    if (seen.has(key)) continue;
    seen.add(key);
    out.add(`${t.strings.get(t.type[i]!)}\u0000${t.strings.get(t.unit[i]!)}`);
  }
  return out;
}

const sourceUseCache = new WeakMap<RecordTable, Set<number>>();
function sourceUsed(t: RecordTable, source: string): boolean {
  let used = sourceUseCache.get(t);
  if (!used) {
    used = new Set<number>();
    for (let i = 0; i < t.n; i++) used.add(t.source[i]!);
    sourceUseCache.set(t, used);
  }
  return used.has(t.strings.find(source));
}

function finiteOrNull(x: number): number | null {
  return Number.isFinite(x) ? x : null;
}

function buildManifest(
  id: SnapshotId,
  parent: SnapshotId | null,
  importId: string,
  digest: string,
  opts: ImportOptions,
  scan: ScanResult,
  buckets: Record<string, BucketRef>,
  attachments: SnapshotManifest["attachments"],
  versions: VersionStamps,
): SnapshotManifest {
  const m: SnapshotManifest = {
    schema: MANIFEST_SCHEMA,
    id,
    parent,
    status: "staged",
    importId,
    archive: { digest, name: opts.name, bytes: opts.source.size },
    exportDate: scan.header.exportDate,
    exportOffsetMinutes: scan.header.exportOffsetMinutes,
    importedAt: opts.importedAt,
    formatVersion: scan.header.formatVersion,
    locale: scan.header.locale,
    person: personFromMe(scan.header.me),
    recordCount: 0,
    elementCount: 0,
    typeCount: 0,
    firstRecord: 0,
    lastRecord: 0,
    buckets,
    attachments,
    scan: { bytes: scan.stats.bytes, malformed: scan.stats.malformed, closed: scan.stats.closed, truncated: scan.stats.truncated },
    versions,
  };
  recount(m);
  return m;
}

function recount(m: SnapshotManifest): void {
  let records = 0;
  let elements = 0;
  let first = Infinity;
  let last = -Infinity;
  const types = new Set<string>();
  for (const [key, b] of Object.entries(m.buckets)) {
    const k = parseKey(key);
    if (k.kind === "records") {
      records += b.count;
      types.add(k.type);
      if (b.first < first) first = b.first;
      if (b.last > last) last = b.last;
    } else elements += b.count;
  }
  m.recordCount = records;
  m.elementCount = elements;
  m.typeCount = types.size;
  m.firstRecord = first === Infinity ? 0 : first;
  m.lastRecord = last === -Infinity ? 0 : last;
}

async function sourcesOf(vault: Vault, m: SnapshotManifest): Promise<Set<string>> {
  // Sources are not in the manifest; the newest month of each type is enough to know them.
  const newest = new Map<string, string>();
  for (const key of Object.keys(m.buckets)) {
    const k = parseKey(key);
    if (k.kind !== "records") continue;
    const cur = newest.get(k.type);
    if (cur === undefined || parseKey(cur).month < k.month) newest.set(k.type, key);
  }
  const out = new Set<string>();
  for (const key of newest.values()) {
    const t = (await vault.readRecordBucket(m.buckets[key]!)).table;
    for (let i = 0; i < t.n; i++) out.add(t.strings.get(t.source[i]!));
  }
  return out;
}

function newSources(scan: ScanResult, known: Set<string>): string[] {
  if (known.size === 0) return [];
  const t = scan.records;
  const seen = new Set<number>();
  const out: string[] = [];
  for (let i = 0; i < t.n; i++) {
    const s = t.source[i]!;
    if (seen.has(s)) continue;
    seen.add(s);
    const name = t.strings.get(s);
    if (!known.has(name)) out.push(name);
  }
  return out.sort();
}

function ambiguousIdentities(groups: GroupDetail[], pairs: BucketPair[]): ReviewState["ambiguous"] {
  const out: ReviewState["ambiguous"] = {};
  const byKey = new Map(pairs.map((p) => [p.key, p]));
  for (const g of groups) {
    if (!g.group.ambiguous) continue;
    out[g.group.id] = g.members.map((m) => {
      const p = byKey.get(m.key)!;
      const ids = (side: RecordSide | ElementSide | null, idx: number[]) => {
        if (!side) return [];
        if ("table" in side) return idx.map((k) => identityHex(side.table, side.rows[k]!));
        return idx.map((k) => elementIdentity(side.elements[k]!));
      };
      return { key: m.key, added: ids(p.next, m.added), removed: ids(p.prev, m.removed) };
    });
  }
  return out;
}

const KIND_WORDS: Record<ItemKind, [string, string]> = {
  record: ["record", "records"],
  workout: ["workout", "workouts"],
  summary: ["daily activity summary", "daily activity summaries"],
  other: ["other entry", "other entries"],
};

/** "98,770 records, 312 workouts and 135 daily activity summaries": records, the receipt's "records scanned", kept apart from the rest. */
function itemList(details: GroupDetail[], adjective = ""): string {
  const by = new Map<ItemKind, number>();
  for (const d of details) by.set(d.kind, (by.get(d.kind) ?? 0) + d.group.count);
  const parts = (["record", "workout", "summary", "other"] as const)
    .filter((k) => by.get(k))
    .map((k) => {
      const n = by.get(k)!;
      const [one, many] = KIND_WORDS[k];
      const word = n === 1 ? one : many;
      if (!adjective) return `${count(n)} ${word}`;
      return k === "other" ? `${count(n)} other ${adjective} ${n === 1 ? "entry" : "entries"}` : `${count(n)} ${adjective} ${word}`;
    });
  return parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

function headline(details: GroupDetail[], records: number, first: boolean, ambiguous: boolean): string {
  // the change groups count every item, as the receipt's table does, and each kind is named
  if (first) return `First import: ${itemList(details) || `${count(records)} ${records === 1 ? "record" : "records"}`}.`;
  const groups = details.map((d) => d.group);
  const parts: string[] = [];
  const total = (cls: string) => groups.filter((g) => g.cls === cls).reduce((s, g) => s + g.count, 0);
  const added = itemList(details.filter((d) => d.group.cls === "new"), "new");
  if (added) parts.push(added);
  const late = total("late_addition");
  if (late) parts.push(`${count(late)} added to older days`);
  const rev = total("revision");
  if (rev) parts.push(`${count(rev)} revised`);
  const rem = total("possible_removal");
  if (rem) parts.push(`${count(rem)} possibly removed`);
  const units = groups.filter((g) => g.cls === "unit_change").length;
  if (units) parts.push(`${units} unit ${units === 1 ? "change" : "changes"}`);
  const renames = groups.filter((g) => g.cls === "source_rename").length;
  if (renames) parts.push(`${renames} renamed ${renames === 1 ? "source" : "sources"}`);
  const text = parts.length ? `${parts.join(", ")}.` : "No records changed since your last export.";
  return ambiguous ? `${text} It waits for your review.` : text;
}
