/**
 * The vault: published snapshots, their bucket objects, staging and the import journal
 * (PLAN.md 16.5 steps 8 and 17.1; NOTES.md S11).
 *
 * Layout under the vault root:
 *
 *   format.json                    the vault's format stamp, checked before anything else (format.ts, NOTES.md S49)
 *   vault.json                     schema
 *   HEAD                           the published snapshot id
 *   snapshots/<id>.json            manifests
 *   objects/packs/<name>.pack      immutable pack files: bucket objects back to back
 *   attachments/<ab>/<digest>.<ext>
 *   staging/<importId>/            packs and review state of an import not yet published
 *   journal/imports.jsonl          one receipt per line
 *
 * Objects are grouped into packs of a few megabytes because the Mac file API reads whole files
 * and every call crosses a process boundary (S11). Publishing is ordered so a crash at any
 * point leaves the previous snapshot intact: packs are renamed into place, the manifest is
 * written, then `HEAD` is replaced through `HEAD.tmp`. The published snapshots are `HEAD` and its
 * parents; `recover` takes back what an interrupted import left (NOTES.md S29).
 */

import type { ImportReceipt, SnapshotId } from "../contracts/types";
import { decodeElementBucket, decodeRecordBucket, type DecodedElementBucket, type DecodedRecordBucket } from "./codec";
import { readJson, readText, type VaultFs, writeAtomic } from "./fs";
import { newerFormatError, VAULT_FORMAT, VAULT_JSON_SCHEMA } from "./format";
import { assertSafeId, type BucketRef, MANIFEST_SCHEMA, type SnapshotManifest } from "./manifest";

export const VAULT_SCHEMA = VAULT_JSON_SCHEMA;
const PACK_DIR = "objects/packs";
const encoder = new TextEncoder();

export interface VaultOptions {
  /** Target size of a pack file. Default 4 MiB. */
  packBytes?: number;
  /** Pack files kept in memory after a read. Default 6. */
  cachePacks?: number;
}

export class Vault {
  private readonly manifests = new Map<SnapshotId, SnapshotManifest>();
  private readonly packCache = new Map<string, Uint8Array>();
  readonly packBytes: number;
  private readonly cachePacks: number;

  private constructor(readonly fs: VaultFs, opts: VaultOptions) {
    this.packBytes = opts.packBytes ?? 4 << 20;
    this.cachePacks = opts.cachePacks ?? 6;
  }

  /** Opens the vault at the root of `fs`, creating an empty one if there is none. */
  static async open(fs: VaultFs, opts: VaultOptions = {}): Promise<Vault> {
    const meta = await readJson<{ schema: number }>(fs, "vault.json");
    if (meta === null) {
      await writeAtomic(fs, "vault.json", JSON.stringify({ schema: VAULT_SCHEMA, manifestSchema: MANIFEST_SCHEMA }));
    } else if (meta.schema > VAULT_SCHEMA) {
      // The same refusal as a newer format stamp (NOTES.md S49): nothing has been written.
      throw newerFormatError(VAULT_FORMAT + 1);
    }
    return new Vault(fs, opts);
  }

  async head(): Promise<SnapshotId | null> {
    const text = await readText(this.fs, "HEAD");
    return text === null || text.trim() === "" ? null : text.trim();
  }

  async manifest(id: SnapshotId): Promise<SnapshotManifest> {
    const cached = this.manifests.get(id);
    if (cached) return cached;
    assertSafeId(id);
    const m = await readJson<SnapshotManifest>(this.fs, `snapshots/${id}.json`);
    if (m === null) throw Object.assign(new Error(`No snapshot ${id}`), { code: "not_found" });
    this.manifests.set(id, m);
    return m;
  }

  async headManifest(): Promise<SnapshotManifest | null> {
    const id = await this.head();
    return id === null ? null : this.manifest(id);
  }

  /**
   * The published snapshots, oldest first: HEAD and its parents. A manifest off that chain was
   * written by a publish that stopped before HEAD moved, so it is not a snapshot (NOTES.md S29).
   */
  async snapshots(): Promise<SnapshotManifest[]> {
    const out: SnapshotManifest[] = [];
    const seen = new Set<SnapshotId>();
    for (let id = await this.head(); id !== null && !seen.has(id); ) {
      seen.add(id);
      let m: SnapshotManifest;
      try {
        m = await this.manifest(id);
      } catch {
        break;
      }
      out.push(m);
      id = m.parent;
    }
    return out.reverse();
  }

  // ─────────────────────────────────────────────────────────── objects

  async readObject(ref: BucketRef, stagingDir?: string): Promise<Uint8Array> {
    let pack = this.packCache.get(ref.pack);
    if (pack === undefined) {
      assertSafeId(ref.pack);
      let bytes = await this.fs.readFile(`${PACK_DIR}/${ref.pack}.pack`);
      if (bytes === null && stagingDir !== undefined) bytes = await this.fs.readFile(`${stagingDir}/packs/${ref.pack}.pack`);
      if (bytes === null) throw new Error(`Missing pack file ${ref.pack}`);
      pack = bytes;
      this.packCache.set(ref.pack, pack);
      if (this.packCache.size > this.cachePacks) this.packCache.delete(this.packCache.keys().next().value!);
    }
    if (ref.offset + ref.length > pack.length) throw new Error(`Pack ${ref.pack} is shorter than its manifest says`);
    return pack.subarray(ref.offset, ref.offset + ref.length);
  }

  async readRecordBucket(ref: BucketRef, stagingDir?: string): Promise<DecodedRecordBucket> {
    const decoded = decodeRecordBucket(await this.readObject(ref, stagingDir));
    if (decoded.header.digest !== ref.digest) throw new Error("A bucket object does not match its manifest.");
    return decoded;
  }

  async readElementBucket(ref: BucketRef, stagingDir?: string): Promise<DecodedElementBucket> {
    return decodeElementBucket(await this.readObject(ref, stagingDir));
  }

  /** Starts writing packs for one import under `staging/<importId>/packs/`. */
  packWriter(importId: string, prefix = importId): PackWriter {
    assertSafeId(importId);
    assertSafeId(prefix);
    return new PackWriter(this.fs, `staging/${importId}/packs`, prefix, this.packBytes);
  }

  // ─────────────────────────────────────────────────────────── publishing

  /**
   * Publishes a staged snapshot: moves its packs into place, writes the manifest, then moves
   * HEAD. Each step is safe to interrupt.
   */
  async publish(manifest: SnapshotManifest, packs: string[], importId: string): Promise<void> {
    await this.place(manifest, packs, importId);
    const published: SnapshotManifest = { ...manifest, status: "published" };
    await writeAtomic(this.fs, `snapshots/${manifest.id}.json`, JSON.stringify(published));
    this.manifests.set(manifest.id, published);
    await writeAtomic(this.fs, "HEAD", manifest.id);
    // Published from here on: a staging folder left by a failure now is swept at the next open.
    await this.discardStaging(importId).catch(() => undefined);
  }

  /**
   * The first half of `publish`: moves a staged import's packs into place and makes its manifest
   * readable in this session only (not listed, not HEAD), so the snapshot can be derived before
   * it is published. `unplace` undoes it; `publish` finishes it.
   */
  async place(manifest: SnapshotManifest, packs: string[], importId: string): Promise<void> {
    assertSafeId(manifest.id);
    assertSafeId(importId);
    for (const p of packs) {
      assertSafeId(p);
      const from = `staging/${importId}/packs/${p}.pack`;
      if (await this.fs.exists(from)) await this.fs.rename(from, `${PACK_DIR}/${p}.pack`);
    }
    if (!this.manifests.has(manifest.id)) this.manifests.set(manifest.id, { ...manifest, status: "published" });
  }

  /**
   * Takes a placed snapshot back while HEAD has not moved to it: its manifest file, if `publish`
   * got as far as writing it, and its packs return to staging, to be discarded with it or decided
   * again (NOTES.md S29).
   */
  async unplace(manifest: SnapshotManifest, packs: string[], importId: string): Promise<void> {
    assertSafeId(manifest.id);
    assertSafeId(importId);
    if ((await this.snapshots()).some((m) => m.id === manifest.id)) return;
    this.manifests.delete(manifest.id);
    const file = `snapshots/${manifest.id}.json`;
    if (await this.fs.exists(file)) await this.fs.rename(file, `staging/${importId}/manifest.json`);
    for (const p of packs) {
      assertSafeId(p);
      this.packCache.delete(p);
      const at = `${PACK_DIR}/${p}.pack`;
      if (await this.fs.exists(at)) await this.fs.rename(at, `staging/${importId}/packs/${p}.pack`);
    }
  }

  async writeStagingJson(importId: string, name: string, value: unknown): Promise<void> {
    assertSafeId(importId);
    await writeAtomic(this.fs, `staging/${importId}/${name}`, JSON.stringify(value));
  }

  async readStagingJson<T>(importId: string, name: string): Promise<T | null> {
    assertSafeId(importId);
    return readJson<T>(this.fs, `staging/${importId}/${name}`);
  }

  async discardStaging(importId: string): Promise<void> {
    assertSafeId(importId);
    if (await this.fs.exists(`staging/${importId}`)) await this.fs.remove(`staging/${importId}`);
  }

  async stagedImports(): Promise<string[]> {
    return (await this.fs.list("staging")).filter((n) => n.startsWith("i_"));
  }

  /**
   * Puts the vault back in order after the app stopped part-way through an import or a publish
   * (NOTES.md S29). Run when the vault is opened, before anything reads it, and never while an
   * import is running. Published snapshots are never touched:
   *
   * - a manifest off HEAD's chain (the publish stopped before HEAD moved) goes back to its
   *   import's staging folder;
   * - packs of an import that is not published go back to its staging folder;
   * - a staging folder of a published import, or of an import that was not left waiting for a
   *   review, is removed;
   * - the derived cache of a snapshot that is not published is removed.
   *
   * Returns the vault paths it moved or removed.
   */
  async recover(): Promise<string[]> {
    const done: string[] = [];
    const chain = await this.snapshots();
    const published = new Set(chain.map((m) => m.id));
    const publishedImports = new Set(chain.map((m) => m.importId));

    for (const n of await this.fs.list("snapshots")) {
      if (!n.endsWith(".json") || published.has(n.slice(0, -5))) continue;
      const m = await readJson<SnapshotManifest>(this.fs, `snapshots/${n}`).catch(() => null);
      if (!m || typeof m.importId !== "string" || !/^i_[0-9A-Za-z_]+$/.test(m.importId)) continue;
      this.manifests.delete(n.slice(0, -5));
      await this.fs.rename(`snapshots/${n}`, `staging/${m.importId}/manifest.json`);
      done.push(`snapshots/${n}`);
    }

    const staged = (await this.stagedImports()).filter((id) => /^i_[0-9A-Za-z_]+$/.test(id));
    const unpublished = staged.filter((id) => !publishedImports.has(id));
    if (unpublished.length > 0) {
      for (const n of await this.fs.list(PACK_DIR)) {
        const owner = n.endsWith(".pack") ? unpublished.find((id) => n.startsWith(`${id}_`)) : undefined;
        if (owner === undefined) continue;
        this.packCache.delete(n.slice(0, -5));
        await this.fs.rename(`${PACK_DIR}/${n}`, `staging/${owner}/packs/${n}`);
        done.push(`${PACK_DIR}/${n}`);
      }
    }
    for (const id of staged) {
      if (publishedImports.has(id) || !(await this.fs.exists(`staging/${id}/review.json`))) {
        await this.fs.remove(`staging/${id}`);
        done.push(`staging/${id}`);
      }
    }

    for (const snap of await this.fs.list("derived")) {
      if (published.has(snap) || !/^[A-Za-z0-9_-]+$/.test(snap)) continue;
      await this.fs.remove(`derived/${snap}`);
      done.push(`derived/${snap}`);
    }
    return done;
  }

  // ─────────────────────────────────────────────────────────── attachments and journal

  /** Stores an attachment by content digest; returns its vault path. Existing files are kept. */
  async putAttachment(digest: string, ext: string, data: Uint8Array): Promise<string> {
    if (!/^[0-9a-f]{64}$/.test(digest) || !/^[a-z0-9]{1,8}$/.test(ext)) throw new Error("Bad attachment name");
    const path = `attachments/${digest.slice(0, 2)}/${digest}.${ext}`;
    if (!(await this.fs.exists(path))) await writeAtomic(this.fs, path, data);
    return path;
  }

  async appendReceipt(receipt: ImportReceipt): Promise<void> {
    await this.fs.appendFile("journal/imports.jsonl", encoder.encode(JSON.stringify(receipt) + "\n"));
  }

  /** Every receipt, oldest first. A later line for the same import replaces an earlier one. */
  async receipts(): Promise<ImportReceipt[]> {
    const text = await readText(this.fs, "journal/imports.jsonl");
    if (text === null) return [];
    const byId = new Map<string, ImportReceipt>();
    for (const line of text.split("\n")) {
      if (line.trim() === "") continue;
      try {
        const r = JSON.parse(line) as ImportReceipt;
        byId.delete(r.importId);
        byId.set(r.importId, r);
      } catch {
        // A line cut by a crash mid-append is skipped; the import it described never published.
      }
    }
    return [...byId.values()];
  }
}

/** Collects bucket objects into pack files of about `target` bytes. */
export class PackWriter {
  private parts: Uint8Array[] = [];
  private size = 0;
  private seq = 0;
  readonly packs: string[] = [];
  bytesWritten = 0;

  constructor(
    private readonly fs: VaultFs,
    private readonly dir: string,
    private readonly prefix: string,
    private readonly target: number,
  ) {}

  private current(): string {
    return `${this.prefix}_${String(this.seq).padStart(4, "0")}`;
  }

  /** Adds one object and returns where it will live. */
  async add(object: Uint8Array): Promise<{ pack: string; offset: number; length: number }> {
    if (this.size > 0 && this.size + object.length > this.target) await this.flush();
    const where = { pack: this.current(), offset: this.size, length: object.length };
    this.parts.push(object);
    this.size += object.length;
    return where;
  }

  async flush(): Promise<void> {
    if (this.size === 0) return;
    const out = new Uint8Array(this.size);
    let at = 0;
    for (const p of this.parts) {
      out.set(p, at);
      at += p.length;
    }
    const name = this.current();
    await this.fs.writeFile(`${this.dir}/${name}.pack`, out);
    this.packs.push(name);
    this.bytesWritten += out.length;
    this.parts = [];
    this.size = 0;
    this.seq++;
  }
}
