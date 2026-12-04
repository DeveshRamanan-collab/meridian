/**
 * The vault's format stamp and upgrade runner (src/store/format.ts, NOTES.md S49 to S52): a new
 * vault is stamped, an unstamped one is stamped and nothing else changes, a vault saved by a
 * newer Meridian is refused with nothing read past the stamp and nothing written, upgrade steps
 * run in order behind copies and a failure leaves the old stamp, and restore of a backup from
 * before the stamp still opens. Synthetic data only.
 */
import { createHash } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { MeridianCore } from "@/contracts";
import { cacheDir, decodeBundle, encodeBundle, readDerivedCache, writeDerivedCache } from "@/derive/cache";
import { DEFAULT_DERIVE_SETTINGS, deriveSnapshot } from "@/derive/derive";
import { FORMAT_FILE, formatProblemOf, NEWER_BACKUP_SENTENCE, NEWER_FORMAT_SENTENCE, openVaultFormat, UPGRADES, VAULT_FORMAT, WRITTEN_BY, type UpgradeStep } from "@/store/format";
import { MemoryFs } from "@/store/fs";
import { importArchive } from "@/store/importer";
import { Vault } from "@/store/vault";
import { backupVault, restoreVault } from "@/workers/core/backup";
import { openMeridian } from "@/workers/core/meridian";
import { waitForHello } from "@/workers/rpc";
import { generate } from "../../tools/generate/index";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const g = generate("tiny", 0, { format: "zip", seed: 3 });
const NOW = g.truth.snapshot.exportDate + 3600;
const enc = new TextEncoder();
const dec = new TextDecoder();

/** Every file's path and SHA-256: the whole state of an in-memory vault. */
function hashes(fs: MemoryFs): Record<string, string> {
  return Object.fromEntries([...fs.files].sort(([a], [b]) => a.localeCompare(b)).map(([p, b]) => [p, createHash("sha256").update(b).digest("hex")]));
}
const stampOf = (fs: MemoryFs) => JSON.parse(dec.decode(fs.files.get(FORMAT_FILE)!));
const setJson = (fs: MemoryFs, path: string, v: unknown) => fs.files.set(path, enc.encode(JSON.stringify(v)));

async function importedCore(fs: MemoryFs, backups?: MemoryFs): Promise<MeridianCore> {
  const core = await openMeridian({ fs, now: () => NOW, zone: "Australia/Sydney", ...(backups ? { backups } : {}) });
  const r = await core.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(g.bytes)]), name: "export.zip" }).done;
  expect(r.outcome).toBe("published");
  return core;
}

describe("format stamp", () => {
  it("is written when a vault is created, and no upgrade steps exist today", async () => {
    expect(VAULT_FORMAT).toBe(1);
    expect(UPGRADES).toEqual([]);
    const fs = new MemoryFs();
    await openMeridian({ fs, now: () => NOW });
    expect(stampOf(fs)).toEqual({ format: 1, writtenBy: WRITTEN_BY, createdAt: NOW });
    expect(WRITTEN_BY).toMatch(/^meridian \d+\.\d+\.\d+/);
  });

  it("is written on the first open of an unstamped vault, and nothing else changes", async () => {
    const fs = new MemoryFs();
    const core = await importedCore(fs);
    const head = (await core.vault.info()).head;
    fs.files.delete(FORMAT_FILE); // a vault written before the stamp existed
    const before = hashes(fs);
    const r = await openVaultFormat(fs, { now: NOW + 60 });
    expect(r).toEqual({ from: 1, to: 1, stamped: true, ran: [] });
    const after = hashes(fs);
    expect(after[FORMAT_FILE]).toBeDefined();
    delete after[FORMAT_FILE];
    expect(after).toEqual(before);
    expect(stampOf(fs)).toEqual({ format: 1, writtenBy: WRITTEN_BY, createdAt: NOW + 60 });
    // A stamped vault of the current format opens with no write at all.
    const writes = fs.calls.writeFile + fs.calls.rename + fs.calls.appendFile;
    expect(await openVaultFormat(fs, { now: NOW + 120 })).toEqual({ from: 1, to: 1, stamped: false, ran: [] });
    expect(fs.calls.writeFile + fs.calls.rename + fs.calls.appendFile).toBe(writes);
    // And the whole core opens it as before.
    const again = await openMeridian({ fs, now: () => NOW + 180 });
    expect((await again.vault.info()).head).toBe(head);
    expect(stampOf(fs).createdAt).toBe(NOW + 60);
  });
});

describe("a vault saved by a newer Meridian", () => {
  let base: MemoryFs;
  beforeAll(async () => {
    base = new MemoryFs();
    await importedCore(base);
  });

  const copy = () => {
    const fs = new MemoryFs();
    for (const [p, b] of base.files) fs.files.set(p, b.slice());
    return fs;
  };

  async function expectRefused(fs: MemoryFs, found: number) {
    const before = hashes(fs);
    const listing = [...fs.files.keys()].sort();
    const calls = { ...fs.calls };
    const err = await openMeridian({ fs, now: () => NOW + 3600 }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toEqual({ code: "storage_unavailable", message: NEWER_FORMAT_SENTENCE, detail: { kind: "newer_format", found, supported: 1 } });
    expect(formatProblemOf(err)).toEqual({ kind: "newer_format", found, supported: 1 });
    expect([...fs.files.keys()].sort()).toEqual(listing);
    expect(hashes(fs)).toEqual(before);
    // Nothing written, moved or removed, and nothing read past the stamp and vault.json.
    expect(fs.calls.writeFile).toBe(calls.writeFile);
    expect(fs.calls.appendFile).toBe(calls.appendFile);
    expect(fs.calls.rename).toBe(calls.rename);
    expect(fs.calls.remove).toBe(calls.remove);
    expect(fs.calls.list).toBe(calls.list);
    expect(fs.calls.readFile - calls.readFile).toBeLessThanOrEqual(2);
  }

  it("is refused with a plain sentence and nothing in it changes", async () => {
    const fs = copy();
    setJson(fs, FORMAT_FILE, { format: 2, writtenBy: "meridian 2.0.0", createdAt: NOW });
    await expectRefused(fs, 2);
  });

  it("is refused the same way when only its vault.json schema is newer", async () => {
    const fs = copy();
    setJson(fs, "vault.json", { schema: 3, manifestSchema: 1 });
    await expectRefused(fs, 2);
  });

  it("is refused by the store itself too", async () => {
    const fs = copy();
    setJson(fs, "vault.json", { schema: 3, manifestSchema: 1 });
    await expect(Vault.open(fs)).rejects.toMatchObject({ code: "storage_unavailable", detail: { kind: "newer_format" } });
  });

  it("reaches the page as the same sentence and kind through the worker's start message", async () => {
    const { port1, port2 } = new MessageChannel();
    const hello = waitForHello(port1, 5_000);
    port2.postMessage({ t: "fatal", message: NEWER_FORMAT_SENTENCE, detail: { kind: "newer_format", found: 2, supported: 1 } });
    await expect(hello).rejects.toEqual({ code: "storage_unavailable", message: NEWER_FORMAT_SENTENCE, detail: { kind: "newer_format", found: 2, supported: 1 } });
    port1.close();
  });

  it("refuses a damaged stamp without writing", async () => {
    const fs = copy();
    fs.files.set(FORMAT_FILE, enc.encode("{not json"));
    const before = hashes(fs);
    await expect(openMeridian({ fs, now: () => NOW })).rejects.toMatchObject({ code: "storage_unavailable", message: expect.stringContaining("format file is damaged") });
    expect(hashes(fs)).toEqual(before);
  });
});

describe("upgrade runner", () => {
  /** A vault of format 1 with two files the fake steps change. */
  function oldVault(stamped: boolean): MemoryFs {
    const fs = new MemoryFs();
    if (stamped) setJson(fs, FORMAT_FILE, { format: 1, writtenBy: "meridian 0.1.0", createdAt: 100 });
    setJson(fs, "vault.json", { schema: 2, manifestSchema: 1 });
    setJson(fs, "stores/a.json", { v: 1 });
    setJson(fs, "stores/b/one.json", { v: 1 });
    setJson(fs, "stores/c.json", { untouched: true });
    return fs;
  }
  const order: string[] = [];
  const step = (from: number, to: number, touches: string[], run: (fs: MemoryFs) => Promise<void>): UpgradeStep => ({
    from,
    to,
    touches,
    run: async (fs) => {
      order.push(`${from}-${to}`);
      await run(fs as MemoryFs);
    },
  });
  const one = step(1, 2, ["stores/a.json"], async (fs) => void setJson(fs, "stores/a.json", { v: 2 }));
  const two = step(2, 3, ["stores/b", "stores/a.json"], async (fs) => {
    setJson(fs, "stores/b/one.json", { v: 3 });
    setJson(fs, "stores/a.json", { v: 3 });
  });

  it("runs the steps in order, copies what each touches first, and stamps only at the end", async () => {
    order.length = 0;
    const fs = oldVault(true);
    // Listed out of order: the runner follows the formats, not the list.
    const r = await openVaultFormat(fs, { now: 500, current: 3, steps: [two, one] });
    expect(order).toEqual(["1-2", "2-3"]);
    expect(r).toEqual({ from: 1, to: 3, stamped: false, ran: ["1-2", "2-3"] });
    expect(stampOf(fs)).toEqual({ format: 3, writtenBy: WRITTEN_BY, createdAt: 100, upgradedAt: 500 });
    expect(JSON.parse(dec.decode(fs.files.get("upgrades/1-2/files/stores/a.json")!))).toEqual({ v: 1 });
    expect(JSON.parse(dec.decode(fs.files.get("upgrades/1-2/files/format.json")!)).format).toBe(1);
    expect(JSON.parse(dec.decode(fs.files.get("upgrades/2-3/files/stores/a.json")!))).toEqual({ v: 2 });
    expect(JSON.parse(dec.decode(fs.files.get("upgrades/2-3/files/stores/b/one.json")!))).toEqual({ v: 1 });
    expect(JSON.parse(dec.decode(fs.files.get("upgrades/2-3/files.json")!))).toEqual(["format.json", "stores/b/one.json", "stores/a.json"]);
    expect(JSON.parse(dec.decode(fs.files.get("journal/migrations.jsonl")!).trim())).toEqual({ at: 500, from: 1, to: 3, steps: ["1-2", "2-3"], writtenBy: WRITTEN_BY });
    // Opening again runs nothing.
    order.length = 0;
    expect((await openVaultFormat(fs, { now: 600, current: 3, steps: [one, two] })).ran).toEqual([]);
    expect(order).toEqual([]);
  });

  it("upgrades an unstamped vault from format 1", async () => {
    order.length = 0;
    const fs = oldVault(false);
    const r = await openVaultFormat(fs, { now: 500, current: 2, steps: [one] });
    expect(r).toEqual({ from: 1, to: 2, stamped: true, ran: ["1-2"] });
    expect(stampOf(fs)).toEqual({ format: 2, writtenBy: WRITTEN_BY, createdAt: 500, upgradedAt: 500 });
  });

  it("leaves the old stamp and puts the changed files back when a step fails halfway", async () => {
    order.length = 0;
    const fs = oldVault(true);
    const before = hashes(fs);
    const broken = step(2, 3, ["stores/b"], async (fs) => {
      setJson(fs, "stores/b/one.json", { v: "half" });
      throw new Error("The disk is full.");
    });
    const err = await openVaultFormat(fs, { now: 500, current: 3, steps: [one, broken] }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(order).toEqual(["1-2", "2-3"]);
    expect(err).toMatchObject({ code: "storage_unavailable", detail: { kind: "upgrade_failed", from: 1, to: 3, restored: true } });
    expect((err as { message: string }).message).toMatch(/^Meridian could not update this vault to its new format, so it put the vault back as it was and did not open it\. The disk is full\.$/);
    // Every file that was there is back byte for byte, the stamp included; only the copies were added.
    const after = hashes(fs);
    for (const [p, h] of Object.entries(before)) expect(after[p]).toBe(h);
    expect(Object.keys(after).filter((p) => !(p in before)).every((p) => p.startsWith("upgrades/"))).toBe(true);
    expect(stampOf(fs).format).toBe(1);
    expect(fs.files.has("journal/migrations.jsonl")).toBe(false);
  });

  it("changes nothing when there is no step from the vault's format", async () => {
    const fs = oldVault(true);
    const before = hashes(fs);
    await expect(openVaultFormat(fs, { now: 500, current: 3, steps: [one] })).rejects.toMatchObject({ code: "internal", message: expect.stringContaining("from format 2") });
    expect(hashes(fs)).toEqual(before);
  });
});

describe("restore", () => {
  it("opens a backup taken before the vault was stamped, and stamps it format 1", async () => {
    const fs = new MemoryFs();
    const backups = new MemoryFs();
    const core = await importedCore(fs, backups);
    const head = (await core.vault.info()).head;
    // A backup of a vault from before the stamp: no format.json in it.
    fs.files.delete(FORMAT_FILE);
    const b = await core.vault.backup("before-stamp").done;
    expect(backups.files.has("before-stamp/files/format.json")).toBe(false);
    // The vault is stamped again (and could be a later format) before the restore.
    setJson(fs, FORMAT_FILE, { format: 1, writtenBy: WRITTEN_BY, createdAt: NOW + 999 });
    const info = await core.vault.restore(b.path).done;
    expect(info.head).toBe(head);
    expect(stampOf(fs).format).toBe(1);
    expect(stampOf(fs)).toEqual({ format: 1, writtenBy: "a backup from before the format stamp", createdAt: NOW }); // the backup's own time
    // And the restored vault opens in a new core.
    const again = await openMeridian({ fs, now: () => NOW + 60 });
    expect((await again.vault.info()).head).toBe(head);
  });

  it("refuses a backup saved by a newer Meridian before writing anything", async () => {
    const newer = new MemoryFs();
    await importedCore(newer);
    setJson(newer, FORMAT_FILE, { format: 2, writtenBy: "meridian 2.0.0", createdAt: NOW });
    const backups = new MemoryFs();
    const b = await backupVault(newer, backups, { name: "from-later", now: NOW });
    const fs = new MemoryFs();
    await importedCore(fs);
    const before = hashes(fs);
    const err = await restoreVault(backups, b.path, fs).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toEqual({ code: "invalid_query", message: NEWER_BACKUP_SENTENCE, detail: { kind: "newer_format", found: 2, supported: 1 } });
    expect(hashes(fs)).toEqual(before);
  });
});

describe("derived cache", () => {
  it("is not read when it was written by another cache format or derive version", async () => {
    const fs = new MemoryFs();
    const vault = await Vault.open(fs);
    const receipt = await importArchive(vault, {
      source: { size: g.bytes.length, read: async (o: number, l: number) => g.bytes.subarray(o, Math.min(g.bytes.length, o + l)) },
      name: "export.zip",
      importedAt: NOW,
    });
    const settings = DEFAULT_DERIVE_SETTINGS;
    const d = await deriveSnapshot(vault, receipt.snapshot!, settings);
    await writeDerivedCache(fs, d);
    expect(await readDerivedCache(fs, d.snapshot, settings)).not.toBeNull();
    const path = `${cacheDir(d.snapshot, settings)}/core.bin`;
    const original = fs.files.get(path)!;
    const { meta, arrays } = decodeBundle(original);
    const rewrite = (patch: Record<string, unknown>) => fs.files.set(path, encodeBundle({ ...(meta as object), ...patch }, Object.fromEntries(arrays)));
    rewrite({ version: "derive-0" });
    expect(await readDerivedCache(fs, d.snapshot, settings)).toBeNull();
    rewrite({ format: (meta as { format: number }).format + 1 });
    expect(await readDerivedCache(fs, d.snapshot, settings)).toBeNull();
    fs.files.set(path, original);
    expect(await readDerivedCache(fs, d.snapshot, settings)).not.toBeNull();
  });
});
