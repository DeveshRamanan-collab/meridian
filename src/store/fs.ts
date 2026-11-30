/**
 * The vault's view of a file system (NOTES.md S15, PLAN.md 17.1 and 17.7).
 *
 * The store reads and writes the vault only through this interface, so the same code runs
 * against the Mac's `desktop.fs` (in `src/platform`), OPFS in a browser, Node in tests and
 * plain memory. Paths are relative to the vault root and use `/`. The store never builds a
 * path from untrusted text: every name it writes is a snapshot id, a digest or a fixed name.
 *
 * `remove` exists only so a staged import can be discarded and an outdated derived cache can be
 * dropped. Implementations refuse it outside `staging/` and `derived/`, which hold only what the
 * app itself rebuilds from the snapshots, so the rule "the app deletes nothing of the user's"
 * stays true by construction (NOTES.md D9).
 */

export interface VaultFs {
  /** The whole file, or null when it does not exist. */
  readFile(path: string): Promise<Uint8Array | null>;
  /** Writes the whole file, creating parent folders. Not atomic: use `writeAtomic`. */
  writeFile(path: string, data: Uint8Array): Promise<void>;
  /** Appends to a file, creating it and its parent folders when missing. */
  appendFile(path: string, data: Uint8Array): Promise<void>;
  /** Renames a file or folder, replacing a file at `to`. */
  rename(from: string, to: string): Promise<void>;
  /** Names directly inside a folder; empty when the folder does not exist. */
  list(dir: string): Promise<string[]>;
  exists(path: string): Promise<boolean>;
  /** Removes a file or folder tree. Only paths under `staging/` and `derived/` are allowed. */
  remove(path: string): Promise<void>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Writes `path.tmp` and renames it over `path`, so a reader sees the old file or the new one. */
export async function writeAtomic(fs: VaultFs, path: string, data: Uint8Array | string): Promise<void> {
  const bytes = typeof data === "string" ? encoder.encode(data) : data;
  await fs.writeFile(`${path}.tmp`, bytes);
  await fs.rename(`${path}.tmp`, path);
}

export async function readText(fs: VaultFs, path: string): Promise<string | null> {
  const bytes = await fs.readFile(path);
  return bytes === null ? null : decoder.decode(bytes);
}

export async function readJson<T>(fs: VaultFs, path: string): Promise<T | null> {
  const text = await readText(fs, path);
  return text === null ? null : (JSON.parse(text) as T);
}

export function assertRemovable(path: string): void {
  const clean = normalize(path);
  if (!(clean.startsWith("staging/") || clean.startsWith("derived/")) || clean.split("/").includes("..")) {
    throw new Error(`EPERM: the vault only removes its own staging and derived files, not "${path}"`);
  }
}

export function normalize(path: string): string {
  const parts: string[] = [];
  for (const p of path.split("/")) {
    if (p === "" || p === ".") continue;
    if (p === "..") throw new Error(`EINVAL: ".." is not allowed in vault paths ("${path}")`);
    parts.push(p);
  }
  return parts.join("/");
}

/** A vault held in memory: for tests, and for a browser with no persistent storage. */
export class MemoryFs implements VaultFs {
  readonly files = new Map<string, Uint8Array>();
  /** Counts of calls, so tests can check how much a weekly import touches. */
  readonly calls = { readFile: 0, writeFile: 0, appendFile: 0, rename: 0, list: 0, remove: 0, bytesWritten: 0 };

  async readFile(path: string): Promise<Uint8Array | null> {
    this.calls.readFile++;
    const f = this.files.get(normalize(path));
    return f === undefined ? null : f.slice();
  }

  async writeFile(path: string, data: Uint8Array): Promise<void> {
    this.calls.writeFile++;
    this.calls.bytesWritten += data.length;
    this.files.set(normalize(path), data.slice());
  }

  async appendFile(path: string, data: Uint8Array): Promise<void> {
    this.calls.appendFile++;
    this.calls.bytesWritten += data.length;
    const key = normalize(path);
    const old = this.files.get(key);
    if (old === undefined) {
      this.files.set(key, data.slice());
      return;
    }
    const joined = new Uint8Array(old.length + data.length);
    joined.set(old);
    joined.set(data, old.length);
    this.files.set(key, joined);
  }

  async rename(from: string, to: string): Promise<void> {
    this.calls.rename++;
    const a = normalize(from);
    const b = normalize(to);
    const file = this.files.get(a);
    if (file !== undefined) {
      this.files.delete(a);
      this.files.set(b, file);
      return;
    }
    const prefix = `${a}/`;
    let moved = 0;
    for (const [k, v] of [...this.files]) {
      if (k.startsWith(prefix)) {
        this.files.delete(k);
        this.files.set(`${b}/${k.slice(prefix.length)}`, v);
        moved++;
      }
    }
    if (moved === 0) throw new Error(`ENOENT: no such file "${from}"`);
  }

  async list(dir: string): Promise<string[]> {
    this.calls.list++;
    const d = normalize(dir);
    const prefix = d === "" ? "" : `${d}/`;
    const names = new Set<string>();
    for (const k of this.files.keys()) {
      if (k.startsWith(prefix)) names.add(k.slice(prefix.length).split("/")[0]!);
    }
    return [...names].sort();
  }

  async exists(path: string): Promise<boolean> {
    const p = normalize(path);
    if (this.files.has(p)) return true;
    const prefix = `${p}/`;
    for (const k of this.files.keys()) if (k.startsWith(prefix)) return true;
    return false;
  }

  async remove(path: string): Promise<void> {
    assertRemovable(path);
    this.calls.remove++;
    const p = normalize(path);
    this.files.delete(p);
    const prefix = `${p}/`;
    for (const k of [...this.files.keys()]) if (k.startsWith(prefix)) this.files.delete(k);
  }

  totalBytes(prefix = ""): number {
    let n = 0;
    for (const [k, v] of this.files) if (k.startsWith(prefix)) n += v.length;
    return n;
  }
}
