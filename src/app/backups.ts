/**
 * Backups of the vault on this Mac, and restoring one (PLAN.md 14, B12).
 *
 * A backup is made in two steps. The core copies every durable file of the vault into a
 * folder of its own and lists each file's digest; the platform layer then seals that copy in
 * an encrypted image in the folder the person named and removes the unsealed copy. A restore
 * opens an image, backs up the vault as it is now so the person can come back, and hands the
 * opened image to the core, which checks every file before it writes any.
 *
 * When "Back up after each import" is on (off until the person turns it on), each import
 * published into the vault is followed by one backup, started here and shown on the same line
 * as "Back up now"; never two at once.
 *
 * This file only orders those steps and says what happened. Every call that touches the Mac
 * is the platform layer's (`src/platform/mac.ts`); names of images come from a folder and are
 * shown as text; the passphrase is never kept by the page.
 */
import { computed, effect, signal, type ReadonlySignal } from "@preact/signals";
import type { MeridianCore, VaultInfo } from "@/contracts";
import { errorCode } from "@/platform/desktop";
import type { BackupImage, MacPlatform } from "@/platform/mac";
import { core, onVaultSwitch, toCoreError } from "./core";
import { diskVault, macPlatform } from "./disk-vault";
import { holdImports, isImporting, onImportPublished } from "./import/state";
import { announce } from "./ui";
import { onDemo } from "./vaults";
import { DEFAULT_BACKUP_FOLDER, backupName, cleanFolder, fileNameOf } from "./views/prefs/backup-rules";

/** A sealed backup image in the folder: path, name, size and when it last changed. */
export type BackupFile = BackupImage;

/** A copy the core wrote that has not been sealed yet; sealing can be tried again without copying again. */
interface Pending {
  path: string;
  digest: string;
}

export type BackupRun =
  | { kind: "idle" }
  /** The core is copying the vault's files; `total` is 0 until it is known. */
  | { kind: "copying"; bytes: number; total: number }
  /** The Mac is sealing the copy in an encrypted image and checking it. */
  | { kind: "sealing" }
  | { kind: "done"; image: string; bytes: number; at: number }
  | { kind: "failed"; problem: string; pending: Pending | null }
  /** The person gave up on a backup whose sealing failed, and Meridian's copy of it was removed. */
  | { kind: "discarded" };

export type RestoreRun =
  | { kind: "idle" }
  /** The person is being asked. `askPassphrase`: the Keychain's passphrase did not open it. */
  | { kind: "confirm"; backup: BackupFile; askPassphrase: boolean; problem: string | null }
  | { kind: "opening"; backup: BackupFile }
  /** Backing up the vault as it is now, before anything is replaced. */
  | { kind: "saving"; backup: BackupFile }
  | { kind: "restoring"; backup: BackupFile; bytes: number; total: number }
  /** `saved`: the image holding the vault as it was before, or null for a vault that was empty. */
  /** `vault` is what the restore itself reported the vault to hold, so the sentence about it never waits on another read. */
  | { kind: "done"; backup: BackupFile; saved: string | null; vault: Pick<VaultInfo, "snapshots" | "head"> | null }
  | { kind: "failed"; backup: BackupFile; problem: string; saved: string | null };

export interface BackupList {
  state: "idle" | "loading" | "ready" | "failed";
  /** The folder the list was read from. */
  folder: string;
  images: BackupFile[];
  problem: string | null;
}

const FOLDER_KEY = "meridian.backup-folder";

/** The folder is a fact about this Mac, not about the vault, so it is remembered by the window and not in the vault's settings. */
function rememberedFolder(): string {
  try {
    return cleanFolder(localStorage.getItem(FOLDER_KEY) ?? "") ?? DEFAULT_BACKUP_FOLDER;
  } catch {
    return DEFAULT_BACKUP_FOLDER;
  }
}

const NO_LIST: BackupList = { state: "idle", folder: "", images: [], problem: null };

const AFTER_IMPORT_KEY = "meridian.backup-after-import";

/** Like the folder, a choice about this Mac's backups, remembered by the window and not by the vault. Off until turned on. */
function rememberedAfterImport(): boolean {
  try {
    return localStorage.getItem(AFTER_IMPORT_KEY) === "1";
  } catch {
    return false;
  }
}

const folderSignal = signal(rememberedFolder());
const listSignal = signal<BackupList>(NO_LIST);
const runSignal = signal<BackupRun>({ kind: "idle" });
const restoreSignal = signal<RestoreRun>({ kind: "idle" });
const afterImportSignal = signal(rememberedAfterImport());
/** True when the backup on the line was started by a published import, not by the person. */
const autoSignal = signal(false);
/** A published import found another backup or a restore under way; its backup starts once that is over. */
const owedSignal = signal(false);

/** Where backups are written and the list is read from. */
export const backupFolder: ReadonlySignal<string> = folderSignal;
export const backupList: ReadonlySignal<BackupList> = listSignal;
export const backupRun: ReadonlySignal<BackupRun> = runSignal;
export const restoreRun: ReadonlySignal<RestoreRun> = restoreSignal;
/** "Back up after each import". */
export const backupAfterImport: ReadonlySignal<boolean> = afterImportSignal;
/** True when the backup on the line was started by a published import rather than by the person. */
export const backupAuto: ReadonlySignal<boolean> = autoSignal;

/** Previews only: shows the controls without a Mac. */
const forcedOn = signal(false);

/** True where a backup can be made: the person's own vault, open from its folder on this Mac. */
export const backupsOn: ReadonlySignal<boolean> = computed(() => forcedOn.value || (diskVault.value.kind === "on" && !onDemo.value && core.value?.mode === "real"));

/** True while an unfinished copy is being removed, so "Try again" cannot seal a copy that is on its way out. */
const discarding = signal(false);

/** True while a backup or a restore is under way. */
export const backupWorking: ReadonlySignal<boolean> = computed(() => {
  const run = runSignal.value.kind;
  const restore = restoreSignal.value.kind;
  return discarding.value || run === "copying" || run === "sealing" || restore === "opening" || restore === "saving" || restore === "restoring";
});

const still = (c: MeridianCore) => core.peek() === c;
const nowSeconds = () => Math.floor(Date.now() / 1000);

/** The sentences for a failed call to the Mac, by the code its message starts with. */
const SEAL_PROBLEMS: Record<string, string> = {
  EEXIST: "A backup with this name is already in the folder.",
  EKEYCHAIN: "The backups' passphrase could not be read from or written to your Keychain.",
  EHDIUTIL: "macOS could not make the encrypted image.",
  EBADIMAGE: "The image that was made does not match the vault, so it does not count as a backup.",
  EACCES: "Meridian is not allowed to write to that folder.",
  EPERM: "Meridian is not allowed to write to that folder.",
  ENOENT: "That folder could not be found or created. If it is on an external drive, check that the drive is connected.",
  ENOTDIR: "That is a file, not a folder.",
  ENOSPC: "There is not enough free space for the backup.",
  EINVAL: "That is not a folder Meridian can use.",
};

const OPEN_PROBLEMS: Record<string, string> = {
  ENOENT: "The backup is no longer in the folder.",
  EACCES: "Meridian is not allowed to read that backup.",
  EPERM: "Meridian is not allowed to read that backup.",
};

const LIST_PROBLEMS: Record<string, string> = {
  EACCES: "Meridian is not allowed to read that folder.",
  EPERM: "Meridian is not allowed to read that folder.",
  EINVAL: "That is not a folder Meridian can use.",
};

/** A sentence for the cause, then the system's own words as they came. They are shown as text. */
function problemWords(e: unknown, known: Record<string, string>, fallback: string): string {
  const said = (e instanceof Error ? e.message : typeof e === "string" ? e : "").replace(/^[A-Z][A-Z0-9_]+:\s*/, "").trim();
  const sentence = known[errorCode(e)] ?? fallback;
  return said ? `${sentence} The system said: ${said}` : sentence;
}

class Failure {
  constructor(
    readonly problem: string,
    readonly pending: Pending | null,
  ) {}
}

/**
 * Copies the vault (unless `pending` is a copy made before) and seals the copy in `folder`.
 * Rejects with a `Failure` that says why and keeps the unsealed copy for another try.
 */
async function makeBackup(c: MeridianCore, mac: MacPlatform, folder: string, on: (run: BackupRun) => void, pending: Pending | null): Promise<{ image: string; bytes: number }> {
  let made = pending;
  if (!made) {
    on({ kind: "copying", bytes: 0, total: 0 });
    // Named here, so an image already in the folder under this second's name is never in the way.
    const taken = new Set((await mac.listBackups(folder).catch(() => [])).map((b) => b.name.toLowerCase()));
    const handle = c.vault.backup(backupName(nowSeconds(), taken));
    const off = handle.onProgress((p) => on({ kind: "copying", bytes: p.bytes, total: p.total }));
    try {
      const r = await handle.done;
      made = { path: r.path, digest: r.digest };
    } catch (e) {
      throw new Failure(`The vault could not be copied for the backup. ${toCoreError(e).message}`, null);
    } finally {
      off();
    }
  }
  on({ kind: "sealing" });
  try {
    return await mac.sealBackup(made, folder);
  } catch (e) {
    // The copy is still there after most failures, so the next try seals it without copying again.
    // A second failure that says something is missing may mean the copy itself has gone, so that try starts over.
    const keep = pending && errorCode(e) === "ENOENT" ? null : made;
    throw new Failure(problemWords(e, SEAL_PROBLEMS, "The backup could not be sealed."), keep);
  }
}

export type BackupOutcome = "done" | "failed" | "busy" | "unavailable";

/**
 * "Back up now": copies the vault and seals the copy in an encrypted image in the backup
 * folder. After a failed seal, the next call seals the same copy again. `auto` marks a backup
 * started by a published import, so the line can say so.
 */
export async function backUpNow(o: { auto?: boolean } = {}): Promise<BackupOutcome> {
  const c = core.peek();
  const mac = macPlatform();
  if (!c || !mac || !backupsOn.peek()) return "unavailable";
  if (backupWorking.peek()) return "busy";
  autoSignal.value = o.auto === true;
  const before = runSignal.peek();
  const pending = before.kind === "failed" ? before.pending : null;
  if (isImporting()) {
    runSignal.value = { kind: "failed", problem: "An import is running. Back up once it has finished.", pending };
    return "failed";
  }
  const release = holdImports("The vault is being backed up. Import once that has finished.");
  try {
    const sealed = await makeBackup(c, mac, folderSignal.peek(), (run) => still(c) && (runSignal.value = run), pending);
    if (!still(c)) return "unavailable";
    runSignal.value = { kind: "done", image: sealed.image, bytes: sealed.bytes, at: nowSeconds() };
    announce("The vault is backed up.");
    void refreshBackups();
    return "done";
  } catch (e) {
    if (!still(c)) return "unavailable";
    const f = e instanceof Failure ? e : new Failure(problemWords(e, SEAL_PROBLEMS, "The backup could not be made."), null);
    runSignal.value = { kind: "failed", problem: f.problem, pending: f.pending };
    return "failed";
  } finally {
    release();
  }
}

/**
 * Gives up on a backup whose sealing failed: Meridian's own unencrypted copy of it is removed
 * from the app's folder. No sealed image and nothing of the vault is touched. The person asks
 * for this by name, on the button that says so.
 */
export async function discardPendingBackup(): Promise<"done" | "failed" | "nothing"> {
  const run = runSignal.peek();
  const mac = macPlatform();
  if (run.kind !== "failed" || !run.pending || !mac || backupWorking.peek()) return "nothing";
  const pending = run.pending;
  discarding.value = true;
  try {
    await mac.discardBackup(fileNameOf(pending.path));
  } catch (e) {
    if (runSignal.peek() === run) runSignal.value = { kind: "failed", problem: problemWords(e, {}, "The unfinished copy could not be removed."), pending };
    return "failed";
  } finally {
    discarding.value = false;
  }
  if (runSignal.peek() === run) runSignal.value = { kind: "discarded" };
  announce("The unfinished copy was removed. No backup was made.");
  return "done";
}

/** Turns "Back up after each import" on or off. It applies to the next import that is published. */
export function setBackupAfterImport(on: boolean): void {
  afterImportSignal.value = on;
  if (!on) owedSignal.value = false;
  try {
    localStorage.setItem(AFTER_IMPORT_KEY, on ? "1" : "0");
  } catch {
    // No storage in a private window or a preview: the choice then lasts for this visit.
  }
}

/**
 * The backup that follows a published import into `c`, if "Back up after each import" is on and
 * backups are offered for this vault. While another backup or a restore has the vault, one
 * backup is owed and starts once that is over, so two never run at once and a second import in
 * the meantime adds none. A failure shows on the line under "Back up now", as for any backup.
 */
export async function backUpAfterImport(c: MeridianCore): Promise<BackupOutcome | "off" | "owed"> {
  if (!afterImportSignal.peek()) return "off";
  if (core.peek() !== c || !backupsOn.peek()) return "unavailable";
  if (backupWorking.peek()) {
    owedSignal.value = true;
    return "owed";
  }
  return backUpNow({ auto: true });
}

/** Starts a backup after each published import while the setting is on. The page's frame calls this once; returns what stops it. */
export function installBackupAfterImport(): () => void {
  const stopPublished = onImportPublished((_receipt, c) => void backUpAfterImport(c).catch(() => undefined));
  // An owed backup starts when the vault is free again, outside the effect that noticed it.
  const stopOwed = effect(() => {
    if (!owedSignal.value || backupWorking.value) return;
    owedSignal.value = false;
    const c = core.peek();
    if (c) queueMicrotask(() => void backUpAfterImport(c).catch(() => undefined));
  });
  return () => {
    stopPublished();
    stopOwed();
  };
}

/** Reads the backups in the folder again, newest first. */
export async function refreshBackups(): Promise<void> {
  const mac = macPlatform();
  if (forcedOn.peek()) return;
  if (!mac || !backupsOn.peek()) {
    listSignal.value = NO_LIST;
    return;
  }
  const folder = folderSignal.peek();
  const before = listSignal.peek();
  // The rows stay on screen while the same folder is read again.
  listSignal.value = { state: "loading", folder, images: before.folder === folder ? before.images : [], problem: null };
  try {
    const images = await mac.listBackups(folder);
    if (macPlatform() !== mac || folderSignal.peek() !== folder) return;
    listSignal.value = { state: "ready", folder, images, problem: null };
  } catch (e) {
    if (macPlatform() !== mac || folderSignal.peek() !== folder) return;
    listSignal.value = { state: "failed", folder, images: [], problem: problemWords(e, LIST_PROBLEMS, "The folder could not be read.") };
  }
}

/** Sets the backup folder from what the person typed. False when it is not a folder the platform takes. */
export function setBackupFolder(text: string): boolean {
  const clean = cleanFolder(text);
  if (!clean || backupWorking.peek()) return false;
  if (clean === folderSignal.peek()) return true;
  folderSignal.value = clean;
  try {
    localStorage.setItem(FOLDER_KEY, clean);
  } catch {
    // No storage in a private window or a preview: the folder then lasts for this visit.
  }
  // A copy waiting to be sealed can go to the new folder; a finished run belongs to the old one.
  if (runSignal.peek().kind === "done" || runSignal.peek().kind === "discarded") runSignal.value = { kind: "idle" };
  restoreSignal.value = { kind: "idle" };
  void refreshBackups();
  return true;
}

/** Shows a backup image, or the backup folder, in Finder. */
export function showInFinder(path: string): void {
  void macPlatform()
    ?.revealInFinder(path)
    .catch(() => undefined);
}

/**
 * The backups' passphrase from this Mac's Keychain, for the person to keep somewhere safe: a
 * backup opened on another Mac needs it. It is made on first use. The page shows it only when
 * asked and does not keep it.
 */
export async function readBackupPassphrase(): Promise<{ passphrase: string } | { problem: string }> {
  const mac = macPlatform();
  if (!mac || !backupsOn.peek()) return { problem: "Backups need the vault folder on this Mac." };
  try {
    return { passphrase: await mac.backupPassphrase() };
  } catch (e) {
    return { problem: problemWords(e, { EKEYCHAIN: "The passphrase could not be read from your Keychain." }, "The passphrase could not be read.") };
  }
}

/** "Restore…" on a backup in the list: puts the question on screen. Nothing is opened yet. */
export function askRestore(backup: BackupFile): void {
  if (backupWorking.peek() || !backupsOn.peek()) return;
  restoreSignal.value = { kind: "confirm", backup, askPassphrase: false, problem: null };
}

/** Takes the question, or the line about a finished restore, off the screen. */
export function closeRestore(): void {
  if (!backupWorking.peek()) restoreSignal.value = { kind: "idle" };
}

export type RestoreOutcome = "done" | "failed" | "passphrase" | "busy" | "unavailable";

/**
 * The person confirmed: opens the image (with `passphrase` when the Keychain's does not fit),
 * backs up the vault as it is now, and has the core check and restore the backup. If the
 * vault as it is cannot be backed up first, nothing is restored.
 */
export async function restoreBackup(passphrase?: string): Promise<RestoreOutcome> {
  const c = core.peek();
  const mac = macPlatform();
  const asked = restoreSignal.peek();
  if (!c || !mac || !backupsOn.peek() || asked.kind !== "confirm") return "unavailable";
  if (backupWorking.peek()) return "busy";
  const backup = asked.backup;
  if (isImporting()) {
    restoreSignal.value = { ...asked, problem: "An import is running. Restore once it has finished." };
    return "failed";
  }
  const release = holdImports("A backup is being restored. Import once that has finished.");
  let opened: Awaited<ReturnType<MacPlatform["openBackupImage"]>> | null = null;
  let saved: string | null = null;
  try {
    restoreSignal.value = { kind: "opening", backup };
    try {
      opened = await mac.openBackupImage(backup.image, passphrase || undefined);
    } catch (e) {
      if (!still(c)) return "unavailable";
      const code = errorCode(e);
      if (code === "EKEYCHAIN" || code === "EHDIUTIL") {
        // macOS does not say whether the passphrase was wrong or the image is damaged.
        restoreSignal.value = { kind: "confirm", backup, askPassphrase: true, problem: passphrase ? "That passphrase did not open the backup. If it is the right one, the image may be damaged." : null };
        return "passphrase";
      }
      restoreSignal.value = { kind: "failed", backup, problem: problemWords(e, OPEN_PROBLEMS, "The backup could not be opened."), saved: null };
      return "failed";
    }
    if (!still(c)) return "unavailable";

    const info = await c.vault.info().catch(() => null);
    if (!still(c)) return "unavailable";
    // An unreadable vault counts as full: it is backed up before anything replaces it.
    if (!info || info.head !== null) {
      restoreSignal.value = { kind: "saving", backup };
      try {
        saved = (await makeBackup(c, mac, folderSignal.peek(), () => undefined, null)).image;
      } catch (e) {
        if (!still(c)) return "unavailable";
        const why = e instanceof Failure ? e.problem : problemWords(e, SEAL_PROBLEMS, "The backup could not be made.");
        restoreSignal.value = { kind: "failed", backup, problem: `The vault as it is now could not be backed up first, so nothing was restored. ${why}`, saved: null };
        return "failed";
      }
      if (!still(c)) return "unavailable";
    }

    restoreSignal.value = { kind: "restoring", backup, bytes: 0, total: 0 };
    const handle = c.vault.restore(opened.source);
    const off = handle.onProgress((p) => still(c) && restoreSignal.peek().kind === "restoring" && (restoreSignal.value = { kind: "restoring", backup, bytes: p.bytes, total: p.total }));
    let restored: VaultInfo;
    try {
      restored = await handle.done;
    } catch (e) {
      if (!still(c)) return "unavailable";
      // The core's sentence says what was wrong and that nothing was restored.
      restoreSignal.value = { kind: "failed", backup, problem: toCoreError(e).message, saved };
      return "failed";
    } finally {
      off();
    }
    if (!still(c)) return "unavailable";
    restoreSignal.value = { kind: "done", backup, saved, vault: restored };
    announce("The backup is restored.");
    return "done";
  } finally {
    release();
    if (opened) await opened.close().catch(() => undefined);
    if (still(c)) void refreshBackups();
  }
}

function reset(): void {
  runSignal.value = { kind: "idle" };
  autoSignal.value = false;
  owedSignal.value = false;
  restoreSignal.value = { kind: "idle" };
  listSignal.value = NO_LIST;
}

// Another vault on screen has its own backups to speak of; nothing said about the one that left stays.
onVaultSwitch(reset);

/** Tests and previews only: puts the backup controls into a given state without a Mac. */
export function showBackups(o: { on?: boolean; folder?: string; list?: BackupList; run?: BackupRun; restore?: RestoreRun; afterImport?: boolean; auto?: boolean } = {}): void {
  forcedOn.value = o.on ?? false;
  afterImportSignal.value = o.afterImport ?? false;
  autoSignal.value = o.auto ?? false;
  owedSignal.value = false;
  folderSignal.value = o.folder ?? DEFAULT_BACKUP_FOLDER;
  listSignal.value = o.list ?? NO_LIST;
  runSignal.value = o.run ?? { kind: "idle" };
  restoreSignal.value = o.restore ?? { kind: "idle" };
}
