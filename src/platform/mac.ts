/**
 * Meridian on the Mac (PLAN.md 14, 17.1, B12, B13): where the vault lives, what protects it, and
 * backups sealed in encrypted disk images. The page opens this once full access is allowed and
 * passes `openVault()`'s result to `createCore()`; the core then reads and writes the vault
 * through the page (src/workers/fsrpc.ts) and never touches `desktop` itself.
 *
 *   ~/Library/Application Support/Meridian/
 *     vault/v2/              the vault, when FileVault protects the disk (or nothing does)
 *     backups/<name>/        a backup the core just wrote, until it is sealed in an image
 *     Vault.sparsebundle     the AES-256 volume, when FileVault is off and the person chose it
 *     Volume/                where that volume is mounted; then vault/ and backups/ live inside
 *
 * It also finds Health exports that arrive in Downloads (src/platform/downloads.ts).
 *
 * A backup leaves the Mac only as an AES-256 image whose passphrase is in the Keychain; the
 * unencrypted folder the core wrote is Meridian's own copy and is removed once the image has been
 * opened and checked against the backup's digest. Nothing of the person's is ever deleted here.
 */
import type { ImportInput } from "../contracts/clients";
import type { VaultInfo } from "../contracts/types";
import type { VaultFs } from "../store/fs";
import { sha256Hex } from "../util/sha256";
import { Commands } from "./commands";
import { accessState, errorCode, openDesktop, type Desktop } from "./desktop";
import { EXPORT_NAME, fileDigest, findExports, readExport, watchExports, type FoundExport, type WatchOptions } from "./downloads";
import { fileVaultState, type FileVaultState } from "./filevault";
import { attach, createBackupImage, createVolume, detach } from "./hdiutil";
import { Keychain } from "./keychain";
import { readAppleCalendar, type AppleCalendarResult } from "./calendar";
import { Speech } from "./speech";
import { DesktopVaultFs } from "./vaultfs";

export const APP_FOLDER = "Library/Application Support/Meridian";
const VOLUME_NAME = "Meridian";
const MARKER = ".meridian-volume";

/** What `createCore()` needs for the vault on this Mac. */
export interface MacVault {
  fs: VaultFs;
  backups: VaultFs;
  path: string;
  encrypted: VaultInfo["encrypted"];
  location: "desktop";
  persistent: true;
}

export interface SealedBackup {
  image: string;
  bytes: number;
}

/** A sealed backup image found in a folder, for the restore list. */
export interface BackupImage {
  /** Absolute path, for `openBackupImage`. */
  image: string;
  /** The backup's name (the file name without `.dmg`); untrusted text, shown as text only. */
  name: string;
  bytes: number;
  /** Last modified, UTC seconds. */
  modifiedAt: number;
}

/** The images `sealBackup` writes: `meridian-20261130-210500.dmg` and the like. */
export const BACKUP_IMAGE = /^meridian-[A-Za-z0-9 ._-]{0,120}\.dmg$/i;

export class MacPlatform {
  readonly commands: Commands;
  readonly keychain: Keychain;
  /** Reading aloud with `say` (the briefing's offline voice). */
  readonly speech: Speech;
  readonly appDir: string;
  private backupsRoot: string;

  constructor(
    readonly desktop: Desktop,
    /** The person's home folder, absolute. */
    readonly home: string,
  ) {
    this.commands = new Commands(desktop);
    this.keychain = new Keychain(this.commands);
    this.speech = new Speech(this.commands);
    this.appDir = `${home.replace(/\/+$/, "")}/${APP_FOLDER}`;
    this.backupsRoot = `${this.appDir}/backups`;
  }

  /** Apple Calendar's events over [from, to) (UTC seconds), for What if?'s calendar input. Only from a click: the first read asks macOS for Automation. */
  readCalendar(range: { from: number; to: number }): Promise<AppleCalendarResult> {
    return readAppleCalendar(this.commands, range);
  }

  private get bundle() {
    return `${this.appDir}/Vault.sparsebundle`;
  }
  private get mount() {
    return `${this.appDir}/Volume`;
  }

  fileVault(): Promise<FileVaultState> {
    return fileVaultState(this.commands);
  }

  /** Whether the vault's encrypted volume has been created on this Mac. */
  hasVolume(): Promise<boolean> {
    return this.desktop.fs.exists(this.bundle);
  }

  /**
   * Creates the AES-256 volume for a vault on a Mac without FileVault (PLAN.md 14). Its
   * passphrase is made here and kept in the Keychain. Call it before the first `openVault()`:
   * an existing vault folder is not moved into it.
   */
  async createVolume(size = "200g"): Promise<void> {
    if (await this.hasVolume()) return;
    const passphrase = await this.keychain.getOrCreate("vault-passphrase");
    await this.desktop.fs.mkdir(this.appDir, { recursive: true });
    await createVolume(this.commands, { bundle: this.bundle, passphrase, size, volumeName: VOLUME_NAME });
    await this.mountVolume();
    await this.desktop.fs.writeFile(`${this.mount}/${MARKER}`, "Meridian's encrypted volume\n", "utf8");
  }

  private async mountVolume(): Promise<void> {
    if (await this.desktop.fs.exists(`${this.mount}/${MARKER}`)) return;
    const passphrase = await this.keychain.get("vault-passphrase");
    if (!passphrase) throw new Error("EKEYCHAIN: the encrypted volume's passphrase is not in the Keychain");
    await this.desktop.fs.mkdir(this.mount, { recursive: true });
    await attach(this.commands, { image: this.bundle, passphrase, mountPoint: this.mount });
  }

  /** Opens the vault folder (mounting the encrypted volume first, where there is one) and says what protects it. */
  async openVault(): Promise<MacVault> {
    let base = this.appDir;
    let encrypted: VaultInfo["encrypted"];
    if (await this.hasVolume()) {
      await this.mountVolume();
      base = this.mount;
      encrypted = "volume";
    } else {
      const fv = await this.fileVault();
      encrypted = fv === "on" ? "filevault" : fv === "off" ? "no" : "unknown";
    }
    const path = `${base}/vault/v2`;
    this.backupsRoot = `${base}/backups`;
    await this.desktop.fs.mkdir(path, { recursive: true });
    return { fs: new DesktopVaultFs(this.desktop.fs, path), backups: new DesktopVaultFs(this.desktop.fs, this.backupsRoot), path, encrypted, location: "desktop", persistent: true };
  }

  /**
   * Seals a backup the core wrote (`core.vault.backup()`'s result) in an AES-256 image in
   * `destination` (an absolute folder, or `~/...`, created when missing), checks that the image
   * opens with the Keychain's passphrase and holds the same backup, then removes Meridian's
   * unencrypted copy.
   */
  async sealBackup(backup: { path: string; digest: string }, destination: string): Promise<SealedBackup> {
    if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,120}$/.test(backup.path)) throw new Error(`EINVAL: not a backup name ("${backup.path}")`);
    const folder = `${this.backupsRoot}/${backup.path}`;
    if (!(await this.desktop.fs.exists(`${folder}/backup.json`))) throw new Error(`ENOENT: no backup folder ${backup.path}`);
    const dir = this.absolute(destination);
    await this.desktop.fs.mkdir(dir, { recursive: true });
    const image = `${dir}/${backup.path}.dmg`;
    if (await this.desktop.fs.exists(image)) throw new Error(`EEXIST: ${image} already exists`);
    const passphrase = await this.keychain.getOrCreate("backup-passphrase");
    await createBackupImage(this.commands, { folder, image, passphrase, volumeName: "Meridian backup" });
    const opened = await this.openBackupImage(image, passphrase);
    try {
      const index = await this.desktop.fs.readFile(`${this.backupsRoot}/${opened.source}/backup.json`);
      if (sha256Hex(index) !== backup.digest) throw new Error(`EBADIMAGE: ${image} does not hold the backup it was made from; the unencrypted copy was kept`);
    } finally {
      await opened.close();
    }
    await this.desktop.fs.rm(folder, { recursive: true });
    return { image, bytes: (await this.desktop.fs.stat(image)).size };
  }

  /**
   * Removes Meridian's unencrypted copy of a backup that will not be sealed (after a failed seal
   * the copy is kept so "Try again" can seal it). Only a folder the core wrote, holding its
   * `backup.json`, is removed; a mounted image (`open-...`) never is. Missing is not an error.
   */
  async discardBackup(name: string): Promise<void> {
    if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,120}$/.test(name) || /^open-/.test(name) || name.includes("..")) throw new Error(`EINVAL: not a backup name ("${name}")`);
    const folder = `${this.backupsRoot}/${name}`;
    if (!(await this.desktop.fs.exists(folder))) return;
    if (!(await this.desktop.fs.exists(`${folder}/backup.json`))) throw new Error(`EINVAL: ${name} is not a backup Meridian wrote`);
    await this.desktop.fs.rm(folder, { recursive: true });
  }

  /**
   * Mounts a backup image read-only next to the backups, for `core.vault.restore(source)`. The
   * passphrase defaults to this Mac's Keychain; on another Mac the person types it.
   */
  async openBackupImage(image: string, passphrase?: string): Promise<{ source: string; close: () => Promise<void> }> {
    const pass = passphrase ?? (await this.keychain.get("backup-passphrase"));
    if (!pass) throw new Error("EKEYCHAIN: this Mac's Keychain has no backup passphrase; type the one shown when the backup was made");
    const source = `open-${Date.now().toString(36)}`;
    const mountPoint = `${this.backupsRoot}/${source}`;
    await this.desktop.fs.mkdir(mountPoint, { recursive: true });
    try {
      await attach(this.commands, { image: this.absolute(image), passphrase: pass, mountPoint, readOnly: true });
    } catch (e) {
      await this.desktop.fs.rmdir(mountPoint).catch(() => undefined);
      throw e;
    }
    return {
      source,
      close: async () => {
        await detach(this.commands, mountPoint);
        await this.desktop.fs.rmdir(mountPoint).catch(() => undefined);
      },
    };
  }

  /**
   * The backup images in `folder` (absolute or `~/...`), newest first; an empty list when the
   * folder does not exist. Only names of the shape `sealBackup` writes are listed.
   */
  async listBackups(folder: string): Promise<BackupImage[]> {
    const dir = this.absolute(folder);
    let entries: ClaudeDesktop.DirEntry[];
    try {
      entries = await this.desktop.fs.readdir(dir);
    } catch (e) {
      if (errorCode(e) === "ENOENT" || errorCode(e) === "ENOTDIR") return [];
      throw e;
    }
    const out: BackupImage[] = [];
    for (const e of entries) {
      if (!e.isFile || !BACKUP_IMAGE.test(e.name)) continue;
      const image = `${dir}/${e.name}`;
      const st = await this.desktop.fs.stat(image).catch(() => null);
      if (!st?.isFile) continue;
      out.push({ image, name: e.name.slice(0, -4), bytes: st.size, modifiedAt: Math.floor(st.mtimeMs / 1000) });
    }
    return out.sort((a, b) => b.modifiedAt - a.modifiedAt || (a.name < b.name ? 1 : -1));
  }

  /** The Downloads folder, where AirDrop puts the iPhone's Health export. */
  get downloads(): string {
    return `${this.home}/Downloads`;
  }

  /** Health exports in Downloads modified after `since` (UTC seconds), newest first. */
  findExports(since = 0): Promise<FoundExport[]> {
    return findExports(this.desktop.fs, this.downloads, since);
  }

  /** Looks in Downloads once a minute and reports each new export once it has arrived (PLAN.md 14, M3). */
  watchExports(since: () => number, onFound: (f: FoundExport) => void, o: Partial<Omit<WatchOptions, "folder" | "since">> = {}) {
    return watchExports(this.desktop.fs, { ...o, folder: this.downloads, since }, onFound);
  }

  /** The export's bytes for `core.ingest.importArchive`; rejects `EFBIG` over the read cap (then `revealInFinder` and ask for a drop). */
  readExport(found: FoundExport): Promise<ImportInput> {
    return readExport(this.desktop.fs, found);
  }

  /** The export's SHA-256 from `shasum`, to spot an export already imported before reading it. */
  exportDigest(found: FoundExport): Promise<string> {
    return fileDigest(this.commands, this.absolute(found.path));
  }

  revealInFinder(path: string): Promise<void> {
    return this.desktop.shell.showItemInFolder(this.absolute(path));
  }

  /**
   * Moves an imported export to the Trash, where the person can get it back. Only for an export
   * Meridian found in Downloads and imported, and only when the person turned this on.
   */
  async trashExport(found: FoundExport): Promise<void> {
    const path = this.absolute(found.path);
    if (path !== `${this.downloads}/${found.name}` || !EXPORT_NAME.test(found.name)) throw new Error(`EINVAL: ${found.path} is not an export in Downloads`);
    await this.desktop.shell.trashItem(path);
  }

  /** The backups' passphrase, to show the person once so a backup can be opened on another Mac. */
  backupPassphrase(): Promise<string> {
    return this.keychain.getOrCreate("backup-passphrase");
  }

  private absolute(path: string): string {
    const p = path.startsWith("~/") ? `${this.home}/${path.slice(2)}` : path;
    if (!p.startsWith("/") || p.split("/").includes("..")) throw new Error(`EINVAL: ${path} is not an absolute folder`);
    return p.replace(/\/+$/, "");
  }
}

/**
 * The Mac platform, or null where this view cannot have it: not the installed app, not a Mac, or
 * full access not allowed yet (ask with `requestAccess()` from a click, then call this again).
 */
export async function openMacPlatform(desktop?: Desktop | null): Promise<MacPlatform | null> {
  const d = desktop === undefined ? await openDesktop() : desktop;
  if (!d?.fs || !d.childProcess || !d.os) return null;
  if ((await accessState(d)) !== "granted") return null;
  if ((await d.os.platform().catch(() => "")) !== "darwin") return null;
  return new MacPlatform(d, await d.os.homedir());
}
