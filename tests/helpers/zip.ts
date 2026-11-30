import { deflateSync } from "fflate";
import { crc32 } from "@/util/sha256";

export interface ZipFixtureFile {
  name: string;
  data: Uint8Array;
  /** Store without compression. */
  stored?: boolean;
}

export interface ZipFixtureOptions {
  /**
   * Write sizes and CRC after each entry's data and zeros in its local header, the way
   * Apple's exporter does (general-purpose flag bit 3).
   */
  dataDescriptors?: boolean;
  /** Write ZIP64 records and extra fields even though nothing needs them. */
  zip64?: boolean;
  comment?: string;
}

/** Builds a zip archive in memory, for tests. Not a general-purpose writer. */
export function makeZip(files: ZipFixtureFile[], options: ZipFixtureOptions = {}): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const push = (bytes: Uint8Array) => {
    parts.push(bytes);
    offset += bytes.length;
  };
  for (const file of files) {
    const name = encoder.encode(file.name);
    const body = file.stored ? file.data : deflateSync(file.data, { level: 6 });
    const crc = crc32(file.data);
    const flags = 0x800 | (options.dataDescriptors ? 0x8 : 0);
    const method = file.stored ? 0 : 8;
    const headerOffset = offset;

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, flags, true);
    local.setUint16(8, method, true);
    local.setUint32(14, options.dataDescriptors ? 0 : crc, true);
    local.setUint32(18, options.dataDescriptors ? 0 : body.length, true);
    local.setUint32(22, options.dataDescriptors ? 0 : file.data.length, true);
    local.setUint16(26, name.length, true);
    push(new Uint8Array(local.buffer));
    push(name);
    push(body);
    if (options.dataDescriptors) {
      const dd = new DataView(new ArrayBuffer(16));
      dd.setUint32(0, 0x08074b50, true);
      dd.setUint32(4, crc, true);
      dd.setUint32(8, body.length, true);
      dd.setUint32(12, file.data.length, true);
      push(new Uint8Array(dd.buffer));
    }

    const extra = options.zip64 ? 28 : 0;
    const dir = new DataView(new ArrayBuffer(46 + name.length + extra));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, 45, true);
    dir.setUint16(6, 45, true);
    dir.setUint16(8, flags, true);
    dir.setUint16(10, method, true);
    dir.setUint32(16, crc, true);
    dir.setUint32(20, options.zip64 ? 0xffffffff : body.length, true);
    dir.setUint32(24, options.zip64 ? 0xffffffff : file.data.length, true);
    dir.setUint16(28, name.length, true);
    dir.setUint16(30, extra, true);
    dir.setUint32(42, options.zip64 ? 0xffffffff : headerOffset, true);
    new Uint8Array(dir.buffer).set(name, 46);
    if (options.zip64) {
      const x = 46 + name.length;
      dir.setUint16(x, 0x0001, true);
      dir.setUint16(x + 2, 24, true);
      dir.setBigUint64(x + 4, BigInt(file.data.length), true);
      dir.setBigUint64(x + 12, BigInt(body.length), true);
      dir.setBigUint64(x + 20, BigInt(headerOffset), true);
    }
    central.push(new Uint8Array(dir.buffer));
  }

  const dirOffset = offset;
  let dirSize = 0;
  for (const c of central) {
    push(c);
    dirSize += c.length;
  }
  if (options.zip64) {
    const end64 = new DataView(new ArrayBuffer(56));
    end64.setUint32(0, 0x06064b50, true);
    end64.setBigUint64(4, 44n, true);
    end64.setUint16(12, 45, true);
    end64.setUint16(14, 45, true);
    end64.setBigUint64(24, BigInt(files.length), true);
    end64.setBigUint64(32, BigInt(files.length), true);
    end64.setBigUint64(40, BigInt(dirSize), true);
    end64.setBigUint64(48, BigInt(dirOffset), true);
    const end64Offset = offset;
    push(new Uint8Array(end64.buffer));
    const locator = new DataView(new ArrayBuffer(20));
    locator.setUint32(0, 0x07064b50, true);
    locator.setBigUint64(8, BigInt(end64Offset), true);
    locator.setUint32(16, 1, true);
    push(new Uint8Array(locator.buffer));
  }
  const comment = encoder.encode(options.comment ?? "");
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, options.zip64 ? 0xffff : files.length, true);
  end.setUint16(10, options.zip64 ? 0xffff : files.length, true);
  end.setUint32(12, options.zip64 ? 0xffffffff : dirSize, true);
  end.setUint32(16, options.zip64 ? 0xffffffff : dirOffset, true);
  end.setUint16(20, comment.length, true);
  push(new Uint8Array(end.buffer));
  push(comment);

  const out = new Uint8Array(offset);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
