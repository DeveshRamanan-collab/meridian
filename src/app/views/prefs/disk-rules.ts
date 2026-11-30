/**
 * Keeping the vault on this Mac: what Settings and the first-run setup offer for each state
 * of the window, in words (PLAN.md 14). No DOM, no core calls and no platform calls.
 */
import type { VaultInfo } from "@/contracts";
import type { DiskVault } from "../../disk-vault";

export interface DiskOffer {
  /** "Create local vault": ask for full access and keep the vault in a folder of its own. */
  create: { title: string; note: string; warning: string | null } | null;
  /** Meridian's own encrypted volume, where FileVault is off and the vault is still empty. */
  volume: { title: string; note: string } | null;
  /** Ask macOS again what protects the disk. */
  recheck: { title: string; note: string } | null;
  /** Why none of it can be pressed right now. */
  blocked: string | null;
}

const NOTHING: DiskOffer = { create: null, volume: null, recheck: null, blocked: null };

const FILEVAULT = "FileVault, in System Settings under Privacy and Security, encrypts this whole disk, including the vault.";

/**
 * What can be done about where the vault is kept. `demo` is true for the demo vault, which
 * is not the person's own, so nothing is offered over it. Switching vaults stops the core on
 * screen, so nothing can be pressed while an import is running.
 */
export function diskOffer(state: DiskVault, info: Pick<VaultInfo, "location" | "encrypted" | "head">, demo: boolean, importing = false): DiskOffer {
  if (demo) return NOTHING;
  const blocked = importing ? "An import is running. This can be changed once it has finished." : null;
  if (state.kind === "ask" && info.location !== "desktop") {
    return {
      ...NOTHING,
      blocked,
      create: {
        title: "Keep the vault on this Mac",
        note: state.denied
          ? "Full access was refused, so the vault is held in memory and is gone when the window closes. You can ask again. If no question appears, allow full access for Meridian in the Claude app's permissions."
          : "Right now the vault is held in memory and is gone when the window closes. With full access to this Mac, Meridian keeps it in a folder of its own in your Library, where it can also be backed up. Claude asks you once.",
        warning: info.head ? "What you imported in this window is held in memory and is not moved. Once the vault is on this Mac, import the export again." : null,
      },
    };
  }
  if (state.kind === "on" && info.location === "desktop") {
    if (info.encrypted === "no") {
      const empty = info.head === null;
      return {
        ...NOTHING,
        blocked,
        recheck: { title: "Turn on FileVault", note: `${FILEVAULT} ${empty ? "You can carry on without it and turn it on later." : "The vault stays where it is."}` },
        volume: empty ? { title: "Or encrypt only the vault", note: "Meridian can make an encrypted volume (AES-256) and keep the vault inside it. Its passphrase is made here and kept in your Keychain. This is offered only while the vault is empty." } : null,
      };
    }
    if (info.encrypted === "unknown") return { ...NOTHING, blocked, recheck: { title: "Ask macOS again", note: `macOS did not say whether FileVault is on. ${FILEVAULT}` } };
  }
  return NOTHING;
}

/** What a button says while its work is under way. */
export const diskBusyWords: Record<"access" | "volume" | "check", string> = {
  access: "Waiting for your answer",
  volume: "Creating the volume",
  check: "Checking",
};

/**
 * The line under the vault rows that says why there are no backup controls, by where the vault
 * is. Null where the controls themselves are shown: the vault folder on this Mac.
 */
export function backupWords(info: Pick<VaultInfo, "location" | "persistent">, state: DiskVault, demo: boolean): string | null {
  if (demo) return "The demo vault is invented data, so there is nothing to back up.";
  if (info.location === "desktop") return state.kind === "on" ? null : "Backups are made from the vault folder on this Mac, which this window cannot reach right now.";
  if (state.kind === "ask") return "A vault held in memory cannot be backed up. Backups come with the vault folder on this Mac.";
  return info.persistent ? "Backups and restore come with the Mac app's own vault folder." : "This storage is not permanent, so there is nothing to back up. Backups and restore come with the Mac app's own vault folder.";
}
