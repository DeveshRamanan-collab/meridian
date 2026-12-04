/**
 * The tamper-evident audit trail (PLAN.md 22.3, A64; NOTES T3).
 *
 * Each record holds the previous record's hash; the first, written at lock, holds the protocol's
 * hash. A record's own hash is SHA-256 of the record written canonically (keys sorted) without
 * its `hash`. Changing, removing or reordering any line, or the protocol, breaks the chain at
 * that point. Pure: records in, records and the check out. The file is one JSON record a line.
 */
import type { AuditRecord } from "../contracts/experiments";
import { stableJson } from "../engine/data";
import { sha256Hex } from "../util/sha256";

const utf8 = new TextEncoder();

export function recordHash(r: Omit<AuditRecord, "hash">): string {
  return sha256Hex(utf8.encode(stableJson({ seq: r.seq, at: r.at, kind: r.kind, data: r.data, prev: r.prev })));
}

/** The next record after `last` (or the first, linked to the protocol's hash). */
export function nextRecord(last: AuditRecord | null, protocolHash: string, at: number, kind: AuditRecord["kind"], data: Record<string, unknown>): AuditRecord {
  const base = { seq: last ? last.seq + 1 : 0, at, kind, data, prev: last ? last.hash : protocolHash };
  return { ...base, hash: recordHash(base) };
}

export const encodeRecord = (r: AuditRecord) => `${stableJson(r)}\n`;

/** The records of a trail file; a line that is not a record becomes null, so the check can point at it. */
export function parseTrail(text: string): (AuditRecord | null)[] {
  return text
    .split("\n")
    .filter((l) => l.length > 0)
    .map((l) => {
      try {
        const r = JSON.parse(l) as AuditRecord;
        return r && typeof r === "object" && typeof r.hash === "string" && typeof r.prev === "string" && typeof r.seq === "number" ? r : null;
      } catch {
        return null;
      }
    });
}

/** Whether every record's hash and link hold, and where the first break is (by line, from 0). */
export function checkTrail(records: (AuditRecord | null)[], protocolHash: string): { intact: boolean; brokenAt: number | null } {
  let prev = protocolHash;
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (!r || r.seq !== i || r.prev !== prev || recordHash(r) !== r.hash) return { intact: false, brokenAt: i };
    prev = r.hash;
  }
  if (records.length === 0 || records[0]!.kind !== "locked") return { intact: false, brokenAt: 0 };
  return { intact: true, brokenAt: null };
}
