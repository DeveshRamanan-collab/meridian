/**
 * A streaming zip writer shaped like Apple's `export.zip`: every entry deflated, with
 * general-purpose flag bit 3 set, so local headers carry zeros and the sizes and CRC follow
 * the data in a data descriptor (NOTES.md E8). ZIP64 records are written where an entry or
 * the archive passes 4 GB. Pure: no Node APIs.
 */
import { Deflate } from "fflate";
import { crc32 } from "../../src/util/sha256";

export interface ZipInput {
  /** Path inside the archive. */
  name: string;
  chunks: Iterable<Uint8Array>;
  /** Write ZIP64 extra fields for this entry (needed when it may pass 4 GB). */
  zip64?: boolean;
}

export interface ZipOptions {
  /** DOS modification time of every entry, as wall-clock parts. */
  modified: { year: number; month: number; day: number; hour: number; minute: number; second: number };
  /** Deflate level, 1 to 9. Default 6. */
  level?: number;
  /** Flip bytes inside the deflate stream of this entry, to plant a corrupted archive. */
  corrupt?: { entry: string; at: number };
  /** Called with facts about each entry once it is written. */
  onEntry?: (e: { name: string; offset: number; compressed: number; size: number; crc: number; corruptedAt: number | null }) => void;
}

const enc = new TextEncoder();

interface Central {
  name: Uint8Array;
  crc: number;
  compressed: number;
  size: number;
  offset: number;
  zip64: boolean;
}

function u16(v: DataView, at: number, x: number): void {
  v.setUint16(at, x, true);
}
function u32(v: DataView, at: number, x: number): void {
  v.setUint32(at, x >>> 0, true);
}
function u64(v: DataView, at: number, x: number): void {
  v.setUint32(at, x % 4294967296, true);
  v.setUint32(at + 4, Math.floor(x / 4294967296), true);
}

const MAX32 = 0xffffffff;

/** Yields the archive's bytes. Entries are compressed one at a time as their chunks arrive. */
export function* zipStream(entries: Iterable<ZipInput>, opt: ZipOptions): Generator<Uint8Array> {
  const m = opt.modified;
  const dosTime = (m.hour << 11) | (m.minute << 5) | (m.second >> 1);
  const dosDate = ((m.year - 1980) << 9) | (m.month << 5) | m.day;
  const central: Central[] = [];
  let offset = 0;
  const flags = 0x0008 | 0x0800; // data descriptor, UTF-8 names

  for (const entry of entries) {
    const name = enc.encode(entry.name);
    const z64 = entry.zip64 === true;
    const local = new DataView(new ArrayBuffer(30 + name.length + (z64 ? 20 : 0)));
    u32(local, 0, 0x04034b50);
    u16(local, 4, z64 ? 45 : 20);
    u16(local, 6, flags);
    u16(local, 8, 8);
    u16(local, 10, dosTime);
    u16(local, 12, dosDate);
    // CRC and sizes are zero here; they follow the data.
    if (z64) {
      u32(local, 18, MAX32);
      u32(local, 22, MAX32);
    }
    u16(local, 26, name.length);
    u16(local, 28, z64 ? 20 : 0);
    const lb = new Uint8Array(local.buffer);
    lb.set(name, 30);
    if (z64) {
      u16(local, 30 + name.length, 0x0001);
      u16(local, 32 + name.length, 16);
    }
    const headerOffset = offset;
    yield lb;
    offset += lb.length;

    let crc = 0;
    let size = 0;
    let compressed = 0;
    const out: Uint8Array[] = [];
    const deflate = new Deflate({ level: (opt.level ?? 6) as 6 }, (chunk) => {
      out.push(chunk);
    });
    const corrupt = opt.corrupt && opt.corrupt.entry === entry.name ? opt.corrupt.at : -1;
    let corruptedAt: number | null = null;
    // One chunk is held back so that a short stream can still be damaged in its middle.
    let held: Uint8Array | null = null;
    const release = function* (final: boolean): Generator<Uint8Array> {
      for (const c of out) {
        if (held) {
          if (corrupt >= 0 && corruptedAt === null && compressed - held.length <= corrupt && corrupt + 8 <= compressed) {
            flip(held, corrupt - (compressed - held.length));
            corruptedAt = corrupt;
          }
          yield held;
          offset += held.length;
        }
        held = c;
        compressed += c.length;
      }
      out.length = 0;
      if (final && held) {
        if (corrupt >= 0 && corruptedAt === null) {
          const at = Math.max(0, Math.min(corrupt - (compressed - held.length), Math.floor(held.length / 2) - 4));
          flip(held, at);
          corruptedAt = compressed - held.length + at;
        }
        yield held;
        offset += held.length;
        held = null;
      }
    };
    for (const chunk of entry.chunks) {
      if (!chunk.length) continue;
      crc = crc32(chunk, crc);
      size += chunk.length;
      deflate.push(chunk, false);
      yield* release(false);
    }
    deflate.push(new Uint8Array(0), true);
    yield* release(true);

    const dd = new DataView(new ArrayBuffer(z64 ? 24 : 16));
    u32(dd, 0, 0x08074b50);
    u32(dd, 4, crc);
    if (z64) {
      u64(dd, 8, compressed);
      u64(dd, 16, size);
    } else {
      u32(dd, 8, compressed);
      u32(dd, 12, size);
    }
    yield new Uint8Array(dd.buffer);
    offset += dd.byteLength;
    central.push({ name, crc, compressed, size, offset: headerOffset, zip64: z64 || compressed >= MAX32 || size >= MAX32 || headerOffset >= MAX32 });
    opt.onEntry?.({ name: entry.name, offset: headerOffset, compressed, size, crc, corruptedAt });
  }

  const dirOffset = offset;
  for (const c of central) {
    const extra: number[] = [];
    if (c.zip64) {
      extra.push(c.size, c.compressed, c.offset);
    }
    const x = c.zip64 ? 4 + 8 * extra.length : 0;
    const v = new DataView(new ArrayBuffer(46 + c.name.length + x));
    u32(v, 0, 0x02014b50);
    u16(v, 4, c.zip64 ? 45 : 20);
    u16(v, 6, c.zip64 ? 45 : 20);
    u16(v, 8, flags);
    u16(v, 10, 8);
    u16(v, 12, dosTime);
    u16(v, 14, dosDate);
    u32(v, 16, c.crc);
    u32(v, 20, c.zip64 ? MAX32 : c.compressed);
    u32(v, 24, c.zip64 ? MAX32 : c.size);
    u16(v, 28, c.name.length);
    u16(v, 30, x);
    u32(v, 38, 0o100644 << 16);
    u32(v, 42, c.zip64 ? MAX32 : c.offset);
    const b = new Uint8Array(v.buffer);
    b.set(c.name, 46);
    if (c.zip64) {
      let at = 46 + c.name.length;
      u16(v, at, 0x0001);
      u16(v, at + 2, 8 * extra.length);
      at += 4;
      for (const e of extra) {
        u64(v, at, e);
        at += 8;
      }
    }
    yield b;
    offset += b.length;
  }
  const dirSize = offset - dirOffset;
  const need64 = central.length >= 0xffff || dirOffset >= MAX32 || dirSize >= MAX32 || central.some((c) => c.zip64);
  if (need64) {
    const e = new DataView(new ArrayBuffer(56));
    u32(e, 0, 0x06064b50);
    u64(e, 4, 44);
    u16(e, 12, 45);
    u16(e, 14, 45);
    u64(e, 24, central.length);
    u64(e, 32, central.length);
    u64(e, 40, dirSize);
    u64(e, 48, dirOffset);
    const end64 = offset;
    yield new Uint8Array(e.buffer);
    offset += 56;
    const l = new DataView(new ArrayBuffer(20));
    u32(l, 0, 0x07064b50);
    u64(l, 8, end64);
    u32(l, 16, 1);
    yield new Uint8Array(l.buffer);
    offset += 20;
  }
  const end = new DataView(new ArrayBuffer(22));
  u32(end, 0, 0x06054b50);
  u16(end, 8, Math.min(central.length, 0xffff));
  u16(end, 10, Math.min(central.length, 0xffff));
  u32(end, 12, Math.min(dirSize, MAX32));
  u32(end, 16, Math.min(dirOffset, MAX32));
  yield new Uint8Array(end.buffer);
}

/** XOR eight bytes from `at` with a fixed pattern (the planted corruption). */
function flip(b: Uint8Array, at: number): void {
  for (let i = 0; i < 8 && at + i < b.length; i++) b[at + i] ^= 0x5a + i * 17;
}
