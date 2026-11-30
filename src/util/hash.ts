/**
 * Hashing for record identity (PLAN.md 16.5, NOTES.md S2).
 *
 * An identity is 128 bits held as four independent 32-bit lanes. Each lane is a
 * Murmur3-style mix with its own seed and multipliers, built on `Math.imul`, so hashing a
 * record costs a few dozen integer operations and no allocation. The hashes are not
 * cryptographic: they only need to make accidental collisions between different health
 * records practically impossible, which 128 bits does.
 *
 * Everything here is a pure function of its inputs. Changing any constant changes every
 * record identity and so invalidates stored bucket digests: bump `IDENTITY_VERSION` if you do.
 */

export const IDENTITY_VERSION = 1;
export const LANES = 4;

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);

/** A running four-lane hash. Reuse one instance; call `reset` between items. */
export class Hash4 {
  a = 0;
  b = 0;
  c = 0;
  d = 0;

  constructor() {
    this.reset();
  }

  reset(): this {
    this.a = 0x9e3779b9 | 0;
    this.b = 0x7f4a7c15 | 0;
    this.c = 0x94d049bb | 0;
    this.d = 0x2545f491 | 0;
    return this;
  }

  /** Mixes one 32-bit word into every lane. */
  add(w: number): void {
    let k = Math.imul(w, 0xcc9e2d51);
    k = (k << 15) | (k >>> 17);
    let h = this.a ^ Math.imul(k, 0x1b873593);
    h = (h << 13) | (h >>> 19);
    this.a = (Math.imul(h, 5) + 0xe6546b64) | 0;

    k = Math.imul(w, 0x85ebca6b);
    k = (k << 13) | (k >>> 19);
    h = this.b ^ Math.imul(k, 0xc2b2ae35);
    h = (h << 17) | (h >>> 15);
    this.b = (Math.imul(h, 5) + 0x561ccd1b) | 0;

    k = Math.imul(w, 0x27d4eb2f);
    k = (k << 16) | (k >>> 16);
    h = this.c ^ Math.imul(k, 0x165667b1);
    h = (h << 11) | (h >>> 21);
    this.c = (Math.imul(h, 5) + 0x0b4f3a55) | 0;

    k = Math.imul(w, 0x9e3779b1);
    k = (k << 14) | (k >>> 18);
    h = this.d ^ Math.imul(k, 0xd6e8feb9);
    h = (h << 15) | (h >>> 17);
    this.d = (Math.imul(h, 5) + 0x3c6ef372) | 0;
  }

  /** Mixes a different word into each lane: used to fold in another item's four-lane hash. */
  addLanes(w0: number, w1: number, w2: number, w3: number): void {
    let k = Math.imul(w0, 0xcc9e2d51);
    k = (k << 15) | (k >>> 17);
    let h = this.a ^ Math.imul(k, 0x1b873593);
    h = (h << 13) | (h >>> 19);
    this.a = (Math.imul(h, 5) + 0xe6546b64) | 0;

    k = Math.imul(w1, 0x85ebca6b);
    k = (k << 13) | (k >>> 19);
    h = this.b ^ Math.imul(k, 0xc2b2ae35);
    h = (h << 17) | (h >>> 15);
    this.b = (Math.imul(h, 5) + 0x561ccd1b) | 0;

    k = Math.imul(w2, 0x27d4eb2f);
    k = (k << 16) | (k >>> 16);
    h = this.c ^ Math.imul(k, 0x165667b1);
    h = (h << 11) | (h >>> 21);
    this.c = (Math.imul(h, 5) + 0x0b4f3a55) | 0;

    k = Math.imul(w3, 0x9e3779b1);
    k = (k << 14) | (k >>> 18);
    h = this.d ^ Math.imul(k, 0xd6e8feb9);
    h = (h << 15) | (h >>> 17);
    this.d = (Math.imul(h, 5) + 0x3c6ef372) | 0;
  }

  /** Folds in lanes stored at `lanes[at .. at+3]`. */
  addFrom(lanes: Uint32Array | Int32Array, at: number): void {
    this.addLanes(lanes[at]!, lanes[at + 1]!, lanes[at + 2]!, lanes[at + 3]!);
  }

  /** Mixes a double by its bit pattern. -0 hashes as 0 and every NaN hashes alike. */
  addF64(x: number): void {
    f64[0] = x === 0 ? 0 : x !== x ? NaN : x;
    this.add(u32[0]!);
    this.add(u32[1]!);
  }

  /** Finishes the hash in place: after this, a, b, c and d are the four lanes (as int32). */
  finish(): this {
    this.a = fmix(this.a, 0x85ebca6b, 0xc2b2ae35);
    this.b = fmix(this.b, 0xcc9e2d51, 0x1b873593);
    this.c = fmix(this.c, 0x2c1b3c6d, 0x297a2d39);
    this.d = fmix(this.d, 0x7feb352d, 0x846ca68b);
    return this;
  }

  /** Writes the finished lanes to `out[at .. at+3]`. */
  writeTo(out: Uint32Array | Int32Array, at: number): void {
    out[at] = this.a;
    out[at + 1] = this.b;
    out[at + 2] = this.c;
    out[at + 3] = this.d;
  }
}

function fmix(h: number, m1: number, m2: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, m1);
  h ^= h >>> 13;
  h = Math.imul(h, m2);
  h ^= h >>> 16;
  return h | 0;
}

const scratch = new Hash4();
const encoder = new TextEncoder();

/** The four-lane hash of a byte range, written to `out[at .. at+3]`. */
export function hashBytes4(
  bytes: Uint8Array,
  start: number,
  end: number,
  out: Uint32Array | Int32Array,
  at: number,
): void {
  const h = scratch.reset();
  let i = start;
  const whole = start + ((end - start) & ~3);
  for (; i < whole; i += 4) {
    h.add(bytes[i]! | (bytes[i + 1]! << 8) | (bytes[i + 2]! << 16) | (bytes[i + 3]! << 24));
  }
  let tail = 0;
  let shift = 0;
  for (; i < end; i++) {
    tail |= bytes[i]! << shift;
    shift += 8;
  }
  h.add(tail);
  h.add(end - start);
  h.finish().writeTo(out, at);
}

/** The four-lane hash of a string's UTF-8 bytes. */
export function hashString4(text: string, out: Uint32Array | Int32Array, at: number): void {
  const bytes = encoder.encode(text);
  hashBytes4(bytes, 0, bytes.length, out, at);
}

/** Lower-case hex of four lanes, 32 characters. */
export function lanesToHex(lanes: Uint32Array | Int32Array, at = 0): string {
  let s = "";
  for (let i = 0; i < LANES; i++) s += (lanes[at + i]! >>> 0).toString(16).padStart(8, "0");
  return s;
}

/**
 * An order-independent digest of a multiset of four-lane hashes: the item count plus the
 * per-lane sums modulo 2^32. Adding the same hash twice changes the digest, so two
 * legitimately identical readings count twice (PLAN.md 16.5 step 4).
 */
export class MultisetDigest {
  count = 0;
  readonly sum = new Uint32Array(LANES);

  add(lanes: Uint32Array | Int32Array, at: number): void {
    this.count++;
    const s = this.sum;
    s[0] = s[0]! + lanes[at]!;
    s[1] = s[1]! + lanes[at + 1]!;
    s[2] = s[2]! + lanes[at + 2]!;
    s[3] = s[3]! + lanes[at + 3]!;
  }

  toHex(): string {
    return digestHex(this.count, this.sum, 0);
  }
}

/** The 40-character text form of a multiset digest: 8 hex digits of count, then the four sums. */
export function digestHex(count: number, sums: Uint32Array | Int32Array, at: number): string {
  return (count >>> 0).toString(16).padStart(8, "0") + lanesToHex(sums, at);
}

/** A quick 32-bit hash of a string, for hash maps and seeds (not for identity). */
export function hashString32(text: string, seed = 0): number {
  let h = (0x811c9dc5 ^ seed) | 0;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  }
  return fmix(h, 0x85ebca6b, 0xc2b2ae35) >>> 0;
}
