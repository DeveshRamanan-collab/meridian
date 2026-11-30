/**
 * Reads a zip archive through random access, entry by entry, without loading it whole.
 *
 * Apple's `export.zip` is written with data descriptors (general-purpose flag bit 3), so the
 * local file headers carry no sizes and a streaming unzipper cannot tell where an entry ends
 * (NOTES.md E8). This reader uses the central directory at the end of the archive, which
 * always has the sizes, and supports ZIP64 for archives and entries past 4 GB.
 *
 * Entry names come from an untrusted file. They are returned as text and never used as paths
 * by this module.
 */

import { Inflate } from "fflate";
import { crc32 } from "../util/sha256";

/** A file-like thing that can return any byte range. */
export interface ByteSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export interface ZipEntry {
  name: string;
  /** 0 = stored, 8 = deflate. Anything else cannot be read. */
  method: number;
  flags: number;
  crc32: number;
  compressedSize: number;
  size: number;
  /** Offset of the entry's local file header. */
  headerOffset: number;
  isDirectory: boolean;
}

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipError";
  }
}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;
const SIG_END64 = 0x06064b50;
const SIG_END64_LOCATOR = 0x07064b50;

const utf8 = new TextDecoder("utf-8");
const latin1 = new TextDecoder("latin1");

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function u64(v: DataView, at: number): number {
  const value = v.getUint32(at, true) + v.getUint32(at + 4, true) * 4294967296;
  if (!Number.isSafeInteger(value)) throw new ZipError("The archive uses sizes this app cannot represent.");
  return value;
}

/** Wraps bytes already in memory as a `ByteSource`. */
export function memorySource(bytes: Uint8Array): ByteSource {
  return {
    size: bytes.length,
    read: async (offset, length) => bytes.subarray(offset, Math.min(bytes.length, offset + length)),
  };
}

/** Wraps a `Blob` or `File` (read lazily, slice by slice) as a `ByteSource`. */
export function blobSource(blob: Blob): ByteSource {
  return {
    size: blob.size,
    read: async (offset, length) => new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer()),
  };
}

/** Lists the entries of a zip archive from its central directory. */
export async function readZipDirectory(source: ByteSource): Promise<ZipEntry[]> {
  const size = source.size;
  if (size < 22) throw new ZipError("This file is too small to be a zip archive.");
  const tailLength = Math.min(size, 22 + 65535 + 20);
  const tailStart = size - tailLength;
  const tail = await source.read(tailStart, tailLength);
  const tv = view(tail);
  let end = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === SIG_END && i + 22 + tv.getUint16(i + 20, true) <= tail.length) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new ZipError("No zip directory was found. The file may be cut short or not a zip archive.");

  let count = tv.getUint16(end + 10, true);
  let dirSize = tv.getUint32(end + 12, true);
  let dirOffset = tv.getUint32(end + 16, true);
  if (tv.getUint16(end + 4, true) !== 0 && tv.getUint16(end + 4, true) !== 0xffff) {
    throw new ZipError("Multi-part zip archives are not supported.");
  }

  if (count === 0xffff || dirSize === 0xffffffff || dirOffset === 0xffffffff) {
    const loc = end - 20;
    if (loc < 0 || tv.getUint32(loc, true) !== SIG_END64_LOCATOR) {
      throw new ZipError("The archive says it is ZIP64 but its ZIP64 directory is missing.");
    }
    const end64Offset = u64(tv, loc + 8);
    const end64 = await source.read(end64Offset, 56);
    const ev = view(end64);
    if (end64.length < 56 || ev.getUint32(0, true) !== SIG_END64) {
      throw new ZipError("The archive's ZIP64 directory is damaged.");
    }
    count = u64(ev, 32);
    dirSize = u64(ev, 40);
    dirOffset = u64(ev, 48);
  }

  if (dirOffset + dirSize > size) throw new ZipError("The zip directory points past the end of the file.");
  if (dirSize > 256 * 1024 * 1024) throw new ZipError("The zip directory is implausibly large.");
  const dir = await source.read(dirOffset, dirSize);
  if (dir.length < dirSize) throw new ZipError("The zip directory could not be read in full.");
  const dv = view(dir);
  const entries: ZipEntry[] = [];
  let at = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > dir.length || dv.getUint32(at, true) !== SIG_CENTRAL) {
      throw new ZipError("The zip directory is damaged.");
    }
    const flags = dv.getUint16(at + 8, true);
    const method = dv.getUint16(at + 10, true);
    const crc = dv.getUint32(at + 16, true);
    let compressedSize = dv.getUint32(at + 20, true);
    let uncompressed = dv.getUint32(at + 24, true);
    const nameLength = dv.getUint16(at + 28, true);
    const extraLength = dv.getUint16(at + 30, true);
    const commentLength = dv.getUint16(at + 32, true);
    let headerOffset = dv.getUint32(at + 42, true);
    const nameStart = at + 46;
    const extraStart = nameStart + nameLength;
    const next = extraStart + extraLength + commentLength;
    if (next > dir.length) throw new ZipError("The zip directory is damaged.");
    const nameBytes = dir.subarray(nameStart, extraStart);
    const name = (flags & 0x800 ? utf8 : looksUtf8(nameBytes) ? utf8 : latin1).decode(nameBytes);

    // ZIP64 extended information: present fields appear in a fixed order.
    for (let x = extraStart; x + 4 <= extraStart + extraLength; ) {
      const id = dv.getUint16(x, true);
      const len = dv.getUint16(x + 2, true);
      if (id === 0x0001) {
        let f = x + 4;
        if (uncompressed === 0xffffffff && f + 8 <= x + 4 + len) {
          uncompressed = u64(dv, f);
          f += 8;
        }
        if (compressedSize === 0xffffffff && f + 8 <= x + 4 + len) {
          compressedSize = u64(dv, f);
          f += 8;
        }
        if (headerOffset === 0xffffffff && f + 8 <= x + 4 + len) headerOffset = u64(dv, f);
      }
      x += 4 + len;
    }

    entries.push({
      name,
      method,
      flags,
      crc32: crc,
      compressedSize,
      size: uncompressed,
      headerOffset,
      isDirectory: name.endsWith("/"),
    });
    at = next;
  }
  return entries;
}

function looksUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

export interface ReadEntryOptions {
  /** Bytes of compressed data to request from the source at a time. Default 1 MB. */
  readBytes?: number;
  /** Checks the CRC-32 of the output against the directory. Default true. */
  verify?: boolean;
  signal?: { aborted: boolean };
}

/**
 * Streams the uncompressed bytes of one entry to `onData`, in order. `onData` may return a
 * promise to apply back-pressure. Rejects with `ZipError` if the entry is damaged, uses an
 * unsupported method, is encrypted, or fails its checksum.
 */
export async function readZipEntry(
  source: ByteSource,
  entry: ZipEntry,
  onData: (chunk: Uint8Array) => void | Promise<void>,
  options: ReadEntryOptions = {},
): Promise<void> {
  if (entry.flags & 0x1) throw new ZipError(`"${entry.name}" is encrypted.`);
  if (entry.method !== 0 && entry.method !== 8) {
    throw new ZipError(`"${entry.name}" uses compression method ${entry.method}, which is not supported.`);
  }
  const local = await source.read(entry.headerOffset, 30);
  const lv = view(local);
  if (local.length < 30 || lv.getUint32(0, true) !== SIG_LOCAL) {
    throw new ZipError(`"${entry.name}" has a damaged header.`);
  }
  const dataStart = entry.headerOffset + 30 + lv.getUint16(26, true) + lv.getUint16(28, true);
  if (dataStart + entry.compressedSize > source.size) {
    throw new ZipError(`"${entry.name}" runs past the end of the file. The archive may be cut short.`);
  }

  const readBytes = options.readBytes ?? 1 << 20;
  const verify = options.verify ?? true;
  let crc = 0;
  let produced = 0;
  let pending: Uint8Array[] = [];
  let failure: unknown = null;

  const inflater =
    entry.method === 8
      ? new Inflate((chunk) => {
          if (chunk.length > 0) pending.push(chunk);
        })
      : null;

  // Feed the inflater in small slices so one read cannot expand into a huge output buffer:
  // deflate expands at most about 1032 times, so a piece of output stays under 34 MB even for
  // a hostile archive, and around 1 MB for real export XML.
  const FEED = 32 * 1024;
  let remaining = entry.compressedSize;
  let offset = dataStart;
  if (remaining === 0 && inflater === null) return finish();

  while (remaining > 0) {
    if (options.signal?.aborted) throw new ZipError("Reading was cancelled.");
    const want = Math.min(readBytes, remaining);
    const piece = await source.read(offset, want);
    if (piece.length !== want) throw new ZipError(`"${entry.name}" could not be read in full.`);
    offset += want;
    remaining -= want;
    if (inflater === null) {
      await emit(piece);
      continue;
    }
    for (let at = 0; at < piece.length; at += FEED) {
      const last = remaining === 0 && at + FEED >= piece.length;
      try {
        inflater.push(piece.subarray(at, Math.min(piece.length, at + FEED)), last);
      } catch (error) {
        failure = error;
      }
      if (failure !== null) {
        throw new ZipError(`"${entry.name}" is damaged and could not be decompressed.`);
      }
      const ready = pending;
      pending = [];
      for (const chunk of ready) await emit(chunk);
    }
  }
  return finish();

  async function emit(chunk: Uint8Array): Promise<void> {
    produced += chunk.length;
    if (produced > entry.size) {
      throw new ZipError(`"${entry.name}" is larger than the archive says. The archive is damaged.`);
    }
    if (verify) crc = crc32(chunk, crc);
    await onData(chunk);
  }

  function finish(): void {
    if (produced !== entry.size) {
      throw new ZipError(`"${entry.name}" decompressed to ${produced} bytes; the archive says ${entry.size}.`);
    }
    if (verify && crc !== entry.crc32) throw new ZipError(`"${entry.name}" failed its checksum.`);
  }
}

/** Reads one whole entry into memory. Use only for small entries. */
export async function readZipEntryBytes(source: ByteSource, entry: ZipEntry, limit = 64 << 20): Promise<Uint8Array> {
  if (entry.size > limit) throw new ZipError(`"${entry.name}" is larger than ${limit} bytes.`);
  const out = new Uint8Array(entry.size);
  let at = 0;
  await readZipEntry(source, entry, (chunk) => {
    if (at + chunk.length > out.length) throw new ZipError(`"${entry.name}" is larger than the archive says.`);
    out.set(chunk, at);
    at += chunk.length;
  });
  return out;
}
