/**
 * Snapshot manifests and bucket keys (PLAN.md 16.5, 17.1; NOTES.md S1, S11, S14).
 *
 * A manifest names every bucket of one snapshot and where its object lives. Buckets that did
 * not change between two imports point at the same object, so keeping every snapshot costs
 * only what changed. Nothing from `<Me>` is kept except birth year and biological sex (S14).
 */

import type { SnapshotId, SnapshotStatus, VersionStamps } from "../contracts/types";

export const MANIFEST_SCHEMA = 1;

/** Where one bucket object is stored: a byte range inside an immutable pack file. */
export interface BucketRef {
  digest: string;
  count: number;
  pack: string;
  offset: number;
  length: number;
  /** Earliest start and latest end of the bucket's contents, UTC seconds (NaN-free; 0 if undated). */
  first: number;
  last: number;
}

export interface AttachmentRef {
  /** SHA-256 of the file's bytes, hex. */
  digest: string;
  bytes: number;
  /** Path inside the vault: `attachments/<ab>/<digest>.<ext>`. */
  path: string;
}

export interface SnapshotManifest {
  schema: number;
  id: SnapshotId;
  parent: SnapshotId | null;
  status: SnapshotStatus;
  importId: string;
  archive: { digest: string; name: string; bytes: number };
  exportDate: number;
  exportOffsetMinutes: number;
  importedAt: number;
  formatVersion: string | null;
  locale: string | null;
  person: { birthYear: number | null; sex: string | null };
  recordCount: number;
  elementCount: number;
  typeCount: number;
  firstRecord: number;
  lastRecord: number;
  /** Bucket key → object. Keys come from `recordKey` and `elementKey`. */
  buckets: Record<string, BucketRef>;
  /** Path inside the export (for example `workout-routes/route_….gpx`) → stored file. */
  attachments: Record<string, AttachmentRef>;
  scan: { bytes: number; malformed: number; closed: boolean; truncated: boolean };
  versions: VersionStamps;
  decisions?: { groupId: string; decision: "accept" | "keep_previous" }[];
}

/** `R|<type>|<YYYY-MM>`: the records of one type whose start falls in one UTC month. */
export function recordKey(type: string, month: string): string {
  return `R|${type}|${month}`;
}

/** `E|<tag>|<YYYY-MM>`: the top-level elements of one tag dated in one UTC month. */
export function elementKey(tag: string, month: string): string {
  return `E|${tag}|${month}`;
}

export interface ParsedKey {
  kind: "records" | "elements";
  type: string;
  month: string;
}

export function parseKey(key: string): ParsedKey {
  const a = key.indexOf("|");
  const b = key.lastIndexOf("|");
  if (a < 0 || b <= a) throw new Error(`Not a bucket key: ${key}`);
  return { kind: key[0] === "R" ? "records" : "elements", type: key.slice(a + 1, b), month: key.slice(b + 1) };
}

function compact(utcSeconds: number): string {
  // 2026-11-30T03:12:00.000Z → 20261130T031200Z: no colons, so the id is a safe file name everywhere.
  return new Date(utcSeconds * 1000).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

export function snapshotIdFor(exportDate: number, archiveDigest: string): SnapshotId {
  const when = exportDate === exportDate ? compact(exportDate) : "undated";
  return `s_${when}_${archiveDigest.slice(0, 8)}`;
}

export function importIdFor(importedAt: number, archiveDigest: string): string {
  return `i_${compact(importedAt)}_${archiveDigest.slice(0, 8)}`;
}

/** Only ids this code made are ever used as file names. */
export function assertSafeId(id: string): void {
  if (!/^[a-z]_[0-9A-Za-z_]+$/.test(id)) throw new Error(`Unsafe vault id: ${id}`);
}

/** Birth year from `<Me>`'s date of birth; the full date never leaves the device (S14). */
export function personFromMe(me: Record<string, string>): { birthYear: number | null; sex: string | null } {
  const dob = me["HKCharacteristicTypeIdentifierDateOfBirth"] ?? "";
  const m = /^(\d{4})-\d{2}-\d{2}/.exec(dob);
  const sexText = me["HKCharacteristicTypeIdentifierBiologicalSex"] ?? "";
  const sex = sexText.replace(/^HKBiologicalSex/, "").toLowerCase() || null;
  return { birthYear: m ? +m[1]! : null, sex: sex === "notset" ? null : sex };
}
