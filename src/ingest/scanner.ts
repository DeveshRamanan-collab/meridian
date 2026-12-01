/**
 * The byte-level scanner for Apple Health `export.xml` (PLAN.md 16.4).
 *
 * Feed it the file as `Uint8Array` chunks of any size with `push`, then call `finish`.
 * It never builds a DOM and never decodes a string it has seen before: attribute values
 * that repeat (type, source, device, unit, metadata) are interned by hashing their bytes
 * in place. `<Record>` elements, 99% of a real export, take a hand-written fast path into
 * a struct-of-arrays table; every other element goes through a small generic parser.
 *
 * Facts about real exports this code depends on are recorded in NOTES.md (E1 to E7) and
 * docs/apple-export-format.md. The important ones: the UTC offset on dates is the phone's
 * offset at export time, the device string starts with a memory address that varies, file
 * order is not chronological, and records nested in a `<Workout>` or `<Correlation>` also
 * appear at the top level, so nested ones stay inside their parent and are not counted twice.
 *
 * Malformed input is skipped and counted, never fatal. Input that stops before
 * `</HealthData>` is reported as not closed, which makes the snapshot incomplete.
 */

import { Hash4, LANES } from "../util/hash";
import { daysFromCivil, civilFromDays } from "../util/tz";
import { appleDateToUtc, canonicalDevice, hashElement, hashRecordAt } from "./identity";
import {
  attr,
  type ExportHeader,
  type GenericElement,
  type MalformedSample,
  monthKey,
  type RecordBucket,
  RecordTable,
  type XmlNode,
} from "./model";

const NEED_MORE = -1;
const MALFORMED = -2;

const LT = 60;
const GT = 62;
const SLASH = 47;
const EQ = 61;
const QUOT = 34;
const APOS = 39;
const AMP = 38;
const BANG = 33;
const QMARK = 63;

/** Bytes written after the data so scanning loops stop without a bounds check. */
const SENTINEL = Uint8Array.from([QUOT, APOS, LT, GT, EQ, 32, 10, 0]);

const POW10 = [
  1, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19, 1e20,
  1e21, 1e22,
];

function bytes(text: string): Uint8Array {
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

const B_RECORD_OPEN = bytes("<Record ");
const B_RECORD_CLOSE = bytes("</Record>");
const B_META = bytes("<MetadataEntry ");
const B_HRV_OPEN = bytes("<HeartRateVariabilityMetadataList>");
const B_HRV_CLOSE = bytes("</HeartRateVariabilityMetadataList>");
const B_BEAT = bytes("<InstantaneousBeatsPerMinute ");
const B_COMMENT = bytes("<!--");
const B_DOCTYPE = bytes("<!DOCTYPE");

const N_TYPE = bytes("type");
const N_UNIT = bytes("unit");
const N_VALUE = bytes("value");
const N_DEVICE = bytes("device");
const N_END = bytes("endDate");
const N_START = bytes("startDate");
const N_SOURCE = bytes("sourceName");
const N_CREATION = bytes("creationDate");
const N_VERSION = bytes("sourceVersion");
const N_KEY = bytes("key");
const N_BPM = bytes("bpm");
const N_TIME = bytes("time");

/** `&lt;&lt;HKDevice: 0x`, the escaped start of every device description. */
const B_DEVICE_PREFIX = bytes("&lt;&lt;HKDevice: 0x");

const RESYNC_TAGS = [
  "Record",
  "Workout",
  "ActivitySummary",
  "Correlation",
  "Audiogram",
  "ClinicalRecord",
  "VisionPrescription",
  "Me",
  "ExportDate",
  "/HealthData",
].map(bytes);

/** No real element comes near this. One that does is damage, and is skipped rather than buffered. */
const MAX_ELEMENT_BYTES = 32 * 1024 * 1024;
const MAX_MALFORMED_SAMPLES = 50;
const MAX_DEPTH = 64;

export interface ScanStats {
  /** Bytes of XML pushed. */
  bytes: number;
  /** Top-level `<Record>` elements kept. */
  records: number;
  /** Top-level elements by tag (including Record). */
  elementsByTag: Record<string, number>;
  /** Elements found inside other elements, by tag (MetadataEntry, WorkoutEvent, nested Record, …). */
  nestedByTag: Record<string, number>;
  /** Elements skipped because they could not be parsed. */
  malformed: number;
  malformedSamples: MalformedSample[];
  /** True once `</HealthData>` was seen. False at the end means the file was cut short. */
  closed: boolean;
  /** True if input ended inside an element. */
  truncated: boolean;
  /** How many dates carried each UTC offset (minutes east), over record start dates. */
  offsets: Record<string, number>;
  /** Close tags with no matching open element. */
  strayCloseTags: number;
}

export interface ScanResult {
  header: ExportHeader;
  records: RecordTable;
  /** Record buckets, indexed by `records.bucket[i]`. */
  buckets: RecordBucket[];
  /** Per-bucket identity sums: four lanes per bucket (see MultisetDigest). */
  bucketSums: Uint32Array;
  /** Every top-level element that is not a `<Record>`, `<Me>` or `<ExportDate>`. */
  elements: GenericElement[];
  stats: ScanStats;
}

export class HealthScanner {
  private buf = new Uint8Array(1 << 20);
  private pos = 0;
  private end = 0;
  /** Stream offset of buf[0]. */
  private base = 0;

  private inRoot = false;
  private closed = false;
  private resyncing = false;
  private finished = false;

  private readonly table = new RecordTable(1 << 16);
  private readonly strings = this.table.strings;
  private readonly h = new Hash4();
  private readonly decoder = new TextDecoder("utf-8");

  private readonly header: ExportHeader = {
    formatVersion: null,
    locale: null,
    exportDate: NaN,
    exportOffsetMinutes: NaN,
    me: {},
  };
  private readonly elements: GenericElement[] = [];
  private readonly stats: ScanStats = {
    bytes: 0,
    records: 0,
    elementsByTag: {},
    nestedByTag: {},
    malformed: 0,
    malformedSamples: [],
    closed: false,
    truncated: false,
    offsets: {},
    strayCloseTags: 0,
  };

  // Buckets: (type id, UTC month) -> index.
  private readonly bucketIds = new Map<number, number>();
  private readonly buckets: RecordBucket[] = [];
  private bucketSums = new Uint32Array(LANES * 1024);
  private lastBucketKey = -1;
  private lastBucket = 0;

  // Small caches.
  private lastDateKey = -1;
  private lastDateDays = 0;
  private readonly monthOfDay = new Int32Array(4096).fill(-1 << 30);
  private readonly dayOfSlot = new Int32Array(4096).fill(-1 << 30);
  private offsetCounts = new Map<number, number>();
  private lastOffset = 1 << 20;
  private lastOffsetCount = 0;

  // Scratch state shared between the attribute helpers and the record parser.
  private ai = 0; // index just past the attribute value's closing quote
  private dateOffset = 0; // minutes east, set by dateAttr
  private vnum = NaN;
  private vstr = 0;
  private malformedReason = "";
  private metaTemp = new Uint32Array(64);
  private gNode: XmlNode | null = null;
  private nestedCounts = new Map<string, number>();

  constructor() {
    // The scanning loops rely on the sentinel being there even before the first push.
    this.buf.set(SENTINEL, 0);
  }

  /** Adds the next piece of the XML stream. */
  push(chunk: Uint8Array): void {
    if (this.finished) throw new Error("HealthScanner.push called after finish");
    if (chunk.length === 0) return;
    this.stats.bytes += chunk.length;
    this.append(chunk);
    this.run(false);
  }

  /** Ends the stream and returns everything that was parsed. */
  finish(): ScanResult {
    if (!this.finished) {
      this.finished = true;
      this.run(true);
      // Anything left over is an element that never finished.
      const rest = this.end - this.pos;
      if (rest > 0 && !this.onlyWhitespace(this.pos, this.end)) {
        this.stats.truncated = true;
        if (!this.resyncing) this.noteMalformed(this.pos, "input ended inside an element");
      }
      this.flushOffsets();
      this.stats.closed = this.closed;
      this.stats.records = this.table.n;
      if (this.table.n > 0) this.stats.elementsByTag.Record = this.table.n;
      this.stats.nestedByTag = Object.fromEntries(this.nestedCounts);
      for (const [off, n] of this.offsetCounts) this.stats.offsets[String(off)] = n;
    }
    return {
      header: this.header,
      records: this.table,
      buckets: this.buckets,
      bucketSums: this.bucketSums,
      elements: this.elements,
      stats: this.stats,
    };
  }

  // ---------------------------------------------------------------- buffer management

  private append(chunk: Uint8Array): void {
    const rest = this.end - this.pos;
    const need = rest + chunk.length + SENTINEL.length;
    if (need > this.buf.length) {
      let cap = this.buf.length;
      while (cap < need) cap *= 2;
      const grown = new Uint8Array(cap);
      grown.set(this.buf.subarray(this.pos, this.end));
      this.buf = grown;
    } else if (this.pos > 0) {
      this.buf.copyWithin(0, this.pos, this.end);
    }
    this.base += this.pos;
    this.pos = 0;
    this.buf.set(chunk, rest);
    this.end = rest + chunk.length;
    this.buf.set(SENTINEL, this.end);
  }

  private onlyWhitespace(from: number, to: number): boolean {
    const buf = this.buf;
    for (let i = from; i < to; i++) {
      const b = buf[i]!;
      if (b !== 32 && b !== 10 && b !== 13 && b !== 9) return false;
    }
    return true;
  }

  // ---------------------------------------------------------------- top level

  private run(final: boolean): void {
    const buf = this.buf;
    const end = this.end;
    let p = this.pos;

    if (this.resyncing) {
      p = this.resync(p, final);
      if (this.resyncing) {
        this.pos = p;
        return;
      }
    }

    for (;;) {
      while (buf[p] !== LT) p++;
      if (p >= end) {
        p = end;
        break;
      }
      if (p + 1 >= end) break;
      const c = buf[p + 1]!;
      let q: number;
      if (c === 82 /* R */ && this.inRoot && p + 8 <= end && this.matches(p, B_RECORD_OPEN)) {
        q = this.record(p);
      } else if (c === SLASH) {
        q = this.closeTag(p);
      } else if (c === BANG) {
        q = this.declaration(p);
      } else if (c === QMARK) {
        q = this.findSeq2(p + 2, QMARK, GT);
        if (q >= 0) q += 2;
      } else {
        q = this.element(p);
      }
      if (q === NEED_MORE) {
        if (end - p > MAX_ELEMENT_BYTES) {
          this.noteMalformed(p, "element larger than 32 MB");
          this.resyncing = true;
          p = this.resync(p + 1, final);
          if (this.resyncing) break;
          continue;
        }
        break;
      }
      if (q === MALFORMED) {
        this.noteMalformed(p, this.malformedReason || "could not be parsed");
        this.malformedReason = "";
        this.resyncing = true;
        p = this.resync(p + 1, final);
        if (this.resyncing) break;
        continue;
      }
      p = q;
    }
    this.pos = p;
  }

  /**
   * After a malformed element: moves to the next place that looks like the start of a
   * top-level element. Returns the new position; `resyncing` stays true if none was found yet.
   */
  private resync(from: number, final: boolean): number {
    const buf = this.buf;
    const end = this.end;
    let i = from;
    for (;;) {
      while (buf[i] !== LT) i++;
      if (i >= end) return end;
      if (i + 24 > end && !final) return i;
      for (const tag of RESYNC_TAGS) {
        if (i + 1 + tag.length < end && this.matches(i + 1, tag)) {
          const after = buf[i + 1 + tag.length]!;
          if (after === 32 || after === GT || after === SLASH || after === 10) {
            this.resyncing = false;
            return i;
          }
        }
      }
      i++;
    }
  }

  private noteMalformed(p: number, reason: string): void {
    this.stats.malformed++;
    if (this.stats.malformedSamples.length < MAX_MALFORMED_SAMPLES) {
      const to = Math.min(this.end, p + 160);
      this.stats.malformedSamples.push({
        offset: this.base + p,
        reason,
        snippet: this.decoder.decode(this.buf.subarray(p, to)),
      });
    }
  }

  private matches(at: number, pattern: Uint8Array): boolean {
    const buf = this.buf;
    for (let k = 0; k < pattern.length; k++) if (buf[at + k] !== pattern[k]) return false;
    return true;
  }

  /** Index of the first `a b` byte pair at or after `from`, or NEED_MORE. */
  private findSeq2(from: number, a: number, b: number): number {
    const buf = this.buf;
    const last = this.end - 1;
    for (let i = from; i < last; i++) if (buf[i] === a && buf[i + 1] === b) return i;
    return NEED_MORE;
  }

  private closeTag(p: number): number {
    const buf = this.buf;
    let i = p + 2;
    while (buf[i] !== GT) i++;
    if (i >= this.end) return NEED_MORE;
    const name = this.decoder.decode(buf.subarray(p + 2, i)).trim();
    if (name === "HealthData") {
      this.closed = true;
      this.inRoot = false;
    } else {
      this.stats.strayCloseTags++;
    }
    return i + 1;
  }

  /** `<!-- … -->`, `<!DOCTYPE … [ … ]>` or any other `<! … >`. */
  private declaration(p: number): number {
    const buf = this.buf;
    const end = this.end;
    if (p + 9 > end) return NEED_MORE;
    if (this.matches(p, B_COMMENT)) {
      for (let i = p + 4; i + 2 < end; i++) {
        if (buf[i] === 45 && buf[i + 1] === 45 && buf[i + 2] === GT) return i + 3;
      }
      return NEED_MORE;
    }
    if (this.matches(p, B_DOCTYPE)) {
      let i = p + 9;
      while (i < end && buf[i] !== 91 /* [ */ && buf[i] !== GT) i++;
      if (i >= end) return NEED_MORE;
      if (buf[i] === GT) return i + 1;
      const close = this.findSeq2(i, 93 /* ] */, GT);
      if (close < 0) return NEED_MORE;
      const subset = this.decoder.decode(buf.subarray(i, close));
      const version = /HealthKit Export Version:\s*([0-9.]+)/.exec(subset);
      if (version) this.header.formatVersion = version[1]!;
      return close + 2;
    }
    let i = p + 2;
    while (buf[i] !== GT) i++;
    return i >= end ? NEED_MORE : i + 1;
  }

  /** Any top-level element other than `<Record>`. */
  private element(p: number): number {
    const tagEnd = this.nameEnd(p + 1);
    if (tagEnd >= this.end) return NEED_MORE;
    if (tagEnd === p + 1) {
      // "<" followed by something that cannot start a name: stray text, which XML does not
      // allow. Skip the "<" and count it, so the receipt says something was skipped (S8).
      this.noteMalformed(p, "stray “<” in text between elements");
      return p + 1;
    }
    if (!this.inRoot) {
      const tag = this.decoder.decode(this.buf.subarray(p + 1, tagEnd));
      if (tag === "HealthData" && !this.closed) {
        const q = this.openTagOnly(p);
        if (q < 0) return q;
        const node = this.gNode!;
        this.header.locale = attr(node, "locale") ?? null;
        this.inRoot = true;
        return q;
      }
    }
    const q = this.generic(p, 0);
    if (q < 0) return q;
    const node = this.gNode!;
    this.gNode = null;
    if (!this.inRoot) return q; // an element outside <HealthData>: ignore it
    const tag = node[0];
    this.stats.elementsByTag[tag] = (this.stats.elementsByTag[tag] ?? 0) + 1;
    for (const child of node[2]) this.countNested(child);
    if (tag === "ExportDate") {
      const text = attr(node, "value") ?? "";
      this.header.exportDate = appleDateToUtc(text);
      const m = /([+-])(\d{2})(\d{2})$/.exec(text);
      if (m) this.header.exportOffsetMinutes = (m[1] === "-" ? -1 : 1) * (+m[2]! * 60 + +m[3]!);
      return q;
    }
    if (tag === "Me") {
      for (const [k, v] of node[1]) this.header.me[k] = v;
      return q;
    }
    this.elements.push(makeGenericElement(node));
    return q;
  }

  /** Index of the first byte at or after `i` that cannot be part of an XML name. */
  private nameEnd(i: number): number {
    const buf = this.buf;
    for (;;) {
      const b = buf[i]!;
      if (
        (b >= 97 && b <= 122) ||
        (b >= 65 && b <= 90) ||
        (b >= 48 && b <= 57) ||
        b === 95 ||
        b === 58 ||
        b === 45 ||
        b === 46 ||
        b >= 128
      ) {
        i++;
      } else {
        return i;
      }
    }
  }

  // ---------------------------------------------------------------- generic elements

  /** Parses just an open tag and its attributes into `gNode`, leaving children unread. */
  private openTagOnly(p: number): number {
    const q = this.openTag(p);
    if (q < 0) return q;
    return q;
  }

  private gSelfClosed = false;

  /**
   * Parses `<tag attr="…" …>` or `<tag … />` at `p` into `gNode` (with no children yet).
   * Returns the index after the tag's `>`.
   */
  private openTag(p: number): number {
    const buf = this.buf;
    const end = this.end;
    const tagEnd = this.nameEnd(p + 1);
    if (tagEnd >= end) return NEED_MORE;
    if (tagEnd === p + 1) return this.fail("element with no name");
    const tag = this.decoder.decode(buf.subarray(p + 1, tagEnd));
    const attrs: [string, string][] = [];
    let i = tagEnd;
    this.gSelfClosed = false;
    for (;;) {
      let b = buf[i]!;
      while (b === 32 || b === 10 || b === 13 || b === 9) b = buf[++i]!;
      if (i >= end) return NEED_MORE;
      if (b === SLASH) {
        if (i + 1 >= end) return NEED_MORE;
        if (buf[i + 1] !== GT) return this.fail("unexpected / in tag");
        this.gSelfClosed = true;
        i += 2;
        break;
      }
      if (b === GT) {
        i++;
        break;
      }
      const ns = i;
      const ne = this.nameEnd(i);
      if (ne >= end) return NEED_MORE;
      if (ne === ns) return this.fail("unexpected character in tag");
      i = ne;
      if (buf[i] !== EQ) return this.fail("attribute without =");
      i++;
      if (i >= end) return NEED_MORE;
      const quote = buf[i]!;
      if (quote !== QUOT && quote !== APOS) return this.fail("attribute value is not quoted");
      const vs = ++i;
      let amp = false;
      for (;;) {
        b = buf[i]!;
        if (b === quote) break;
        if (b === LT) {
          if (i >= end) return NEED_MORE;
          return this.fail("< inside an attribute value");
        }
        if (b === AMP) amp = true;
        i++;
      }
      if (i >= end) return NEED_MORE;
      let value = this.decoder.decode(buf.subarray(vs, i));
      if (amp) value = decodeEntities(value);
      attrs.push([this.decoder.decode(buf.subarray(ns, ne)), value]);
      i++;
    }
    this.gNode = [tag, attrs, []];
    return i;
  }

  /** Parses a whole element (with children) at `p` into `gNode`. */
  private generic(p: number, depth: number): number {
    if (depth > MAX_DEPTH) return this.fail("elements nested too deeply");
    const buf = this.buf;
    const end = this.end;
    let i = this.openTag(p);
    if (i < 0) return i;
    const node = this.gNode!;
    if (this.gSelfClosed) return i;
    const tag = node[0];
    for (;;) {
      const textStart = i;
      while (buf[i] !== LT) i++;
      if (i >= end) return NEED_MORE;
      if (i > textStart && !this.onlyWhitespace(textStart, i)) {
        let text = this.decoder.decode(buf.subarray(textStart, i));
        if (text.includes("&")) text = decodeEntities(text);
        node[2].push(["#text", [["value", text]], []]);
      }
      if (i + 1 >= end) return NEED_MORE;
      const c = buf[i + 1]!;
      if (c === SLASH) {
        let j = i + 2;
        while (buf[j] !== GT) j++;
        if (j >= end) return NEED_MORE;
        const name = this.decoder.decode(buf.subarray(i + 2, j)).trim();
        if (name !== tag) return this.fail(`</${name}> closes <${tag}>`);
        this.gNode = node;
        return j + 1;
      }
      if (c === BANG) {
        const q = this.declaration(i);
        if (q < 0) return q;
        i = q;
        continue;
      }
      if (c === QMARK) {
        const q = this.findSeq2(i + 2, QMARK, GT);
        if (q < 0) return q;
        i = q + 2;
        continue;
      }
      const q = this.generic(i, depth + 1);
      if (q < 0) return q;
      node[2].push(this.gNode!);
      i = q;
    }
  }

  /** Counts an element that sits inside another one. Called only once its parent is complete. */
  private countNested(node: XmlNode): void {
    if (node[0] !== "#text") this.nestedCounts.set(node[0], (this.nestedCounts.get(node[0]) ?? 0) + 1);
    for (const child of node[2]) this.countNested(child);
  }

  private fail(reason: string): number {
    if (!this.malformedReason) this.malformedReason = reason;
    return MALFORMED;
  }

  // ---------------------------------------------------------------- attribute helpers

  /**
   * Interns the attribute value that starts at `vs` (just after its opening quote).
   * Returns a string id (never 0), or NEED_MORE / MALFORMED. Sets `ai` past the closing quote.
   */
  private internAttr(vs: number, quote: number): number {
    const buf = this.buf;
    let i = vs;
    let h1 = 0x811c9dc5 | 0;
    let h2 = 0x2f0b4a27 | 0;
    let b: number;
    while ((b = buf[i]!) !== quote) {
      h1 = Math.imul(h1 ^ b, 0x01000193);
      h2 = Math.imul(((h2 << 5) | (h2 >>> 27)) ^ b, 0x5bd1e995);
      i++;
    }
    if (i >= this.end) return NEED_MORE;
    this.ai = i + 1;
    const len = i - vs;
    let id = this.strings.lookupSlice(h1, h2, len);
    if (id === 0) {
      let text = this.decoder.decode(buf.subarray(vs, i));
      if (text.includes("<")) return this.fail("< inside an attribute value");
      if (text.includes("&")) text = decodeEntities(text);
      id = this.strings.intern(text);
      this.strings.rememberSlice(h1, h2, len, id);
    }
    return id;
  }

  /**
   * Like `internAttr` for the `device` attribute: the memory address at the front is left out
   * of both the lookup hash and the stored string (NOTES.md E2).
   */
  private internDevice(vs: number, quote: number): number {
    const buf = this.buf;
    let i = vs;
    let h1 = 0x0d4c1b55 | 0; // a different seed from internAttr: the slice is not hashed whole
    let h2 = 0x6a09e667 | 0;
    let b: number;
    if (i + B_DEVICE_PREFIX.length < this.end && this.matches(i, B_DEVICE_PREFIX)) {
      i += B_DEVICE_PREFIX.length;
      for (;;) {
        b = buf[i]!;
        if ((b >= 48 && b <= 57) || (b >= 97 && b <= 102) || (b >= 65 && b <= 70)) i++;
        else break;
      }
    }
    const hs = i;
    while ((b = buf[i]!) !== quote) {
      h1 = Math.imul(h1 ^ b, 0x01000193);
      h2 = Math.imul(((h2 << 5) | (h2 >>> 27)) ^ b, 0x5bd1e995);
      i++;
    }
    if (i >= this.end) return NEED_MORE;
    this.ai = i + 1;
    const len = i - hs;
    let id = this.strings.lookupSlice(h1, h2, len);
    if (id === 0) {
      let text = this.decoder.decode(buf.subarray(vs, i));
      if (text.includes("<")) return this.fail("< inside an attribute value");
      if (text.includes("&")) text = decodeEntities(text);
      id = this.strings.intern(canonicalDevice(text));
      this.strings.rememberSlice(h1, h2, len, id);
    }
    return id;
  }

  /**
   * Parses a date attribute value at `vs`. Returns UTC seconds, or NaN with `ai` set to
   * NEED_MORE or MALFORMED. Sets `dateOffset` (minutes east) and `ai`.
   */
  private dateAttr(vs: number, quote: number): number {
    const buf = this.buf;
    if (vs + 26 > this.end) {
      // Not enough bytes for the fast path: find the quote to tell short text from short input.
      let i = vs;
      while (buf[i] !== quote) i++;
      if (i >= this.end) {
        this.ai = NEED_MORE;
        return NaN;
      }
      return this.slowDate(vs, i);
    }
    if (buf[vs + 25] !== quote) {
      let i = vs;
      while (buf[i] !== quote) i++;
      if (i >= this.end) {
        this.ai = NEED_MORE;
        return NaN;
      }
      return this.slowDate(vs, i);
    }
    const d0 = buf[vs]! - 48;
    const d1 = buf[vs + 1]! - 48;
    const d2 = buf[vs + 2]! - 48;
    const d3 = buf[vs + 3]! - 48;
    const d5 = buf[vs + 5]! - 48;
    const d6 = buf[vs + 6]! - 48;
    const d8 = buf[vs + 8]! - 48;
    const d9 = buf[vs + 9]! - 48;
    const d11 = buf[vs + 11]! - 48;
    const d12 = buf[vs + 12]! - 48;
    const d14 = buf[vs + 14]! - 48;
    const d15 = buf[vs + 15]! - 48;
    const d17 = buf[vs + 17]! - 48;
    const d18 = buf[vs + 18]! - 48;
    const d21 = buf[vs + 21]! - 48;
    const d22 = buf[vs + 22]! - 48;
    const d23 = buf[vs + 23]! - 48;
    const d24 = buf[vs + 24]! - 48;
    const sign = buf[vs + 20]!;
    // Each digit must be 0..9; OR-ing the unsigned values exposes any that is not.
    const bad =
      ((d0 | d1 | d2 | d3 | d5 | d6 | d8 | d9 | d11 | d12 | d14 | d15 | d17 | d18 | d21 | d22 | d23 | d24) >>> 0) >
      15;
    if (
      bad ||
      d0 > 9 ||
      d1 > 9 ||
      d2 > 9 ||
      d3 > 9 ||
      d5 > 9 ||
      d6 > 9 ||
      d8 > 9 ||
      d9 > 9 ||
      d11 > 9 ||
      d12 > 9 ||
      d14 > 9 ||
      d15 > 9 ||
      d17 > 9 ||
      d18 > 9 ||
      d21 > 9 ||
      d22 > 9 ||
      d23 > 9 ||
      d24 > 9 ||
      buf[vs + 4] !== 45 ||
      buf[vs + 7] !== 45 ||
      buf[vs + 10] !== 32 ||
      buf[vs + 13] !== 58 ||
      buf[vs + 16] !== 58 ||
      buf[vs + 19] !== 32 ||
      (sign !== 43 && sign !== 45)
    ) {
      return this.slowDate(vs, vs + 25);
    }
    const year = d0 * 1000 + d1 * 100 + d2 * 10 + d3;
    const month = d5 * 10 + d6;
    const day = d8 * 10 + d9;
    const hour = d11 * 10 + d12;
    const minute = d14 * 10 + d15;
    const second = d17 * 10 + d18;
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60) {
      this.ai = this.fail("date out of range");
      return NaN;
    }
    const key = (year << 9) | (month << 5) | day;
    let days: number;
    if (key === this.lastDateKey) {
      days = this.lastDateDays;
    } else {
      days = daysFromCivil(year, month, day);
      this.lastDateKey = key;
      this.lastDateDays = days;
    }
    let off = (d21 * 10 + d22) * 60 + d23 * 10 + d24;
    if (sign === 45) off = -off;
    this.dateOffset = off;
    this.ai = vs + 26;
    return days * 86400 + hour * 3600 + minute * 60 + second - off * 60;
  }

  /** Dates not in Apple's exact shape: ISO 8601 and fractional seconds are accepted. */
  private slowDate(vs: number, quoteAt: number): number {
    const text = this.decoder.decode(this.buf.subarray(vs, quoteAt)).trim();
    this.ai = quoteAt + 1;
    const m =
      /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})$/.exec(text);
    if (!m) {
      this.ai = this.fail("unreadable date");
      return NaN;
    }
    const mo = +m[2]!;
    const d = +m[3]!;
    const hh = +m[4]!;
    const mi = +m[5]!;
    const ss = +m[6]!;
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mi > 59 || ss > 60) {
      this.ai = this.fail("date out of range");
      return NaN;
    }
    let off = 0;
    const z = m[8]!;
    if (z !== "Z") {
      const digits = z.replace(":", "");
      off = +digits.slice(1, 3) * 60 + +digits.slice(3, 5);
      if (digits[0] === "-") off = -off;
    }
    this.dateOffset = off;
    const frac = m[7] ? +m[7] : 0;
    return daysFromCivil(+m[1]!, mo, d) * 86400 + hh * 3600 + mi * 60 + ss + frac - off * 60;
  }

  /**
   * Parses a `value` attribute at `vs` into `vnum` (a number) or `vstr` (an interned string).
   * Returns the index past the closing quote, or NEED_MORE / MALFORMED.
   */
  private valueAttr(vs: number, quote: number): number {
    const buf = this.buf;
    let i = vs;
    let b = buf[i]!;
    let negative = false;
    if (b === 45) {
      negative = true;
      b = buf[++i]!;
    }
    let mant = 0;
    let sig = 0;
    let frac = 0;
    let digits = 0;
    let dot = false;
    for (;;) {
      if (b >= 48 && b <= 57) {
        mant = mant * 10 + (b - 48);
        if (mant !== 0) sig++;
        if (dot) frac++;
        digits++;
      } else if (b === 46 && !dot) {
        dot = true;
      } else {
        break;
      }
      b = buf[++i]!;
    }
    if (b === quote && i < this.end && digits > 0 && sig <= 15 && frac <= 22) {
      // Exact: the mantissa is below 2^53 and 10^frac is a double, so one division rounds correctly.
      const v = frac === 0 ? mant : mant / POW10[frac]!;
      this.vnum = negative ? -v : v;
      this.vstr = 0;
      return i + 1;
    }
    while (buf[i] !== quote) i++;
    if (i >= this.end) return NEED_MORE;
    if (i === vs) {
      // value="" is kept as an empty string, distinct from a missing value.
      this.vnum = NaN;
      this.vstr = this.strings.intern("");
      return i + 1;
    }
    const text = this.decoder.decode(buf.subarray(vs, i));
    if (NUMERIC.test(text)) {
      this.vnum = Number(text);
      this.vstr = 0;
      return i + 1;
    }
    const id = this.internAttr(vs, quote);
    if (id < 0) return id;
    this.vnum = NaN;
    this.vstr = id;
    return this.ai;
  }

  // ---------------------------------------------------------------- <Record>

  private record(p: number): number {
    const buf = this.buf;
    const end = this.end;
    let i = p + 8;
    let type = 0;
    let source = 0;
    let version = 0;
    let device = 0;
    let unit = 0;
    let creation = NaN;
    let start = NaN;
    let endT = NaN;
    let tz = 0;
    let selfClosed = false;
    let extras: string[] | null = null;
    let unknown: XmlNode[] | null = null;
    this.vnum = NaN;
    this.vstr = 0;

    for (;;) {
      let b = buf[i]!;
      while (b === 32 || b === 10 || b === 13 || b === 9) b = buf[++i]!;
      if (i >= end) return NEED_MORE;
      if (b === SLASH) {
        if (i + 1 >= end) return NEED_MORE;
        if (buf[i + 1] !== GT) return this.fail("unexpected / in tag");
        selfClosed = true;
        i += 2;
        break;
      }
      if (b === GT) {
        i++;
        break;
      }
      const ns = i;
      const ne = this.nameEnd(i);
      if (ne >= end) return NEED_MORE;
      if (ne === ns) return this.fail("unexpected character in tag");
      if (buf[ne] !== EQ) return this.fail("attribute without =");
      if (ne + 1 >= end) return NEED_MORE;
      const quote = buf[ne + 1]!;
      if (quote !== QUOT && quote !== APOS) return this.fail("attribute value is not quoted");
      const vs = ne + 2;
      const nlen = ne - ns;
      let handled = false;
      switch (nlen) {
        case 4:
          if (this.matches(ns, N_TYPE)) {
            type = this.internAttr(vs, quote);
            if (type < 0) return type;
            i = this.ai;
            handled = true;
          } else if (this.matches(ns, N_UNIT)) {
            unit = this.internAttr(vs, quote);
            if (unit < 0) return unit;
            i = this.ai;
            handled = true;
          }
          break;
        case 5:
          if (this.matches(ns, N_VALUE)) {
            i = this.valueAttr(vs, quote);
            if (i < 0) return i;
            handled = true;
          }
          break;
        case 6:
          if (this.matches(ns, N_DEVICE)) {
            device = this.internDevice(vs, quote);
            if (device < 0) return device;
            i = this.ai;
            handled = true;
          }
          break;
        case 7:
          if (this.matches(ns, N_END)) {
            endT = this.dateAttr(vs, quote);
            if (this.ai < 0) return this.ai;
            i = this.ai;
            handled = true;
          }
          break;
        case 9:
          if (this.matches(ns, N_START)) {
            start = this.dateAttr(vs, quote);
            if (this.ai < 0) return this.ai;
            tz = this.dateOffset;
            i = this.ai;
            handled = true;
          }
          break;
        case 10:
          if (this.matches(ns, N_SOURCE)) {
            source = this.internAttr(vs, quote);
            if (source < 0) return source;
            i = this.ai;
            handled = true;
          }
          break;
        case 12:
          if (this.matches(ns, N_CREATION)) {
            creation = this.dateAttr(vs, quote);
            if (this.ai < 0) return this.ai;
            i = this.ai;
            handled = true;
          }
          break;
        case 13:
          if (this.matches(ns, N_VERSION)) {
            version = this.internAttr(vs, quote);
            if (version < 0) return version;
            i = this.ai;
            handled = true;
          }
          break;
      }
      if (!handled) {
        // An attribute this version does not know: keep it, as a pseudo-element named "@".
        let j = vs;
        while (buf[j] !== quote) j++;
        if (j >= end) return NEED_MORE;
        let text = this.decoder.decode(buf.subarray(vs, j));
        if (text.includes("<")) return this.fail("< inside an attribute value");
        if (text.includes("&")) text = decodeEntities(text);
        (extras ??= []).push(JSON.stringify(["@", [[this.decoder.decode(buf.subarray(ns, ne)), text]], []]));
        i = j + 1;
      }
    }

    let metaCount = 0;
    const beats = this.table.beats;
    const beatAt = beats.count;
    let beatN = 0;

    if (!selfClosed) {
      for (;;) {
        while (buf[i] !== LT) i++;
        if (i + 1 >= end) return NEED_MORE;
        const c = buf[i + 1]!;
        if (c === SLASH) {
          if (i + 9 > end) return NEED_MORE;
          if (!this.matches(i, B_RECORD_CLOSE)) return this.fail("unexpected close tag inside <Record>");
          i += 9;
          break;
        }
        if (c === 77 /* M */) {
          if (i + B_META.length > end) return NEED_MORE;
          if (this.matches(i, B_META)) {
            const q = this.metaEntry(i + B_META.length, metaCount);
            if (q < 0) return q;
            metaCount++;
            i = q;
            continue;
          }
        } else if (c === 72 /* H */) {
          if (i + B_HRV_OPEN.length > end) return NEED_MORE;
          if (this.matches(i, B_HRV_OPEN)) {
            const q = this.beatList(i + B_HRV_OPEN.length, beatAt + beatN);
            if (q < 0) return q;
            beatN += this.beatsParsed;
            i = q;
            continue;
          }
        } else if (c === BANG) {
          const q = this.declaration(i);
          if (q < 0) return q;
          i = q;
          continue;
        }
        // A child element this version does not know: keep it as a parsed tree.
        const q = this.generic(i, 1);
        if (q < 0) return q;
        (extras ??= []).push(JSON.stringify(this.gNode));
        (unknown ??= []).push(this.gNode!);
        this.gNode = null;
        i = q;
      }
    }

    if (type === 0) return this.fail("record without a type");
    if (start !== start) return this.fail("record without a readable startDate");
    if (endT !== endT) return this.fail("record without a readable endDate");

    // Commit.
    const t = this.table;
    const n = t.n;
    if (n === t.capacity) t.grow();
    t.type[n] = type;
    t.source[n] = source;
    t.version[n] = version;
    t.device[n] = device;
    t.unit[n] = unit;
    t.creation[n] = creation;
    t.start[n] = start;
    t.end[n] = endT;
    t.vnum[n] = this.vnum;
    t.vstr[n] = this.vstr;
    t.meta[n] = metaCount === 0 ? 0 : t.metaSets.intern(this.metaTemp, metaCount);
    t.beatAt[n] = beatN === 0 ? 0 : beatAt;
    t.beatN[n] = beatN;
    beats.count = beatAt + beatN;
    t.tz[n] = tz;
    if (extras !== null) t.extras.set(n, extras);
    if (unknown !== null) for (const node of unknown) this.countNested(node);

    hashRecordAt(t, n, this.h);

    const bucket = this.bucketFor(type, start);
    t.bucket[n] = bucket;
    this.buckets[bucket]!.count++;
    const sums = this.bucketSums;
    const hash = t.hash;
    const s = bucket * LANES;
    const r = n * LANES;
    sums[s] = sums[s]! + hash[r]!;
    sums[s + 1] = sums[s + 1]! + hash[r + 1]!;
    sums[s + 2] = sums[s + 2]! + hash[r + 2]!;
    sums[s + 3] = sums[s + 3]! + hash[r + 3]!;

    if (tz === this.lastOffset) this.lastOffsetCount++;
    else {
      this.flushOffsets();
      this.lastOffset = tz;
      this.lastOffsetCount = 1;
    }
    t.n = n + 1;
    return i;
  }

  private flushOffsets(): void {
    if (this.lastOffsetCount > 0) {
      this.offsetCounts.set(this.lastOffset, (this.offsetCounts.get(this.lastOffset) ?? 0) + this.lastOffsetCount);
      this.lastOffsetCount = 0;
    }
  }

  private bucketFor(type: number, start: number): number {
    const day = Math.floor(start / 86400);
    const slot = day & 4095;
    let month: number;
    if (this.dayOfSlot[slot] === day) {
      month = this.monthOfDay[slot]!;
    } else {
      const c = civilFromDays(day);
      month = (c.year - 1970) * 12 + (c.month - 1);
      this.dayOfSlot[slot] = day;
      this.monthOfDay[slot] = month;
    }
    const key = type * 16384 + (month + 8192);
    if (key === this.lastBucketKey) return this.lastBucket;
    let id = this.bucketIds.get(key);
    if (id === undefined) {
      id = this.buckets.length;
      this.buckets.push({ typeId: type, monthIndex: month, count: 0 });
      this.bucketIds.set(key, id);
      if ((id + 1) * LANES > this.bucketSums.length) {
        const grown = new Uint32Array(this.bucketSums.length * 2);
        grown.set(this.bucketSums);
        this.bucketSums = grown;
      }
    }
    this.lastBucketKey = key;
    this.lastBucket = id;
    return id;
  }

  /** `<MetadataEntry key="…" value="…"/>`, starting just after the tag name and space. */
  private metaEntry(from: number, index: number): number {
    const buf = this.buf;
    const end = this.end;
    let i = from;
    let key = 0;
    let value = 0;
    for (;;) {
      let b = buf[i]!;
      while (b === 32 || b === 10 || b === 13 || b === 9) b = buf[++i]!;
      if (i >= end) return NEED_MORE;
      if (b === SLASH) {
        if (i + 1 >= end) return NEED_MORE;
        if (buf[i + 1] !== GT) return this.fail("unexpected / in tag");
        i += 2;
        break;
      }
      if (b === GT) {
        // <MetadataEntry …></MetadataEntry>
        let j = i + 1;
        while (buf[j] !== LT) j++;
        if (j + 16 > end) return NEED_MORE;
        if (buf[j + 1] !== SLASH) return this.fail("MetadataEntry with children");
        while (buf[j] !== GT) j++;
        if (j >= end) return NEED_MORE;
        i = j + 1;
        break;
      }
      const ns = i;
      const ne = this.nameEnd(i);
      if (ne >= end) return NEED_MORE;
      if (ne === ns) return this.fail("unexpected character in tag");
      if (buf[ne] !== EQ) return this.fail("attribute without =");
      if (ne + 1 >= end) return NEED_MORE;
      const quote = buf[ne + 1]!;
      if (quote !== QUOT && quote !== APOS) return this.fail("attribute value is not quoted");
      const id = this.internAttr(ne + 2, quote);
      if (id < 0) return id;
      if (ne - ns === 3 && this.matches(ns, N_KEY)) key = id;
      else if (ne - ns === 5 && this.matches(ns, N_VALUE)) value = id;
      i = this.ai;
    }
    if (key === 0) return this.fail("MetadataEntry without a key");
    if ((index + 1) * 2 > this.metaTemp.length) {
      const grown = new Uint32Array(this.metaTemp.length * 2);
      grown.set(this.metaTemp);
      this.metaTemp = grown;
    }
    this.metaTemp[index * 2] = key;
    this.metaTemp[index * 2 + 1] = value === 0 ? this.strings.intern("") : value;
    return i;
  }

  private beatsParsed = 0;

  /**
   * The children of `<HeartRateVariabilityMetadataList>`, starting just after its open tag.
   * Beats are written at `at` in the beat store but only counted when the record commits.
   */
  private beatList(from: number, at: number): number {
    const buf = this.buf;
    const end = this.end;
    const beats = this.table.beats;
    let i = from;
    let n = 0;
    for (;;) {
      while (buf[i] !== LT) i++;
      if (i + 1 >= end) return NEED_MORE;
      if (buf[i + 1] === SLASH) {
        if (i + B_HRV_CLOSE.length > end) return NEED_MORE;
        if (!this.matches(i, B_HRV_CLOSE)) return this.fail("unexpected close tag inside the beat list");
        i += B_HRV_CLOSE.length;
        break;
      }
      if (i + B_BEAT.length > end) return NEED_MORE;
      if (!this.matches(i, B_BEAT)) return this.fail("unexpected element inside the beat list");
      i += B_BEAT.length;
      let bpm = NaN;
      let centis = -1;
      for (;;) {
        let b = buf[i]!;
        while (b === 32 || b === 10 || b === 13 || b === 9) b = buf[++i]!;
        if (i >= end) return NEED_MORE;
        if (b === SLASH) {
          if (i + 1 >= end) return NEED_MORE;
          if (buf[i + 1] !== GT) return this.fail("unexpected / in tag");
          i += 2;
          break;
        }
        if (b === GT) return this.fail("beat element with children");
        const ns = i;
        const ne = this.nameEnd(i);
        if (ne >= end) return NEED_MORE;
        if (ne === ns) return this.fail("unexpected character in tag");
        if (buf[ne] !== EQ) return this.fail("attribute without =");
        if (ne + 1 >= end) return NEED_MORE;
        const quote = buf[ne + 1]!;
        if (quote !== QUOT && quote !== APOS) return this.fail("attribute value is not quoted");
        const vs = ne + 2;
        let j = vs;
        while (buf[j] !== quote) j++;
        if (j >= end) return NEED_MORE;
        if (ne - ns === 3 && this.matches(ns, N_BPM)) {
          bpm = this.smallNumber(vs, j);
        } else if (ne - ns === 4 && this.matches(ns, N_TIME)) {
          centis = this.clockCentis(vs, j);
        }
        i = j + 1;
      }
      if (bpm !== bpm) return this.fail("beat without a readable bpm");
      beats.reserve(at - beats.count + n + 1);
      beats.bpm[at + n] = bpm;
      beats.centis[at + n] = centis;
      n++;
    }
    this.beatsParsed = n;
    return i;
  }

  /** A short non-negative decimal between `from` and `to`, or NaN. */
  private smallNumber(from: number, to: number): number {
    const buf = this.buf;
    let mant = 0;
    let frac = 0;
    let dot = false;
    let digits = 0;
    for (let i = from; i < to; i++) {
      const b = buf[i]!;
      if (b >= 48 && b <= 57) {
        mant = mant * 10 + (b - 48);
        if (dot) frac++;
        digits++;
      } else if (b === 46 && !dot) dot = true;
      else return Number(this.decoder.decode(buf.subarray(from, to)));
    }
    if (digits === 0 || digits > 15 || frac > 22) return Number(this.decoder.decode(buf.subarray(from, to)));
    return frac === 0 ? mant : mant / POW10[frac]!;
  }

  /**
   * A wall-clock time such as `7:46:38.87 pm` or `19:46:38,87` as centiseconds since
   * midnight, or -1 if it is in some other form.
   */
  private clockCentis(from: number, to: number): number {
    const buf = this.buf;
    let i = from;
    let part = 0;
    let value = 0;
    let digits = 0;
    let h = 0;
    let m = 0;
    let s = 0;
    let centis = 0;
    let fracDigits = 0;
    for (; i < to; i++) {
      const b = buf[i]!;
      if (b >= 48 && b <= 57) {
        if (part === 3) {
          if (fracDigits < 2) centis = centis * 10 + (b - 48);
          fracDigits++;
        } else {
          value = value * 10 + (b - 48);
          digits++;
        }
      } else if (b === 58 && part < 2 && digits > 0) {
        if (part === 0) h = value;
        else m = value;
        part++;
        value = 0;
        digits = 0;
      } else if ((b === 46 || b === 44) && part === 2 && digits > 0) {
        s = value;
        part = 3;
      } else {
        break;
      }
    }
    if (part === 2 && digits > 0) s = value;
    else if (part !== 3) return -1;
    if (fracDigits === 1) centis *= 10;
    // Optional am/pm marker after spaces (plain, no-break or narrow no-break).
    let marker = 0;
    for (; i < to; i++) {
      const b = buf[i]!;
      if (b === 97 || b === 65) {
        marker = 1;
        break;
      }
      if (b === 112 || b === 80) {
        marker = 2;
        break;
      }
      if (b !== 32 && b < 128) return -1;
    }
    if (marker !== 0) {
      if (h < 1 || h > 12) return -1;
      if (marker === 1) h = h === 12 ? 0 : h;
      else h = h === 12 ? 12 : h + 12;
    }
    if (h > 23 || m > 59 || s > 60) return -1;
    return ((h * 60 + m) * 60 + s) * 100 + centis;
  }
}

const NUMERIC = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

const NAMED_ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

/** Replaces the five XML entities and numeric character references. Unknown ones are left alone. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (code > 0 && code <= 0x10ffff) return String.fromCodePoint(code);
      return whole;
    }
    return NAMED_ENTITIES[body] ?? whole;
  });
}

/**
 * A top-level element with its subtype, start (UTC seconds; an ActivitySummary's calendar day
 * as UTC midnight) and month. The importer dates stored elements the same way, so an element
 * read back from the vault pairs with the same element in a new export.
 */
export function makeGenericElement(node: XmlNode): GenericElement {
  const tag = node[0];
  const subtype = attr(node, "type") ?? attr(node, "workoutActivityType") ?? "";
  let start = NaN;
  const startText = attr(node, "startDate") ?? attr(node, "creationDate") ?? attr(node, "receivedDate");
  if (startText !== undefined) start = appleDateToUtc(startText);
  if (start !== start) {
    // <ActivitySummary dateComponents="2025-05-16">: a calendar day with no zone.
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(attr(node, "dateComponents") ?? "");
    if (day) start = daysFromCivil(+day[1]!, +day[2]!, +day[3]!) * 86400;
  }
  let month = "0000-00";
  if (start === start) {
    const c = civilFromDays(Math.floor(start / 86400));
    month = monthKey((c.year - 1970) * 12 + (c.month - 1));
  }
  return { node, tag, subtype, start, month, hash: hashElement(node) };
}

/** Scans a whole XML document held in memory. */
export function scanBytes(xml: Uint8Array, chunkSize = 1 << 20): ScanResult {
  const scanner = new HealthScanner();
  for (let at = 0; at < xml.length; at += chunkSize) {
    scanner.push(xml.subarray(at, Math.min(xml.length, at + chunkSize)));
  }
  return scanner.finish();
}
