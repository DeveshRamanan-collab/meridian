/**
 * The vault folder on the Mac (PLAN.md 14, 17.1): the core's `VaultFs` over `desktop.fs`, rooted
 * at one folder. The page serves it to the core's worker (src/workers/fsrpc.ts), so the core
 * never touches `desktop` itself.
 *
 * It behaves as `MemoryFs` does, which the core is tested against: a missing file reads as
 * null, a missing folder lists as empty, parent folders are created on write, and `remove`
 * deletes only the vault's own rebuildable `staging/` and `derived/` folders. Every path is
 * relative to the root and may not climb out of it (`..` is refused). Finder's own files
 * (`.DS_Store`, `._name`) are left out of listings, so they never reach a backup.
 */
import { assertRemovable, normalize, type VaultFs } from "../store/fs";
import { errorCode, type DesktopFs } from "./desktop";

const MISSING = new Set(["ENOENT", "ENOTDIR", "EISDIR"]);
const FINDER = /^(\.DS_Store|\._.*)$/;

export class DesktopVaultFs implements VaultFs {
  /** Folders known to exist, so a burst of writes into one folder makes it once. */
  private readonly made = new Set<string>();

  constructor(
    private readonly fs: DesktopFs,
    /** The vault folder: absolute, or under the home folder as `~/...`. */
    readonly root: string,
  ) {
    if (!/^(~\/|\/)/.test(root) || root.split("/").includes("..")) throw new Error(`EINVAL: the vault folder must be an absolute path or start with ~/ ("${root}")`);
    this.root = root.replace(/\/+$/, "");
  }

  private full(path: string): string {
    const p = normalize(path);
    return p ? `${this.root}/${p}` : this.root;
  }

  private async parentOf(path: string): Promise<void> {
    const p = normalize(path);
    const cut = p.lastIndexOf("/");
    const dir = cut < 0 ? "" : p.slice(0, cut);
    if (this.made.has(dir)) return;
    await this.fs.mkdir(dir ? `${this.root}/${dir}` : this.root, { recursive: true });
    this.made.add(dir);
  }

  /** Runs a write; if its folder vanished since it was made (someone removed it), makes it again once. */
  private async writing(path: string, write: () => Promise<void>): Promise<void> {
    await this.parentOf(path);
    try {
      await write();
    } catch (e) {
      if (errorCode(e) !== "ENOENT") throw e;
      this.made.clear();
      await this.parentOf(path);
      await write();
    }
  }

  async readFile(path: string): Promise<Uint8Array | null> {
    try {
      const data: unknown = await this.fs.readFile(this.full(path));
      return data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBufferLike);
    } catch (e) {
      if (MISSING.has(errorCode(e))) return null;
      throw e;
    }
  }

  async writeFile(path: string, data: Uint8Array): Promise<void> {
    await this.writing(path, () => this.fs.writeFile(this.full(path), data));
  }

  async appendFile(path: string, data: Uint8Array): Promise<void> {
    await this.writing(path, () => this.fs.appendFile(this.full(path), data));
  }

  async rename(from: string, to: string): Promise<void> {
    await this.writing(to, () => this.fs.rename(this.full(from), this.full(to)));
  }

  async list(dir: string): Promise<string[]> {
    try {
      const entries = await this.fs.readdir(this.full(dir));
      return entries
        .map((e) => e.name)
        .filter((n) => !FINDER.test(n))
        .sort();
    } catch (e) {
      if (MISSING.has(errorCode(e))) return [];
      throw e;
    }
  }

  async exists(path: string): Promise<boolean> {
    return this.fs.exists(this.full(path));
  }

  async remove(path: string): Promise<void> {
    assertRemovable(path);
    await this.fs.rm(this.full(path), { recursive: true, force: true });
    this.made.clear();
  }
}
