import { createHash } from "node:crypto";
import { crc32 as zlibCrc32 } from "node:zlib";
import { describe, expect, it } from "vitest";
import { memorySource, readZipDirectory, readZipEntry, readZipEntryBytes, ZipError, type ByteSource } from "@/ingest/zip";
import { crc32, Sha256, sha256Hex } from "@/util/sha256";
import { makeZip } from "../helpers/zip";

const encoder = new TextEncoder();

function noise(n: number, seed = 1): Uint8Array {
  const out = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

/** Text that compresses well, like XML. */
function xmlish(n: number): Uint8Array {
  let s = "";
  for (let i = 0; s.length < n; i++) s += `<Record type="T" value="${i % 97}" startDate="2026-02-10 08:00:00 +1100"/>\n`;
  return encoder.encode(s.slice(0, n));
}

describe("SHA-256 and CRC-32", () => {
  it("matches the standard test vectors", () => {
    expect(sha256Hex(new Uint8Array(0))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex(encoder.encode("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(crc32(encoder.encode("123456789"))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0);
  });

  it("matches Node for every length around the block boundaries and for any chunking", () => {
    const data = noise(70000, 7);
    for (const n of [0, 1, 7, 8, 9, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000, 65535, 70000]) {
      const slice = data.subarray(0, n);
      expect(sha256Hex(slice), `sha length ${n}`).toBe(createHash("sha256").update(slice).digest("hex"));
      expect(crc32(slice), `crc length ${n}`).toBe(zlibCrc32(slice));
    }
    const whole = createHash("sha256").update(data).digest("hex");
    for (const step of [1, 3, 64, 100, 4096]) {
      const h = new Sha256();
      let c = 0;
      for (let at = 0; at < data.length; at += step) {
        const piece = data.subarray(at, Math.min(data.length, at + step));
        h.update(piece);
        c = crc32(piece, c);
      }
      expect(h.hex(), `step ${step}`).toBe(whole);
      expect(c).toBe(zlibCrc32(data));
    }
  });
});

describe("zip reader", () => {
  const files = [
    { name: "apple_health_export/", data: new Uint8Array(0), stored: true },
    { name: "apple_health_export/export.xml", data: xmlish(3_000_000) },
    { name: "apple_health_export/export_cda.xml", data: xmlish(1000) },
    { name: "apple_health_export/workout-routes/route_2026-02-11_7.01am.gpx", data: noise(5000), stored: true },
    { name: "apple_health_export/électro/ecg_2026-02-11.csv", data: encoder.encode("Name,Example\n") },
  ];

  async function readAll(source: ByteSource, readBytes?: number) {
    const entries = await readZipDirectory(source);
    const out: Record<string, Uint8Array> = {};
    for (const e of entries) {
      const chunks: Uint8Array[] = [];
      await readZipEntry(source, e, (c) => void chunks.push(c.slice()), { readBytes });
      const total = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
      let at = 0;
      for (const c of chunks) {
        total.set(c, at);
        at += c.length;
      }
      out[e.name] = total;
    }
    return { entries, out };
  }

  for (const [label, options] of [
    ["an ordinary archive", {}],
    ["an archive with data descriptors, as Apple writes them", { dataDescriptors: true }],
    ["a ZIP64 archive", { zip64: true }],
    ["a ZIP64 archive with data descriptors and a comment", { zip64: true, dataDescriptors: true, comment: "made for a test" }],
  ] as const) {
    it(`reads ${label}`, async () => {
      const zip = makeZip(files, options);
      const { entries, out } = await readAll(memorySource(zip), 70_000);
      expect(entries.map((e) => e.name)).toEqual(files.map((f) => f.name));
      expect(entries[0]!.isDirectory).toBe(true);
      expect(entries[1]).toMatchObject({ method: 8, size: 3_000_000, isDirectory: false });
      for (const f of files) expect(sha256Hex(out[f.name]!), f.name).toBe(sha256Hex(f.data));
    });
  }

  it("delivers a large entry in bounded pieces", async () => {
    // Half text, half noise, so it compresses about as well as real export XML does.
    const data = xmlish(20_000_000);
    const fill = noise(20_000_000, 3);
    for (let i = 0; i < data.length; i += 16) data[i] = 48 + (fill[i]! % 10);
    const zip = makeZip([{ name: "export.xml", data }], { dataDescriptors: true });
    expect(zip.length).toBeGreaterThan(500_000);
    const source = memorySource(zip);
    const [entry] = await readZipDirectory(source);
    let largest = 0;
    let total = 0;
    await readZipEntry(source, entry!, (chunk) => {
      largest = Math.max(largest, chunk.length);
      total += chunk.length;
    });
    expect(total).toBe(20_000_000);
    expect(largest).toBeLessThan(4 << 20);
  });

  it("waits for a slow consumer before reading on", async () => {
    const zip = makeZip([{ name: "a", data: xmlish(2_000_000) }]);
    const source = memorySource(zip);
    const [entry] = await readZipDirectory(source);
    let active = 0;
    let overlap = false;
    await readZipEntry(source, entry!, async () => {
      if (active > 0) overlap = true;
      active++;
      await new Promise((r) => setTimeout(r, 1));
      active--;
    }, { readBytes: 50_000 });
    expect(overlap).toBe(false);
  });

  it("refuses damaged archives with a message a person can act on", async () => {
    const good = makeZip([{ name: "export.xml", data: xmlish(200_000) }], { dataDescriptors: true });
    await expect(readZipDirectory(memorySource(good.subarray(0, good.length - 40)))).rejects.toThrow(ZipError);
    await expect(readZipDirectory(memorySource(new Uint8Array(10)))).rejects.toThrow(/too small/);
    await expect(readZipDirectory(memorySource(noise(5000)))).rejects.toThrow(/No zip directory/);

    // One flipped byte in the compressed data: either inflation fails or the checksum does.
    const flipped = good.slice();
    const insideData = 30 + "export.xml".length + 40;
    flipped[insideData] = flipped[insideData]! ^ 0x55;
    const source = memorySource(flipped);
    const [entry] = await readZipDirectory(source);
    await expect(readZipEntry(source, entry!, () => {})).rejects.toThrow(ZipError);

    const encrypted = makeZip([{ name: "a", data: xmlish(100) }]);
    const es = memorySource(encrypted);
    const [ee] = await readZipDirectory(es);
    await expect(readZipEntry(es, { ...ee!, flags: ee!.flags | 1 }, () => {})).rejects.toThrow(/encrypted/);
    await expect(readZipEntry(es, { ...ee!, method: 12 }, () => {})).rejects.toThrow(/not supported/);
    await expect(readZipEntryBytes(es, ee!, 10)).rejects.toThrow(/larger than/);
    // An entry that inflates to more than its directory entry says is stopped, not buffered.
    await expect(readZipEntry(es, { ...ee!, size: 10 }, () => {})).rejects.toThrow(/larger than the archive says/);
    expect(new TextDecoder().decode(await readZipEntryBytes(es, ee!))).toContain("<Record");
  });
});
