/**
 * The person's own vault on this Mac's disk (PLAN.md 14, B13).
 *
 * In the installed Mac app, with full access allowed, the vault is a folder under
 * Application Support and the core reads and writes it through the page. Anywhere else (a
 * browser, the artifact panel, access not allowed yet) the vault is held in the worker's
 * memory for the session, as before. This file decides which, asks for access only from the
 * person's click, and offers Meridian's own encrypted volume where FileVault is off.
 *
 * Every call that touches the Mac goes through `src/platform`; this file only decides what
 * to ask for and says what happened.
 */
import { signal, type ReadonlySignal } from "@preact/signals";
import type { CoreError, MeridianCore, VaultInfo } from "@/contracts";
import { accessState, errorCode, managePermissions, openDesktop, requestAccess, type AccessState, type Desktop } from "@/platform/desktop";
import { openMacPlatform, type MacPlatform } from "@/platform/mac";
import type { StartOptions } from "@/workers/start";
import { core } from "./core";
import { importView } from "./import/state";
import { announce } from "./ui";
import { onDemo, openOwnVault } from "./vaults";

/** What this window can do about keeping the vault on disk. */
export type DiskVault =
  /** Not looked at yet. */
  | { kind: "checking" }
  /** No Mac to keep it on: a browser, the artifact panel, or another system. The vault is held in memory. */
  | { kind: "none" }
  /** The installed app, but full access has not been allowed. `denied`: the person said no before. */
  | { kind: "ask"; denied: boolean }
  /** The vault folder on this Mac is in use. `volume`: it sits in Meridian's own encrypted volume. */
  | { kind: "on"; fileVault: "on" | "off" | "unknown"; volume: boolean };

/** What the app needs from the platform and the core's start; replaced in tests and previews. */
export interface DiskDeps {
  openDesktop(): Promise<Desktop | null>;
  accessState(d: Desktop | null): Promise<AccessState>;
  requestAccess(d: Desktop | null): Promise<AccessState>;
  managePermissions(d: Desktop | null): Promise<boolean>;
  openMacPlatform(d?: Desktop | null): Promise<MacPlatform | null>;
  createCore(o?: StartOptions): Promise<MeridianCore>;
}

const stateSignal = signal<DiskVault>({ kind: "checking" });
const busySignal = signal<"access" | "volume" | "check" | null>(null);
const problemSignal = signal<string | null>(null);

export const diskVault: ReadonlySignal<DiskVault> = stateSignal;
/** What is being done about the disk vault right now, so its buttons can wait. */
export const diskBusy: ReadonlySignal<"access" | "volume" | "check" | null> = busySignal;
/** Why the last thing asked for here did not happen, in a sentence. */
export const diskProblem: ReadonlySignal<string | null> = problemSignal;

let deps: DiskDeps | null = null;
let desktop: Desktop | null = null;
let mac: MacPlatform | null = null;

/** The Mac the open vault is kept on, for what needs its folder (backups, exports in Downloads). Null while the vault is in memory. */
export function macPlatform(): MacPlatform | null {
  return stateSignal.peek().kind === "on" ? mac : null;
}

/** Says how the Mac and the core are reached. The page's entry point calls this once, before the first vault opens. */
export function setDiskDeps(next: Omit<DiskDeps, "openDesktop" | "accessState" | "requestAccess" | "managePermissions" | "openMacPlatform"> & Partial<DiskDeps>): void {
  deps = { openDesktop, accessState, requestAccess, managePermissions, openMacPlatform, ...next };
}

/**
 * Right after the app is opened, Claude may not know this page's permissions yet (it is signing
 * in, or learning which version of the page this is), and full access reads "unavailable" for a
 * moment although it was allowed. The launch waits this long for a real answer before it holds
 * the vault in memory, and then keeps looking for a while, so that a vault on this Mac is never
 * taken for one that is not there.
 */
const SETTLE_MS = 8000;
const SETTLE_STEP_MS = 250;
const WATCH_MS = 120_000;
const WATCH_STEP_MS = 2000;

/** Remembered on this device once the vault has been opened from its folder, so a later launch without access can say the vault is there. */
const ON_MAC_KEY = "meridian.vault-on-mac";

function rememberOnMac(): void {
  try {
    localStorage.setItem(ON_MAC_KEY, "1");
  } catch {
    // Without storage the note says only that nothing is being kept.
  }
}

/** True when the vault was opened from its folder on this Mac before, as far as this device remembers. */
export function vaultWasOnMac(): boolean {
  try {
    return localStorage.getItem(ON_MAC_KEY) === "1";
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** The sentences for a failed call to the Mac, by the code its message starts with. */
const PROBLEMS: Record<string, string> = {
  EKEYCHAIN: "The passphrase of the vault's encrypted volume is not in your Keychain, so the volume could not be opened.",
  EHDIUTIL: "macOS could not create or open the encrypted volume.",
  EACCES: "Meridian is not allowed to use its folder in Application Support.",
  EPERM: "Meridian is not allowed to use its folder in Application Support.",
  ENOSPC: "There is not enough free space on this disk.",
  ENOTSUP: "The window has to be in front for this. Bring it forward and try again.",
};

/** What to say when the Mac refused something. The system's own words follow as they came, as text. */
export function diskProblemWords(e: unknown, fallback = "The vault folder could not be opened."): string {
  const code = errorCode(e);
  const said = (e instanceof Error ? e.message : typeof e === "string" ? e : "").replace(/^[A-Z][A-Z0-9_]+:\s*/, "").trim();
  const sentence = PROBLEMS[code] ?? fallback;
  return said ? `${sentence} The system said: ${said}` : sentence;
}

/** What `MacPlatform.openVault()` would report as protecting the vault, without opening it. */
export function protectionOf(state: DiskVault): VaultInfo["encrypted"] | null {
  if (state.kind !== "on") return null;
  if (state.volume) return "volume";
  return state.fileVault === "on" ? "filevault" : state.fileVault === "off" ? "no" : "unknown";
}

/** Whether this window may use the Mac now. Asks the person nothing. `settle`: at a launch, wait out the moment the answer is not known yet. */
async function look(settle = false): Promise<Exclude<DiskVault, { kind: "on" }> | "granted"> {
  const d = deps;
  if (!d) return { kind: "none" };
  desktop = desktop ?? (await d.openDesktop().catch(() => null));
  const state = () => (desktop ? d.accessState(desktop).catch(() => "unavailable" as const) : Promise.resolve("unavailable" as const));
  let access = await state();
  // Only the app's own window has files; anywhere else "unavailable" is the final answer.
  if (settle && access === "unavailable" && desktop?.fs) {
    const until = Date.now() + SETTLE_MS;
    while (access === "unavailable" && Date.now() < until) {
      await sleep(SETTLE_STEP_MS);
      access = await state();
    }
  }
  if (access !== "granted") {
    mac = null;
    return access === "prompt" || access === "denied" ? { kind: "ask", denied: access === "denied" } : { kind: "none" };
  }
  mac = mac ?? (await d.openMacPlatform(desktop).catch(() => null));
  return mac ? "granted" : { kind: "none" };
}

/** Looks at what this window can do and what protects the disk, without asking the person anything. */
export async function probeDisk(): Promise<DiskVault> {
  const seen = await look();
  const next: DiskVault = seen === "granted" && mac ? { kind: "on", fileVault: await mac.fileVault().catch(() => "unknown" as const), volume: await mac.hasVolume().catch(() => false) } : seen === "granted" ? { kind: "none" } : seen;
  stateSignal.value = next;
  return next;
}

/**
 * Starts the person's own vault: from its folder on this Mac where that is allowed, in memory
 * otherwise. This is the `own` starter of `setVaultStarters`. A folder that cannot be opened
 * rejects with `storage_unavailable` and a sentence; it never falls back to an empty vault in
 * memory, which would look as if the person's data had gone.
 */
export async function startOwnVault(): Promise<MeridianCore> {
  const d = deps;
  if (!d) throw { code: "internal", message: "The page did not say how its vault is started." } satisfies CoreError;
  const seen = await look(true);
  if (seen !== "granted" || !mac) {
    stateSignal.value = seen === "granted" ? { kind: "none" } : seen;
    // Still not known in the app's own window: keep looking, and move to the folder once it is.
    if (seen !== "granted" && seen.kind === "none" && desktop?.fs) watchAccess();
    return d.createCore();
  }
  let vault: Awaited<ReturnType<MacPlatform["openVault"]>>;
  try {
    vault = await mac.openVault();
  } catch (e) {
    stateSignal.value = { kind: "on", fileVault: "unknown", volume: false };
    throw { code: "storage_unavailable", message: diskProblemWords(e) } satisfies CoreError;
  }
  // What the vault was opened with is what the screens say, so the two cannot disagree.
  stateSignal.value = { kind: "on", fileVault: vault.encrypted === "filevault" ? "on" : vault.encrypted === "no" ? "off" : "unknown", volume: vault.encrypted === "volume" };
  rememberOnMac();
  return d.createCore({ ...vault });
}

let watching = false;

/**
 * After a launch that could not learn whether full access is allowed: asks again every two
 * seconds for two minutes. Allowed: an empty vault in memory is replaced by the one in its
 * folder (nothing is lost, and a vault with data is never replaced unasked). Not allowed yet or
 * refused: the offer to keep the vault on this Mac appears.
 */
function watchAccess(): void {
  if (watching) return;
  watching = true;
  const until = Date.now() + WATCH_MS;
  const tick = async (): Promise<void> => {
    const d = deps;
    if (!d || !desktop || Date.now() > until || stateSignal.peek().kind !== "none") {
      watching = false;
      return;
    }
    const access = await d.accessState(desktop).catch(() => "unavailable" as const);
    if (access === "unavailable") {
      setTimeout(() => void tick(), WATCH_STEP_MS);
      return;
    }
    watching = false;
    if (access === "granted" && !onDemo.peek() && importView.peek().state !== "importing" && !(await vaultHasData())) {
      await openOwnVault();
      return;
    }
    stateSignal.value = { kind: "ask", denied: access === "denied" };
  };
  setTimeout(() => void tick(), WATCH_STEP_MS);
}

/** True when the vault on screen has anything in it. An unreadable vault counts as full, to be safe. */
async function vaultHasData(): Promise<boolean> {
  const c = core.peek();
  if (!c) return false;
  return c.vault.info().then(
    (v) => v.head !== null,
    () => true,
  );
}

export type DiskOutcome = "opened" | "refused" | "failed" | "unavailable" | "busy" | "has_data" | "unchanged";

/**
 * "Create local vault": asks for full access, which the person answers in Claude's own
 * dialog, then opens the vault from its folder. Call it from a click. The vault held in
 * memory until now is not carried over; the screen says so before this is called.
 */
export async function keepOnThisMac(): Promise<DiskOutcome> {
  const d = deps;
  if (!d || !desktop) return "unavailable";
  if (busySignal.peek()) return "busy";
  busySignal.value = "access";
  problemSignal.value = null;
  try {
    // The question has to be asked straight from the click, so nothing is awaited before it.
    // A "Don't allow" is kept, and then no question appears: the app's Permissions dialog is where it is changed.
    const before = stateSignal.peek();
    const access =
      before.kind === "ask" && before.denied
        ? await d.managePermissions(desktop).then(
            () => d.accessState(desktop),
            () => "denied" as const,
          )
        : await d.requestAccess(desktop).catch(() => "unavailable" as const);
    if (access !== "granted") {
      stateSignal.value = access === "unavailable" ? { kind: "none" } : { kind: "ask", denied: access === "denied" };
      // After a refusal the row itself says so and how to allow it; the line underneath is for what the row does not say.
      if (access === "denied") announce("Full access was not allowed. The vault stays in memory.");
      else problemSignal.value = access === "prompt" ? "Nothing was allowed yet, so the vault stays in memory." : "This window cannot keep a vault on disk.";
      return access === "unavailable" ? "unavailable" : "refused";
    }
    if (!(await openOwnVault())) return "failed";
    if (stateSignal.peek().kind !== "on") {
      problemSignal.value = "Access is allowed, but this is not a Mac Meridian can keep a vault folder on. The vault stays in memory.";
      return "unavailable";
    }
    announce("Your vault is now kept in a folder on this Mac.");
    return "opened";
  } finally {
    busySignal.value = null;
  }
}

/**
 * Creates Meridian's own encrypted volume and opens the vault inside it. Only while the vault
 * is empty: a vault that already has data is not moved, so the volume is not offered then.
 * The settings chosen so far are brought into the new, empty vault.
 */
export async function createEncryptedVolume(): Promise<DiskOutcome> {
  if (!mac || stateSignal.peek().kind !== "on") return "unavailable";
  if (busySignal.peek()) return "busy";
  busySignal.value = "volume";
  problemSignal.value = null;
  try {
    if (await vaultHasData()) {
      problemSignal.value = "The vault already has data in it, and data is not moved into a new volume. FileVault can still encrypt the whole disk.";
      return "has_data";
    }
    const chosen = await core.peek()?.vault.settings().catch(() => null);
    try {
      await mac.createVolume();
    } catch (e) {
      problemSignal.value = diskProblemWords(e, "The encrypted volume could not be created.");
      return "failed";
    }
    if (!(await openOwnVault())) return "failed";
    const opened = core.peek();
    if (chosen && opened && !(await vaultHasData())) await opened.vault.updateSettings(chosen).catch(() => undefined);
    announce("The vault is now kept in an encrypted volume. Its passphrase is in your Keychain.");
    return "opened";
  } finally {
    busySignal.value = null;
  }
}

/**
 * "Check again": asks macOS once more what protects the disk. When the answer differs from
 * what the open vault was started with (FileVault was turned on meanwhile), the vault is
 * opened again so every screen says what is true now. Its data is on disk and is untouched.
 */
export async function recheckProtection(shown: VaultInfo["encrypted"]): Promise<DiskOutcome> {
  if (busySignal.peek()) return "busy";
  busySignal.value = "check";
  problemSignal.value = null;
  try {
    const now = protectionOf(await probeDisk());
    if (now === null) return "unavailable";
    if (now === shown) {
      announce(now === "no" ? "Nothing has changed: FileVault is still off." : "Nothing has changed.");
      return "unchanged";
    }
    if (!(await openOwnVault())) return "failed";
    announce(now === "filevault" ? "FileVault is on. The vault is protected." : "The vault's protection has changed.");
    return "opened";
  } finally {
    busySignal.value = null;
  }
}

/** Tests and previews only. */
export function resetDisk(state: DiskVault = { kind: "checking" }): void {
  deps = null;
  desktop = null;
  mac = null;
  stateSignal.value = state;
  busySignal.value = null;
  problemSignal.value = null;
}
