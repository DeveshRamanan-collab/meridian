/**
 * Bucket objects: the immutable, self-contained encoding of one bucket (NOTES.md S3, S12).
 *
 * A record bucket holds every `<Record>` of one type whose start falls in one UTC month. Its
 * object carries its own string list and metadata sets, so the same bucket encodes to the
 * same bytes in every import and can be shared between snapshots. Rows are written in a
 * canonical order (start, end, identity), and each column picks the smallest encoding that
 * gives back exactly the same numbers. Identity hashes are not stored: decoding recomputes
 * them from the values, and they must match (NOTES.md S2), which is what the tests check.
 *
 * Layout: "MRDN" | version (1 byte) | kind (1 byte) | 2 reserved bytes | deflate(payload).
 * Payload: header length (u32) | header JSON | column blocks. Each block is an encoding byte,
 * a u32 byte length and the bytes. Numbers are little-endian (every Mac and browser is).
 *
 * Element buckets (workouts, activity summaries, correlations, audiograms, anything unknown)
 * hold `XmlNode` trees as JSON in canonical order.
 */

import { deflateSync, inflateSync } from "fflate";
import { Hash4, LANES, MultisetDigest } from "../util/hash";
import { hashRecordAt } from "../ingest/identity";
import { type GenericElement, RecordTable, type XmlNode } from "../ingest/model";

export const MRDN_VERSION = 2;
const MAGIC = [0x4d, 0x52, 0x44, 0x4e]; // "MRDN"
const KIND_RECORDS = 1;
const KIND_ELEMENTS = 2;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// ───────────────────────────────────────────────────────────── column encodings

const enum Enc {
  F64 = 0,
  CONST = 1,
  I32 = 2,
  /** Int32 with INT32_MIN standing for NaN. */
  I32_NAN = 3,
  F32 = 4,
  DICT8 = 5,
  DICT16 = 6,
  U8 = 7,
  U16 = 8,
  U32 = 9,
  I16 = 10,
  /** Integer seconds stored as deltas from the previous row (after the transform below). */
  EMPTY = 11,
}

const INT32_MIN = -2147483648;
const f32probe = new Float32Array(1);

function sameF64(a: number, b: number): boolean {
  return a === b ? a !== 0 || 1 / a === 1 / b : a !== a && b !== b;
}

class Writer {
  private parts: Uint8Array[] = [];
  length = 0;

  bytes(b: Uint8Array): void {
    this.parts.push(b);
    this.length += b.length;
  }

  u8(v: number): void {
    this.bytes(Uint8Array.of(v));
  }

  u32(v: number): void {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v, true);
    this.bytes(b);
  }

  block(enc: number, data: ArrayBufferView): void {
    this.u8(enc);
    this.u32(data.byteLength);
    this.bytes(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  }

  finish(): Uint8Array {
    const out = new Uint8Array(this.length);
    let at = 0;
    for (const p of this.parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }
}

class Reader {
  at = 0;
  constructor(private readonly buf: Uint8Array) {}

  u8(): number {
    if (this.at >= this.buf.length) throw new CodecError("object ends early");
    return this.buf[this.at++]!;
  }

  u32(): number {
    if (this.at + 4 > this.buf.length) throw new CodecError("object ends early");
    const v = new DataView(this.buf.buffer, this.buf.byteOffset + this.at, 4).getUint32(0, true);
    this.at += 4;
    return v;
  }

  /** A copy of the next `n` bytes in a fresh, aligned buffer. */
  take(n: number): ArrayBuffer {
    if (this.at + n > this.buf.length) throw new CodecError("object ends early");
    const out = this.buf.slice(this.at, this.at + n).buffer;
    this.at += n;
    return out;
  }

  block(): { enc: number; data: ArrayBuffer } {
    const enc = this.u8();
    const len = this.u32();
    return { enc, data: this.take(len) };
  }
}

export class CodecError extends Error {
  constructor(message: string) {
    super(`Damaged vault object: ${message}`);
    this.name = "CodecError";
  }
}

/** Writes a column of doubles in the smallest encoding that reproduces every value exactly. */
function writeF64(w: Writer, xs: Float64Array): void {
  const n = xs.length;
  if (n === 0) return w.block(Enc.EMPTY, new Uint8Array(0));
  let constant = true;
  let ints = true;
  let intsOrNaN = true;
  let floats32 = true;
  const first = xs[0]!;
  for (let i = 0; i < n; i++) {
    const x = xs[i]!;
    if (constant && !sameF64(x, first)) constant = false;
    if (x !== x) {
      ints = false;
    } else {
      const isInt = Number.isInteger(x) && x > INT32_MIN && x <= 2147483647 && !(x === 0 && 1 / x < 0);
      if (!isInt) {
        ints = false;
        intsOrNaN = false;
      }
      if (floats32) {
        f32probe[0] = x;
        if (!sameF64(f32probe[0]!, x)) floats32 = false;
      }
    }
  }
  if (constant) return w.block(Enc.CONST, Float64Array.of(first));
  if (ints || intsOrNaN) {
    const out = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const x = xs[i]!;
      out[i] = x !== x ? INT32_MIN : x;
    }
    return w.block(ints ? Enc.I32 : Enc.I32_NAN, out);
  }
  // A small set of distinct values is cheaper as a dictionary (category codes, rounded readings).
  // A Map treats -0 and 0 as one key, so a column holding -0 skips the dictionary.
  const dict = new Map<number, number>();
  let nanCode = -1;
  let dictOk = true;
  const values: number[] = [];
  for (let i = 0; i < n && dictOk; i++) {
    const x = xs[i]!;
    if (x !== x) {
      if (nanCode < 0) {
        nanCode = values.length;
        values.push(NaN);
      }
    } else if (x === 0 && 1 / x < 0) {
      dictOk = false;
    } else if (!dict.has(x)) {
      dict.set(x, values.length);
      values.push(x);
      if (values.length > 65536) dictOk = false;
    }
  }
  const distinct = values.length;
  if (dictOk && distinct * 8 + n * (distinct <= 256 ? 1 : 2) < n * (floats32 ? 4 : 8)) {
    const small = distinct <= 256;
    const idx = small ? new Uint8Array(n) : new Uint16Array(n);
    for (let i = 0; i < n; i++) {
      const x = xs[i]!;
      idx[i] = x !== x ? nanCode : dict.get(x)!;
    }
    w.u8(small ? Enc.DICT8 : Enc.DICT16);
    w.u32(4 + distinct * 8 + idx.byteLength);
    w.u32(distinct);
    const d = Float64Array.from(values);
    w.bytes(new Uint8Array(d.buffer));
    w.bytes(new Uint8Array(idx.buffer));
    return;
  }
  if (floats32) return w.block(Enc.F32, Float32Array.from(xs));
  return w.block(Enc.F64, xs);
}

function readF64(r: Reader, n: number): Float64Array {
  const { enc, data } = r.block();
  const out = new Float64Array(n);
  switch (enc) {
    case Enc.EMPTY:
      return out;
    case Enc.CONST:
      out.fill(new Float64Array(data)[0]!);
      return out;
    case Enc.I32:
    case Enc.I32_NAN: {
      const a = new Int32Array(data);
      if (a.length !== n) throw new CodecError("column length");
      for (let i = 0; i < n; i++) out[i] = a[i] === INT32_MIN && enc === Enc.I32_NAN ? NaN : a[i]!;
      return out;
    }
    case Enc.F32: {
      const a = new Float32Array(data);
      if (a.length !== n) throw new CodecError("column length");
      for (let i = 0; i < n; i++) out[i] = a[i]!;
      return out;
    }
    case Enc.F64: {
      const a = new Float64Array(data);
      if (a.length !== n) throw new CodecError("column length");
      return a;
    }
    case Enc.DICT8:
    case Enc.DICT16: {
      const v = new DataView(data);
      const distinct = v.getUint32(0, true);
      const dict = new Float64Array(data.slice(4, 4 + distinct * 8));
      const idxBuf = data.slice(4 + distinct * 8);
      const idx = enc === Enc.DICT8 ? new Uint8Array(idxBuf) : new Uint16Array(idxBuf);
      if (idx.length !== n) throw new CodecError("column length");
      for (let i = 0; i < n; i++) {
        const k = idx[i]!;
        if (k >= distinct) throw new CodecError("dictionary index");
        out[i] = dict[k]!;
      }
      return out;
    }
    default:
      throw new CodecError(`unknown column encoding ${enc}`);
  }
}

function writeUint(w: Writer, xs: Uint32Array): void {
  const n = xs.length;
  if (n === 0) return w.block(Enc.EMPTY, new Uint8Array(0));
  let max = 0;
  let constant = true;
  for (let i = 0; i < n; i++) {
    const x = xs[i]!;
    if (x > max) max = x;
    if (x !== xs[0]) constant = false;
  }
  if (constant) return w.block(Enc.CONST, Uint32Array.of(xs[0]!));
  if (max < 256) return w.block(Enc.U8, Uint8Array.from(xs));
  if (max < 65536) return w.block(Enc.U16, Uint16Array.from(xs));
  return w.block(Enc.U32, xs);
}

function readUint(r: Reader, n: number): Uint32Array {
  const { enc, data } = r.block();
  const out = new Uint32Array(n);
  let src: ArrayLike<number>;
  switch (enc) {
    case Enc.EMPTY:
      return out;
    case Enc.CONST:
      out.fill(new Uint32Array(data)[0]!);
      return out;
    case Enc.U8:
      src = new Uint8Array(data);
      break;
    case Enc.U16:
      src = new Uint16Array(data);
      break;
    case Enc.U32:
      src = new Uint32Array(data);
      break;
    default:
      throw new CodecError(`unknown integer encoding ${enc}`);
  }
  if (src.length !== n) throw new CodecError("column length");
  for (let i = 0; i < n; i++) out[i] = src[i]!;
  return out;
}

// ───────────────────────────────────────────────────────────── record buckets

/** What a decoded record bucket says about itself. */
export interface BucketHeader {
  kind: "records" | "elements";
  /** Apple type identifier for records, tag name for elements. */
  type: string;
  month: string;
  count: number;
  digest: string;
}

interface RecordHeaderJson {
  kind: "records";
  type: string;
  month: string;
  count: number;
  digest: string;
  strings: string[];
  /** Flat (key, value) string indices per metadata set; set 0 (no metadata) is omitted. */
  metaSets: number[][];
  /** Unknown attributes and children by row, each an XmlNode as JSON (NOTES.md S9). */
  extras: Record<string, string[]>;
}

function compareRows(t: RecordTable, a: number, b: number): number {
  const sa = t.start[a]!;
  const sb = t.start[b]!;
  if (sa !== sb) return sa < sb ? -1 : 1;
  const ea = t.end[a]!;
  const eb = t.end[b]!;
  if (ea !== eb) return ea < eb ? -1 : 1;
  const h = t.hash;
  for (let k = 0; k < LANES; k++) {
    const x = h[a * LANES + k]! >>> 0;
    const y = h[b * LANES + k]! >>> 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** The digest of a set of rows of `table`, from their stored identities. */
export function digestOfRows(table: RecordTable, rows: ArrayLike<number>): string {
  const d = new MultisetDigest();
  for (let i = 0; i < rows.length; i++) d.add(table.hash, rows[i]! * LANES);
  return d.toHex();
}

/**
 * Encodes rows `rows` of `table` (all of one type and one UTC month, with identities already
 * in `table.hash`) as one bucket object.
 */
export function encodeRecordBucket(table: RecordTable, rows: ArrayLike<number>, type: string, month: string): Uint8Array {
  const order = Array.from(rows);
  order.sort((a, b) => compareRows(table, a, b));
  const n = order.length;

  // Local string ids, in first-use order over the canonical row order (so the bytes depend
  // only on the bucket's content).
  const global = table.strings;
  const localOf = new Map<number, number>();
  const strings: string[] = [""];
  const local = (gid: number): number => {
    if (gid === 0) return 0;
    let id = localOf.get(gid);
    if (id === undefined) {
      id = strings.length;
      strings.push(global.get(gid));
      localOf.set(gid, id);
    }
    return id;
  };
  const metaOf = new Map<number, number>();
  const metaSets: number[][] = [];
  const localMeta = (gid: number): number => {
    if (gid === 0) return 0;
    let id = metaOf.get(gid);
    if (id === undefined) {
      const pairs: number[] = [];
      const ms = table.metaSets;
      for (let i = ms.offsets[gid]!; i < ms.offsets[gid + 1]!; i++) pairs.push(local(ms.pairs[i]!));
      metaSets.push(pairs);
      id = metaSets.length;
      metaOf.set(gid, id);
    }
    return id;
  };

  const start = new Float64Array(n);
  const endDelta = new Float64Array(n);
  const createDelta = new Float64Array(n);
  const vnum = new Float64Array(n);
  const source = new Uint32Array(n);
  const version = new Uint32Array(n);
  const device = new Uint32Array(n);
  const unit = new Uint32Array(n);
  const vstr = new Uint32Array(n);
  const meta = new Uint32Array(n);
  const tz = new Uint32Array(n);
  const beatN = new Uint32Array(n);
  let beatTotal = 0;
  const extras: Record<string, string[]> = {};

  let allIntTimes = true;
  for (let r = 0; r < n; r++) {
    const i = order[r]!;
    const s = table.start[i]!;
    const e = table.end[i]!;
    if (!Number.isInteger(s) || !Number.isInteger(e)) allIntTimes = false;
    const c = table.creation[i]!;
    if (c === c && !Number.isInteger(c)) allIntTimes = false;
  }
  let prev = 0;
  for (let r = 0; r < n; r++) {
    const i = order[r]!;
    const s = table.start[i]!;
    if (allIntTimes) {
      start[r] = s - prev;
      prev = s;
      endDelta[r] = table.end[i]! - s;
      const c = table.creation[i]!;
      createDelta[r] = c === c ? c - s : NaN;
    } else {
      start[r] = s;
      endDelta[r] = table.end[i]!;
      createDelta[r] = table.creation[i]!;
    }
    vnum[r] = table.vnum[i]!;
    source[r] = local(table.source[i]!);
    version[r] = local(table.version[i]!);
    device[r] = local(table.device[i]!);
    unit[r] = local(table.unit[i]!);
    vstr[r] = local(table.vstr[i]!);
    meta[r] = localMeta(table.meta[i]!);
    tz[r] = (table.tz[i]! + 32768) & 0xffff;
    beatN[r] = table.beatN[i]!;
    beatTotal += beatN[r]!;
    const x = table.extras.get(i);
    if (x !== undefined) extras[String(r)] = x;
  }
  const bpm = new Float32Array(beatTotal);
  const centis = new Int32Array(beatTotal);
  let at = 0;
  for (let r = 0; r < n; r++) {
    const i = order[r]!;
    const k0 = table.beatAt[i]!;
    for (let k = 0; k < beatN[r]!; k++) {
      bpm[at] = table.beats.bpm[k0 + k]!;
      centis[at] = table.beats.centis[k0 + k]!;
      at++;
    }
  }

  const header: RecordHeaderJson = {
    kind: "records",
    type,
    month,
    count: n,
    digest: digestOfRows(table, order),
    strings,
    metaSets,
    extras,
  };
  const w = new Writer();
  const headerBytes = encoder.encode(JSON.stringify(header));
  w.u32(headerBytes.length);
  w.bytes(headerBytes);
  w.u8(allIntTimes ? 1 : 0);
  writeF64(w, start);
  writeF64(w, endDelta);
  writeF64(w, createDelta);
  writeF64(w, vnum);
  writeUint(w, source);
  writeUint(w, version);
  writeUint(w, device);
  writeUint(w, unit);
  writeUint(w, vstr);
  writeUint(w, meta);
  writeUint(w, tz);
  writeUint(w, beatN);
  w.block(Enc.F32, bpm);
  w.block(Enc.I32, centis);
  return wrap(KIND_RECORDS, w.finish());
}

function wrap(kind: number, payload: Uint8Array): Uint8Array {
  const body = deflateSync(payload, { level: 1 });
  const out = new Uint8Array(8 + body.length);
  out.set(MAGIC, 0);
  out[4] = MRDN_VERSION;
  out[5] = kind;
  out.set(body, 8);
  return out;
}

function unwrap(bytes: Uint8Array): { kind: number; payload: Uint8Array } {
  if (bytes.length < 8 || MAGIC.some((m, i) => bytes[i] !== m)) throw new CodecError("not an MRDN object");
  if (bytes[4] !== MRDN_VERSION) throw new CodecError(`version ${bytes[4]} is not supported`);
  let payload: Uint8Array;
  try {
    payload = inflateSync(bytes.subarray(8));
  } catch {
    throw new CodecError("compressed data is corrupt");
  }
  return { kind: bytes[5]!, payload };
}

export interface DecodedRecordBucket {
  header: BucketHeader;
  /** A table of just this bucket's rows, with its own strings and recomputed identities. */
  table: RecordTable;
}

/** Decodes a record bucket object and recomputes every identity. */
export function decodeRecordBucket(bytes: Uint8Array, check = true): DecodedRecordBucket {
  const { kind, payload } = unwrap(bytes);
  if (kind !== KIND_RECORDS) throw new CodecError("expected a record bucket");
  const r = new Reader(payload);
  const hlen = r.u32();
  const header = JSON.parse(decoder.decode(new Uint8Array(r.take(hlen)))) as RecordHeaderJson;
  const n = header.count;
  const allIntTimes = r.u8() === 1;
  const start = readF64(r, n);
  const endCol = readF64(r, n);
  const createCol = readF64(r, n);
  const vnum = readF64(r, n);
  const source = readUint(r, n);
  const version = readUint(r, n);
  const device = readUint(r, n);
  const unit = readUint(r, n);
  const vstr = readUint(r, n);
  const meta = readUint(r, n);
  const tz = readUint(r, n);
  const beatN = readUint(r, n);
  const bpm = new Float32Array(r.block().data);
  const centis = new Int32Array(r.block().data);

  const t = new RecordTable(Math.max(16, n));
  const ids = header.strings.map((s, i) => (i === 0 ? 0 : t.strings.intern(s)));
  const sid = (local: number): number => {
    if (local >= ids.length) throw new CodecError("string index");
    return ids[local]!;
  };
  const metaIds = [0];
  for (const pairs of header.metaSets) {
    const temp = pairs.map(sid);
    metaIds.push(t.metaSets.intern(temp, temp.length / 2));
  }
  const typeId = t.strings.intern(header.type);
  t.beats.reserve(bpm.length);
  let prev = 0;
  let beatAt = 0;
  for (let i = 0; i < n; i++) {
    let s: number;
    if (allIntTimes) {
      s = prev + start[i]!;
      prev = s;
      t.end[i] = s + endCol[i]!;
      const c = createCol[i]!;
      t.creation[i] = c === c ? s + c : NaN;
    } else {
      s = start[i]!;
      t.end[i] = endCol[i]!;
      t.creation[i] = createCol[i]!;
    }
    t.start[i] = s;
    t.type[i] = typeId;
    t.source[i] = sid(source[i]!);
    t.version[i] = sid(version[i]!);
    t.device[i] = sid(device[i]!);
    t.unit[i] = sid(unit[i]!);
    t.vstr[i] = sid(vstr[i]!);
    t.vnum[i] = vnum[i]!;
    const m = meta[i]!;
    if (m >= metaIds.length) throw new CodecError("metadata index");
    t.meta[i] = metaIds[m]!;
    t.tz[i] = tz[i]! - 32768;
    t.beatN[i] = beatN[i]!;
    t.beatAt[i] = beatAt;
    beatAt += beatN[i]!;
  }
  if (beatAt !== bpm.length) throw new CodecError("beat count");
  t.beats.bpm.set(bpm);
  t.beats.centis.set(centis);
  t.beats.count = bpm.length;
  for (const [row, list] of Object.entries(header.extras)) t.extras.set(+row, list);
  t.n = n;
  const h = new Hash4();
  for (let i = 0; i < n; i++) hashRecordAt(t, i, h);
  if (check) {
    const all = new Uint32Array(n);
    for (let i = 0; i < n; i++) all[i] = i;
    if (digestOfRows(t, all) !== header.digest) throw new CodecError(`digest mismatch in ${header.type} ${header.month}`);
  }
  return {
    header: { kind: "records", type: header.type, month: header.month, count: n, digest: header.digest },
    table: t,
  };
}

// ───────────────────────────────────────────────────────────── element buckets

interface ElementHeaderJson {
  kind: "elements";
  type: string;
  month: string;
  count: number;
  digest: string;
}

export function digestOfElements(elements: readonly { hash: Int32Array }[]): string {
  const d = new MultisetDigest();
  for (const e of elements) d.add(e.hash, 0);
  return d.toHex();
}

function compareHashes(a: Int32Array, b: Int32Array): number {
  for (let k = 0; k < LANES; k++) {
    const x = a[k]! >>> 0;
    const y = b[k]! >>> 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export function encodeElementBucket(elements: readonly GenericElement[], tag: string, month: string): Uint8Array {
  const sorted = [...elements].sort((a, b) => (a.start !== b.start ? (a.start < b.start || b.start !== b.start ? -1 : 1) : compareHashes(a.hash, b.hash)));
  const header: ElementHeaderJson = { kind: "elements", type: tag, month, count: sorted.length, digest: digestOfElements(sorted) };
  const body = encoder.encode(JSON.stringify({ header, nodes: sorted.map((e) => e.node) }));
  return wrap(KIND_ELEMENTS, body);
}

export interface DecodedElementBucket {
  header: BucketHeader;
  nodes: XmlNode[];
}

export function decodeElementBucket(bytes: Uint8Array): DecodedElementBucket {
  const { kind, payload } = unwrap(bytes);
  if (kind !== KIND_ELEMENTS) throw new CodecError("expected an element bucket");
  const json = JSON.parse(decoder.decode(payload)) as { header: ElementHeaderJson; nodes: XmlNode[] };
  return { header: { ...json.header, kind: "elements" }, nodes: json.nodes };
}

/** The kind of object, without decoding it. */
export function objectKind(bytes: Uint8Array): "records" | "elements" {
  if (bytes.length < 8 || MAGIC.some((m, i) => bytes[i] !== m)) throw new CodecError("not an MRDN object");
  return bytes[5] === KIND_RECORDS ? "records" : "elements";
}
