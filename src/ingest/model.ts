/**
 * In-memory shapes for parsed Apple Health data.
 *
 * Records (99% of an export) live in a struct-of-arrays `RecordTable`: one typed array per
 * field, strings replaced by ids into a `StringTable`. The same structure holds a whole
 * export straight from the scanner and a single bucket decoded from the vault, which is what
 * lets one identity function serve both (NOTES.md S2).
 *
 * Everything else (workouts, activity summaries, correlations, audiograms, clinical records
 * and any element this version does not know) is kept as a small generic tree.
 */

import { Hash4, hashString4, LANES } from "../util/hash";

/** Interned strings. Id 0 means "absent" and is never the id of a real string. */
export class StringTable {
  readonly list: string[] = [""];
  /** Four identity lanes per id; id 0 is all zeros. */
  lanes = new Int32Array(LANES * 256);

  private readonly byText = new Map<string, number>();

  // Open-addressing table from a byte slice's (h1, h2, length) to an id, so the scanner
  // can intern an attribute value without decoding it.
  private mask = 1023;
  private used = 0;
  private tH1 = new Int32Array(1024);
  private tH2 = new Int32Array(1024);
  private tLen = new Int32Array(1024);
  private tId = new Uint32Array(1024);

  get size(): number {
    return this.list.length;
  }

  /** The id for `text`, adding it if new. */
  intern(text: string): number {
    const known = this.byText.get(text);
    if (known !== undefined) return known;
    const id = this.list.length;
    this.list.push(text);
    this.byText.set(text, id);
    if ((id + 1) * LANES > this.lanes.length) {
      const grown = new Int32Array(this.lanes.length * 2);
      grown.set(this.lanes);
      this.lanes = grown;
    }
    hashString4(text, this.lanes, id * LANES);
    return id;
  }

  /** The id of `text` if it is already interned, else 0. */
  find(text: string): number {
    return this.byText.get(text) ?? 0;
  }

  get(id: number): string {
    return this.list[id]!;
  }

  /** The id previously remembered for a byte slice with these hashes, else 0. */
  lookupSlice(h1: number, h2: number, len: number): number {
    const tId = this.tId;
    let slot = (h1 ^ (h2 >>> 7)) & this.mask;
    for (;;) {
      const id = tId[slot]!;
      if (id === 0) return 0;
      if (this.tH1[slot] === h1 && this.tH2[slot] === h2 && this.tLen[slot] === len) return id;
      slot = (slot + 1) & this.mask;
    }
  }

  /** Remembers that a byte slice with these hashes decodes to string `id`. */
  rememberSlice(h1: number, h2: number, len: number, id: number): void {
    if ((this.used + 1) * 2 > this.mask + 1) this.growSlices();
    let slot = (h1 ^ (h2 >>> 7)) & this.mask;
    while (this.tId[slot] !== 0) slot = (slot + 1) & this.mask;
    this.tH1[slot] = h1;
    this.tH2[slot] = h2;
    this.tLen[slot] = len;
    this.tId[slot] = id;
    this.used++;
  }

  private growSlices(): void {
    const oH1 = this.tH1;
    const oH2 = this.tH2;
    const oLen = this.tLen;
    const oId = this.tId;
    const size = (this.mask + 1) * 2;
    this.mask = size - 1;
    this.tH1 = new Int32Array(size);
    this.tH2 = new Int32Array(size);
    this.tLen = new Int32Array(size);
    this.tId = new Uint32Array(size);
    this.used = 0;
    for (let i = 0; i < oId.length; i++) {
      if (oId[i] !== 0) this.rememberSlice(oH1[i]!, oH2[i]!, oLen[i]!, oId[i]!);
    }
  }
}

/**
 * Interned metadata sets. A set is the list of (key, value) pairs on one record. Many records
 * share a set (every sedentary heart-rate sample carries the same single pair), so records
 * hold a set id. Id 0 means "no metadata".
 */
export class MetaSetTable {
  /** Flat (keyId, valueId) pairs for all sets, in each set's canonical order. */
  pairs = new Uint32Array(512);
  /** offsets[id] .. offsets[id + 1] delimit set `id` inside `pairs`. */
  offsets = new Uint32Array(258);
  /** Four identity lanes per set; set 0 is all zeros. */
  lanes = new Int32Array(LANES * 256);
  count = 1;

  private pairsUsed = 0;
  private readonly single = new Map<number, number>();
  private readonly multi = new Map<string, number>();
  private readonly h = new Hash4();

  constructor(readonly strings: StringTable) {}

  /** The number of pairs in set `id`. */
  sizeOf(id: number): number {
    return (this.offsets[id + 1]! - this.offsets[id]!) >> 1;
  }

  /** The pairs of set `id` as [key, value] strings, in canonical order. */
  entries(id: number): [string, string][] {
    const out: [string, string][] = [];
    for (let i = this.offsets[id]!; i < this.offsets[id + 1]!; i += 2) {
      out.push([this.strings.get(this.pairs[i]!), this.strings.get(this.pairs[i + 1]!)]);
    }
    return out;
  }

  /** The value for `key` in set `id`, or undefined. */
  valueOf(id: number, keyId: number): number {
    for (let i = this.offsets[id]!; i < this.offsets[id + 1]!; i += 2) {
      if (this.pairs[i] === keyId) return this.pairs[i + 1]!;
    }
    return 0;
  }

  /**
   * The id for the set made of `n` pairs held in `temp` as (keyId, valueId, keyId, valueId…).
   * `temp` may be reordered.
   */
  intern(temp: Uint32Array | number[], n: number): number {
    if (n === 0) return 0;
    if (n === 1) {
      const key = temp[0]! * 67108864 + temp[1]!;
      const known = this.single.get(key);
      if (known !== undefined) return known;
      const id = this.append(temp, 1);
      this.single.set(key, id);
      return id;
    }
    this.sortCanonical(temp, n);
    let text = "";
    for (let i = 0; i < n * 2; i++) text += temp[i]! + ",";
    const known = this.multi.get(text);
    if (known !== undefined) return known;
    const id = this.append(temp, n);
    this.multi.set(text, id);
    return id;
  }

  /** Orders pairs by key text, then value text, so a set's identity ignores document order. */
  private sortCanonical(temp: Uint32Array | number[], n: number): void {
    const s = this.strings;
    for (let i = 1; i < n; i++) {
      const k = temp[i * 2]!;
      const v = temp[i * 2 + 1]!;
      let j = i - 1;
      while (j >= 0 && comparePair(s, temp[j * 2]!, temp[j * 2 + 1]!, k, v) > 0) {
        temp[j * 2 + 2] = temp[j * 2]!;
        temp[j * 2 + 3] = temp[j * 2 + 1]!;
        j--;
      }
      temp[j * 2 + 2] = k;
      temp[j * 2 + 3] = v;
    }
  }

  private append(temp: Uint32Array | number[], n: number): number {
    const id = this.count++;
    if (this.pairsUsed + n * 2 > this.pairs.length) {
      const grown = new Uint32Array(Math.max(this.pairs.length * 2, this.pairsUsed + n * 2));
      grown.set(this.pairs);
      this.pairs = grown;
    }
    if (id + 2 > this.offsets.length) {
      const grown = new Uint32Array(this.offsets.length * 2);
      grown.set(this.offsets);
      this.offsets = grown;
    }
    if ((id + 1) * LANES > this.lanes.length) {
      const grown = new Int32Array(this.lanes.length * 2);
      grown.set(this.lanes);
      this.lanes = grown;
    }
    const h = this.h.reset();
    const sl = this.strings.lanes;
    h.add(n);
    for (let i = 0; i < n * 2; i++) {
      const sid = temp[i]!;
      this.pairs[this.pairsUsed++] = sid;
      h.addFrom(sl, sid * LANES);
    }
    this.offsets[id] = this.pairsUsed - n * 2;
    this.offsets[id + 1] = this.pairsUsed;
    h.finish().writeTo(this.lanes, id * LANES);
    return id;
  }
}

function comparePair(s: StringTable, k1: number, v1: number, k2: number, v2: number): number {
  if (k1 !== k2) {
    const a = s.get(k1);
    const b = s.get(k2);
    if (a !== b) return a < b ? -1 : 1;
  }
  if (v1 === v2) return 0;
  const a = s.get(v1);
  const b = s.get(v2);
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Instantaneous beats recorded inside heart-rate-variability records, for a whole table. */
export class BeatStore {
  bpm = new Float32Array(1024);
  /** Wall-clock time of the beat in centiseconds since local midnight, as written; -1 if unreadable. */
  centis = new Int32Array(1024);
  count = 0;

  reserve(extra: number): void {
    const need = this.count + extra;
    if (need <= this.bpm.length) return;
    let cap = this.bpm.length;
    while (cap < need) cap *= 2;
    const b = new Float32Array(cap);
    b.set(this.bpm.subarray(0, this.count));
    this.bpm = b;
    const c = new Int32Array(cap);
    c.set(this.centis.subarray(0, this.count));
    this.centis = c;
  }
}

/** Marks a value column entry that holds no number. */
export const NO_NUMBER = NaN;

/** A table of `<Record>` elements, one typed array per field. */
export class RecordTable {
  n = 0;
  private cap: number;

  type: Uint32Array;
  source: Uint32Array;
  version: Uint32Array;
  /** Device text with the per-export memory address removed (NOTES.md E2). */
  device: Uint32Array;
  unit: Uint32Array;
  /** UTC seconds. */
  start: Float64Array;
  end: Float64Array;
  /** UTC seconds, or NaN when the record has no creationDate. */
  creation: Float64Array;
  /** The value as a number, or NaN when the value is text or missing. */
  vnum: Float64Array;
  /** The value as an interned string (category values), or 0. */
  vstr: Uint32Array;
  meta: Uint32Array;
  beatAt: Uint32Array;
  beatN: Uint32Array;
  /** The offset written on startDate, in minutes east of UTC. An export-time artifact (NOTES.md E1). */
  tz: Int16Array;
  /** Index into the owning scan's bucket list (scanner output only). */
  bucket: Uint32Array;
  /** Four identity lanes per record. */
  hash: Int32Array;
  /**
   * Attributes and child elements this version does not understand, by record index. Each
   * entry is an `XmlNode` as JSON; an unknown attribute is a node named "@" with one attribute.
   */
  readonly extras = new Map<number, string[]>();

  readonly strings: StringTable;
  readonly metaSets: MetaSetTable;
  readonly beats: BeatStore;

  constructor(capacity = 1 << 12, strings = new StringTable()) {
    this.cap = Math.max(16, capacity);
    this.strings = strings;
    this.metaSets = new MetaSetTable(strings);
    this.beats = new BeatStore();
    const c = this.cap;
    this.type = new Uint32Array(c);
    this.source = new Uint32Array(c);
    this.version = new Uint32Array(c);
    this.device = new Uint32Array(c);
    this.unit = new Uint32Array(c);
    this.start = new Float64Array(c);
    this.end = new Float64Array(c);
    this.creation = new Float64Array(c);
    this.vnum = new Float64Array(c);
    this.vstr = new Uint32Array(c);
    this.meta = new Uint32Array(c);
    this.beatAt = new Uint32Array(c);
    this.beatN = new Uint32Array(c);
    this.tz = new Int16Array(c);
    this.bucket = new Uint32Array(c);
    this.hash = new Int32Array(c * LANES);
  }

  get capacity(): number {
    return this.cap;
  }

  /** Makes room for at least one more record. */
  grow(): void {
    const c = this.cap * 2;
    this.type = growU32(this.type, c);
    this.source = growU32(this.source, c);
    this.version = growU32(this.version, c);
    this.device = growU32(this.device, c);
    this.unit = growU32(this.unit, c);
    this.start = growF64(this.start, c);
    this.end = growF64(this.end, c);
    this.creation = growF64(this.creation, c);
    this.vnum = growF64(this.vnum, c);
    this.vstr = growU32(this.vstr, c);
    this.meta = growU32(this.meta, c);
    this.beatAt = growU32(this.beatAt, c);
    this.beatN = growU32(this.beatN, c);
    const tz = new Int16Array(c);
    tz.set(this.tz);
    this.tz = tz;
    this.bucket = growU32(this.bucket, c);
    const hash = new Int32Array(c * LANES);
    hash.set(this.hash);
    this.hash = hash;
    this.cap = c;
  }

  /** Approximate bytes held by the columns, for memory reports. */
  byteSize(): number {
    return this.cap * (4 * 10 + 8 * 4 + 2 + 4 * LANES) + this.beats.bpm.length * 8;
  }
}

function growU32(a: Uint32Array, cap: number): Uint32Array {
  const b = new Uint32Array(cap);
  b.set(a);
  return b;
}

function growF64(a: Float64Array, cap: number): Float64Array {
  const b = new Float64Array(cap);
  b.set(a);
  return b;
}

/** A parsed XML element: `[tag, attributes in document order, children]`. */
export type XmlNode = [tag: string, attrs: [name: string, value: string][], children: XmlNode[]];

export function attr(node: XmlNode, name: string): string | undefined {
  for (const a of node[1]) if (a[0] === name) return a[1];
  return undefined;
}

/** A top-level element other than `<Record>`. */
export interface GenericElement {
  node: XmlNode;
  /** "Workout", "ActivitySummary", … */
  tag: string;
  /** The `type` or `workoutActivityType` attribute, or "". */
  subtype: string;
  /** UTC seconds of the element's start (or its calendar day), or NaN if it has no date. */
  start: number;
  /** "YYYY-MM" in UTC, or "0000-00" for elements with no date. */
  month: string;
  /** Four identity lanes. */
  hash: Int32Array;
}

/** What the top of an export says about itself. */
export interface ExportHeader {
  /** "17" from the comment `HealthKit Export Version: 17`. */
  formatVersion: string | null;
  locale: string | null;
  /** UTC seconds of `<ExportDate>`, or NaN. */
  exportDate: number;
  /** The offset written on the export date, in minutes east of UTC, or NaN. */
  exportOffsetMinutes: number;
  /** The attributes of `<Me>`, verbatim. Never leaves the device. */
  me: Record<string, string>;
}

/** One group of records: a type in one UTC month. */
export interface RecordBucket {
  typeId: number;
  /** Months since January 1970 (UTC) of the records' start. */
  monthIndex: number;
  count: number;
}

export interface MalformedSample {
  /** Byte offset in the XML stream. */
  offset: number;
  reason: string;
  /** The first bytes of the element, for the import receipt. */
  snippet: string;
}

export function monthKey(monthIndex: number): string {
  const y = 1970 + Math.floor(monthIndex / 12);
  const m = (((monthIndex % 12) + 12) % 12) + 1;
  return `${String(y).padStart(4, "0")}-${m < 10 ? "0" : ""}${m}`;
}

export function monthIndexOfKey(key: string): number {
  return (+key.slice(0, 4) - 1970) * 12 + (+key.slice(5, 7) - 1);
}

/** One record with every id resolved to text: for receipts, the Evidence screen and tests. */
export interface PlainRecord {
  type: string;
  source: string;
  version: string;
  device: string;
  unit: string;
  /** UTC seconds, or null when the record has no creationDate. */
  creation: number | null;
  start: number;
  end: number;
  value: number | string | null;
  metadata: [key: string, value: string][];
  beats: { bpm: number; centis: number }[];
  /** Unknown attributes and children, each an `XmlNode` as JSON. */
  extras: string[];
  /** Offset written on startDate, minutes east of UTC. */
  tz: number;
  /** 32 hex characters. */
  identity: string;
}

/** Resolves record `i` of `table` into plain values. */
export function readRecord(table: RecordTable, i: number): PlainRecord {
  const s = table.strings;
  const vstr = table.vstr[i]!;
  const vnum = table.vnum[i]!;
  const beats: { bpm: number; centis: number }[] = [];
  for (let k = 0; k < table.beatN[i]!; k++) {
    const at = table.beatAt[i]! + k;
    beats.push({ bpm: table.beats.bpm[at]!, centis: table.beats.centis[at]! });
  }
  let identity = "";
  for (let k = 0; k < LANES; k++) identity += (table.hash[i * LANES + k]! >>> 0).toString(16).padStart(8, "0");
  const creation = table.creation[i]!;
  return {
    type: s.get(table.type[i]!),
    source: s.get(table.source[i]!),
    version: s.get(table.version[i]!),
    device: s.get(table.device[i]!),
    unit: s.get(table.unit[i]!),
    creation: creation === creation ? creation : null,
    start: table.start[i]!,
    end: table.end[i]!,
    value: vstr !== 0 ? s.get(vstr) : vnum === vnum ? vnum : null,
    metadata: table.metaSets.entries(table.meta[i]!),
    beats,
    extras: table.extras.get(i) ?? [],
    tz: table.tz[i]!,
    identity,
  };
}
