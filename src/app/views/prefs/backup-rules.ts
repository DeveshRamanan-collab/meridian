/**
 * Backups and restore, in words (PLAN.md 14, B12): what Settings says for each state of a
 * backup, of the list of backups and of a restore. Sizes and times are the file system's and
 * the core's; nothing is worked out here. No DOM, no core calls and no platform calls.
 */
import { formatBytes, formatInstant, formatInt } from "@/ui/format";
import type { BackupFile, BackupRun, RestoreRun } from "../../backups";

/** Where backups go until the person types another folder. */
export const DEFAULT_BACKUP_FOLDER = "~/Documents/Meridian Backups";

/**
 * A folder as the platform layer takes it: absolute or under the home folder ("~/..."), with
 * no ".." part and no control characters. Null for anything else.
 */
export function cleanFolder(text: string): string | null {
  const t = text.trim().replace(/\/+$/, "");
  if (!t || t.length > 500) return null;
  if (!t.startsWith("/") && !t.startsWith("~/")) return null;
  if (t.split("/").includes("..")) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(t)) return null;
  return t;
}

/**
 * A name for a new backup, in the core's own form: `meridian-YYYYMMDD-HHMMSS` in UTC. When the
 * folder already holds that name (two backups within one second), "-2", "-3" and so on follow,
 * so a new image never has to replace one that is there. `taken` holds names in lower case.
 */
export function backupName(at: number, taken: ReadonlySet<string>): string {
  const d = new Date(at * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  const base = `meridian-${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

export const FOLDER_HELP = "Type a folder that starts with / or ~/, for example ~/Documents/Meridian Backups or a folder on an external drive under /Volumes.";

/** The last part of a path, for naming an image without its folder. Shown as text. */
export function fileNameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** "12 MB of 48 MB", or nothing before the total is known. */
function soFar(bytes: number, total: number): string {
  return total > 0 ? `${formatBytes(bytes)} of ${formatBytes(total)}` : "";
}

export interface RunWords {
  text: string;
  tone: "plain" | "good" | "bad";
  /** True while work is under way. */
  busy: boolean;
}

/** The line under "Back up now". Null when there is nothing to say. `auto`: the backup followed a published import, and nobody pressed anything. */
export function backupRunWords(run: BackupRun, zone: string, auto = false): RunWords | null {
  if (auto && run.kind === "done") return { text: `Backed up after the import, ${formatInstant(run.at, zone)}: ${fileNameOf(run.image)}, ${formatBytes(run.bytes)}.`, tone: "good", busy: false };
  if (auto && run.kind === "failed") return { text: `The backup after the import was not made. ${run.problem}`, tone: "bad", busy: false };
  switch (run.kind) {
    case "idle":
      return null;
    case "copying": {
      const part = soFar(run.bytes, run.total);
      return { text: part ? `Copying the vault: ${part}.` : "Copying the vault.", tone: "plain", busy: true };
    }
    case "sealing":
      return { text: "Sealing the copy in an encrypted image.", tone: "plain", busy: true };
    case "done":
      return { text: `Backed up ${formatInstant(run.at, zone)}: ${fileNameOf(run.image)}, ${formatBytes(run.bytes)}.`, tone: "good", busy: false };
    case "failed":
      return { text: run.problem, tone: "bad", busy: false };
    case "discarded":
      return { text: "The unfinished copy was removed. No backup was made.", tone: "plain", busy: false };
  }
}

/** The row for "Back up after each import": what it does, and what it costs in the folder. */
export function afterImportWords(on: boolean): { title: string; note: string } {
  return {
    title: "Back up after each import",
    note: on
      ? "Each import you publish is followed by a backup into the backup folder. Every backup is a full copy of the vault, and older ones stay in the folder until you remove them."
      : "Backups are made only when you ask. Turned on, each import you publish is followed by a full backup, and older ones stay in the folder until you remove them.",
  };
}

/**
 * Said beside "Discard this copy" after a failed seal: what the copy is, why it is kept and
 * what discarding leaves alone.
 */
export const KEPT_COPY_NOTE = "The copy made for this backup is kept beside the vault, so the next try does not copy the vault again. Discarding it leaves the vault and your other backups as they are.";

/** One backup in the list: when it was made, and its size and file name as text. */
export function backupRowWords(b: BackupFile, zone: string): { when: string; detail: string } {
  return { when: formatInstant(b.modifiedAt, zone), detail: `${formatBytes(b.bytes)} · ${b.name}.dmg` };
}

/** How many backups the list shows before the rest are summed up in a line. */
export const BACKUPS_SHOWN = 6;

export function olderWords(hidden: number): string {
  return hidden === 1 ? "1 older backup is in the folder." : `${formatInt(hidden)} older backups are in the folder.`;
}

/** What the person is asked before a restore. `hasData` is false for an empty vault, which has nothing to lose. */
export function restoreConfirmWords(b: BackupFile, hasData: boolean, zone: string): { title: string; body: string } {
  const when = formatInstant(b.modifiedAt, zone);
  return {
    title: `Restore the backup from ${when}?`,
    body: hasData
      ? "The vault goes back to how it was then. Imports, log entries and settings from after that time will no longer be in it. Meridian first backs up the vault as it is now into the same folder, so you can come back to it."
      : "The vault is empty, so nothing is replaced. Every file in the backup is checked before anything is written.",
  };
}

export const PASSPHRASE_HELP = "This backup does not open with the passphrase in this Mac's Keychain. If it was made on another Mac, type the backup passphrase that Mac's Settings shows.";

/** The line for a restore that is running or has ended. Null while idle or while the question is on screen. */
export function restoreRunWords(run: RestoreRun, zone: string): RunWords | null {
  switch (run.kind) {
    case "idle":
    case "confirm":
      return null;
    case "opening":
      return { text: "Opening the backup.", tone: "plain", busy: true };
    case "saving":
      return { text: "Backing up the vault as it is now.", tone: "plain", busy: true };
    case "restoring": {
      const part = soFar(run.bytes, run.total);
      return { text: part ? `Checked every file. Restoring: ${part}.` : "Checking every file in the backup.", tone: "plain", busy: true };
    }
    case "done": {
      const info = run.vault;
      const count = info ? info.snapshots.length : null;
      const head = info?.snapshots.find((s) => s.id === info.head);
      const latest = head ? `; the latest was imported ${formatInstant(head.importedAt, zone)}` : "";
      const holds = count === null ? "" : count === 0 ? " The vault holds no imports." : ` The vault holds ${formatInt(count)} ${count === 1 ? "snapshot" : "snapshots"}${latest}.`;
      const saved = run.saved ? ` The vault as it was before is in ${fileNameOf(run.saved)}.` : "";
      return { text: `Restored the backup from ${formatInstant(run.backup.modifiedAt, zone)}.${holds}${saved}`, tone: "good", busy: false };
    }
    case "failed": {
      const saved = run.saved ? ` The vault as it was before the attempt is in ${fileNameOf(run.saved)}.` : "";
      return { text: `${run.problem}${saved}`, tone: "bad", busy: false };
    }
  }
}
