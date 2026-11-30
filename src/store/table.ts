/**
 * Helpers over `RecordTable` rows that the store needs: identity text, field comparison
 * across tables with different string ids, and copying rows between tables.
 */

import { Hash4, LANES } from "../util/hash";
import { hashRecordAt } from "../ingest/identity";
import { RecordTable } from "../ingest/model";

/** The 32-hex-digit identity of row `i`. */
export function identityHex(t: RecordTable, i: number): string {
  let s = "";
  for (let k = 0; k < LANES; k++) s += (t.hash[i * LANES + k]! >>> 0).toString(16).padStart(8, "0");
  return s;
}

/** The value of row `i` as a comparable key: text values and numbers never collide. */
export function valueKey(t: RecordTable, i: number): string {
  const vs = t.vstr[i]!;
  if (vs !== 0) return `s:${t.strings.get(vs)}`;
  const v = t.vnum[i]!;
  return v === v ? `n:${v}` : "none";
}

function metaText(t: RecordTable, i: number): string {
  const m = t.meta[i]!;
  return m === 0 ? "" : JSON.stringify(t.metaSets.entries(m));
}

function beatsText(t: RecordTable, i: number): string {
  const n = t.beatN[i]!;
  if (n === 0) return "";
  const at = t.beatAt[i]!;
  return Array.from(t.beats.bpm.subarray(at, at + n)).join(",");
}

function extrasText(t: RecordTable, i: number): string {
  const x = t.extras.get(i);
  return x === undefined ? "" : [...x].sort().join("\u0001");
}

/** Which identity fields differ between row `i` of `a` and row `j` of `b`. */
export function differingFields(a: RecordTable, i: number, b: RecordTable, j: number): string[] {
  const out: string[] = [];
  const sa = a.strings;
  const sb = b.strings;
  if (sa.get(a.type[i]!) !== sb.get(b.type[j]!)) out.push("type");
  if (sa.get(a.source[i]!) !== sb.get(b.source[j]!)) out.push("source");
  if (sa.get(a.version[i]!) !== sb.get(b.version[j]!)) out.push("version");
  if (sa.get(a.device[i]!) !== sb.get(b.device[j]!)) out.push("device");
  if (sa.get(a.unit[i]!) !== sb.get(b.unit[j]!)) out.push("unit");
  if (!Object.is(a.creation[i], b.creation[j])) out.push("creation");
  if (a.start[i] !== b.start[j]) out.push("start");
  if (a.end[i] !== b.end[j]) out.push("end");
  if (valueKey(a, i) !== valueKey(b, j)) out.push("value");
  if (metaText(a, i) !== metaText(b, j)) out.push("metadata");
  if (beatsText(a, i) !== beatsText(b, j)) out.push("beats");
  if (extrasText(a, i) !== extrasText(b, j)) out.push("extras");
  return out;
}

/** Appends row `i` of `src` to `dst`, re-interning its strings, and computes its identity. */
export function copyRow(src: RecordTable, i: number, dst: RecordTable, h = new Hash4()): number {
  if (dst.n === dst.capacity) dst.grow();
  const n = dst.n;
  const s = src.strings;
  const d = dst.strings;
  const str = (id: number) => (id === 0 ? 0 : d.intern(s.get(id)));
  dst.type[n] = str(src.type[i]!);
  dst.source[n] = str(src.source[i]!);
  dst.version[n] = str(src.version[i]!);
  dst.device[n] = str(src.device[i]!);
  dst.unit[n] = str(src.unit[i]!);
  dst.vstr[n] = str(src.vstr[i]!);
  dst.vnum[n] = src.vnum[i]!;
  dst.start[n] = src.start[i]!;
  dst.end[n] = src.end[i]!;
  dst.creation[n] = src.creation[i]!;
  dst.tz[n] = src.tz[i]!;
  dst.bucket[n] = 0;
  const m = src.meta[i]!;
  if (m === 0) {
    dst.meta[n] = 0;
  } else {
    const pairs: number[] = [];
    for (let k = src.metaSets.offsets[m]!; k < src.metaSets.offsets[m + 1]!; k++) pairs.push(str(src.metaSets.pairs[k]!));
    dst.meta[n] = dst.metaSets.intern(pairs, pairs.length / 2);
  }
  const beats = src.beatN[i]!;
  dst.beatN[n] = beats;
  dst.beatAt[n] = dst.beats.count;
  if (beats > 0) {
    dst.beats.reserve(beats);
    const at = src.beatAt[i]!;
    dst.beats.bpm.set(src.beats.bpm.subarray(at, at + beats), dst.beats.count);
    dst.beats.centis.set(src.beats.centis.subarray(at, at + beats), dst.beats.count);
    dst.beats.count += beats;
  }
  const x = src.extras.get(i);
  if (x !== undefined) dst.extras.set(n, [...x]);
  dst.n = n + 1;
  hashRecordAt(dst, n, h);
  return n;
}
