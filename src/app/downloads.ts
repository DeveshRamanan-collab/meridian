/**
 * Health exports that arrive in Downloads (PLAN.md 14, M3), usually by AirDrop from the iPhone.
 *
 * While the person's own vault is open from its folder on this Mac, the platform layer looks
 * in Downloads once a minute for an export newer than the last import. This file holds what
 * it found and what the person does about it. Nothing is imported until they say so: then
 * the file's digest is compared with the imports already in the vault, the file is read, and
 * the import starts through the same path as a dropped file.
 *
 * Every file call is the platform layer's (`src/platform/mac.ts`); file names from Downloads
 * are untrusted text and are only ever shown as text.
 */
import { computed, effect, signal, type ReadonlySignal } from "@preact/signals";
import type { MeridianCore, VaultInfo } from "@/contracts";
import { errorCode, notify, setBadge } from "@/platform/desktop";
import type { FoundExport } from "@/platform/downloads";
import type { MacPlatform } from "@/platform/mac";
import { formatBytes } from "@/ui/format";
import { core } from "./core";
import { diskVault, macPlatform } from "./disk-vault";
import { importOpen, isImporting, openImport, startImport } from "./import/state";
import { announce } from "./ui";
import { onDemo } from "./vaults";

export type FoundState =
  /** Found and waiting for the person. */
  | "new"
  /** Comparing its digest with the imports already in the vault. */
  | "checking"
  /** Reading it from Downloads. */
  | "reading"
  /** The same archive was imported before; nothing to do. */
  | "already"
  /** Too large to read from here; shown in Finder to be dropped on the window. */
  | "too_big"
  | "failed";

export interface FoundInDownloads {
  file: FoundExport;
  state: FoundState;
  /** Why it could not be read, for "failed". */
  problem: string | null;
  /** When the same archive was imported, for "already". */
  importedAt?: number;
}

const foundSignal = signal<FoundInDownloads | null>(null);
const watchingSignal = signal(false);
const nothingSignal = signal<NothingNew | null>(null);

/** The export waiting in Downloads, if there is one. */
export const foundExport: ReadonlySignal<FoundInDownloads | null> = foundSignal;
/** True while Downloads is being looked at for this vault. */
export const downloadsWatched: ReadonlySignal<boolean> = watchingSignal;

/** The person asked for the latest export and Downloads held nothing newer than the last import. */
export interface NothingNew {
  /** When the newest import was made, UTC seconds; 0 when nothing has been imported yet. */
  since: number;
}

/** Set by "Import the latest export from Downloads" when it found nothing, until the import layer closes. */
export const nothingInDownloads: ReadonlySignal<NothingNew | null> = nothingSignal;

interface Watching {
  core: MeridianCore;
  mac: MacPlatform;
  /** The newest import's time, UTC seconds: only exports changed after it are new. */
  lastImport: number;
  stop(): void;
  check(): Promise<void>;
}

let watching: Watching | null = null;

const newestImport = (info: Pick<VaultInfo, "snapshots">): number => info.snapshots.reduce((t, s) => Math.max(t, s.importedAt), 0);

function clearFound(): void {
  const w = watching;
  if (foundSignal.peek() && w) void setBadge(w.mac.desktop, "");
  foundSignal.value = null;
}

function stopWatching(): void {
  clearFound();
  nothingSignal.value = null;
  watching?.stop();
  watching = null;
  watchingSignal.value = false;
}

function report(w: Watching, file: FoundExport): void {
  if (watching !== w) return;
  const shown = foundSignal.peek();
  // The newest export wins, and one the person is already acting on is not replaced under them.
  if (shown && (shown.state === "checking" || shown.state === "reading" || shown.file.modifiedAt >= file.modifiedAt)) return;
  foundSignal.value = { file, state: "new", problem: null };
  nothingSignal.value = null;
  const size = formatBytes(file.bytes);
  announce(`A new Health export is in Downloads (${size}).`);
  void notify(w.mac.desktop, `New Health export found in Downloads (${size}). Open Meridian to import it.`);
  void setBadge(w.mac.desktop, "1");
}

async function startWatching(c: MeridianCore, mac: MacPlatform, o: WatchTiming): Promise<void> {
  const w: Watching = { core: c, mac, lastImport: 0, stop: () => {}, check: async () => {} };
  watching = w;
  const info = await c.vault.info().catch(() => null);
  if (watching !== w || !info) return;
  w.lastImport = newestImport(info);
  const stopChange = c.vault.onChange((next) => {
    w.lastImport = newestImport(next);
    // An export that is older than the newest import has been dealt with, however it got in.
    const shown = foundSignal.peek();
    if (shown && shown.state === "new" && shown.file.modifiedAt <= w.lastImport) clearFound();
  });
  const watch = mac.watchExports(() => w.lastImport, (file) => report(w, file), o);
  w.stop = () => {
    stopChange();
    watch.stop();
  };
  w.check = watch.check;
  watchingSignal.value = true;
}

export interface WatchTiming {
  /** How often Downloads is looked at. Default one minute. */
  intervalMs?: number;
  /** How long a file has to keep its size before it counts as arrived. Default 5 s. */
  settleMs?: number;
}

/**
 * Looks in Downloads whenever the person's own vault is open from its folder on this Mac,
 * and stops for the demo vault, a vault in memory, or no vault. The page's entry point calls
 * this once. Returns a function that stops it for good.
 */
export function watchDownloads(o: WatchTiming = {}): () => void {
  // Only the answer matters: looking at the disk again (Settings, "Check again") does not restart the watch.
  const own = computed(() => diskVault.value.kind === "on" && !onDemo.value);
  const dispose = effect(() => {
    const c = core.value;
    const onDisk = own.value;
    stopWatching();
    const mac = onDisk ? macPlatform() : null;
    if (c && mac && c.mode === "real") void startWatching(c, mac, o);
  });
  // "Nothing new" answers one request; it is not kept for the next time the import layer opens.
  const disposeNote = effect(() => {
    if (!importOpen.value) nothingSignal.value = null;
  });
  return () => {
    dispose();
    disposeNote();
    stopWatching();
  };
}

const still = (w: Watching, file: FoundExport) => watching === w && foundSignal.peek()?.file === file;

/**
 * The person said to import the export that was found. An archive already in the vault is
 * not read again; one too large to read here is shown in Finder to be dropped on the window.
 */
export async function importFound(): Promise<void> {
  const w = watching;
  const shown = foundSignal.peek();
  if (!w || !shown || shown.state === "checking" || shown.state === "reading" || isImporting()) return;
  const file = shown.file;
  foundSignal.value = { file, state: "checking", problem: null };
  // A digest that cannot be worked out is no reason to refuse: the core recognises an identical archive too.
  const [digest, info] = await Promise.all([w.mac.exportDigest(file).catch(() => null), w.core.vault.info().catch(() => null)]);
  if (!still(w, file)) return;
  const before = digest && info ? info.snapshots.find((s) => s.archiveDigest === digest) : undefined;
  if (before) {
    foundSignal.value = { file, state: "already", problem: null, importedAt: before.importedAt };
    void setBadge(w.mac.desktop, "");
    return;
  }
  foundSignal.value = { file, state: "reading", problem: null };
  let input: Awaited<ReturnType<MacPlatform["readExport"]>>;
  try {
    input = await w.mac.readExport(file);
  } catch (e) {
    if (!still(w, file)) return;
    if (errorCode(e) === "EFBIG") {
      foundSignal.value = { file, state: "too_big", problem: null };
      void w.mac.revealInFinder(file.path).catch(() => undefined);
    } else {
      const said = (e instanceof Error ? e.message : "").replace(/^[A-Z][A-Z0-9_]+:\s*/, "").trim();
      foundSignal.value = { file, state: "failed", problem: said ? `The system said: ${said}` : null };
    }
    return;
  }
  if (!still(w, file)) return;
  clearFound();
  openImport();
  if (input.kind === "file") startImport(new File([input.file], input.name));
}

/** Shows the export in Finder again, for one too large to read from here. */
export function revealFound(): void {
  const w = watching;
  const shown = foundSignal.peek();
  if (w && shown) void w.mac.revealInFinder(shown.file.path).catch(() => undefined);
}

/** "Not now": the offer goes away. The same file is not offered again in this session. */
export function dismissFound(): void {
  clearFound();
}

/**
 * "Import the latest export from Downloads": looks now and imports the newest export that
 * is newer than the last import. Choosing the command is the person's go-ahead.
 */
export async function importLatest(): Promise<"importing" | "none" | "unavailable"> {
  const w = watching;
  if (!w) {
    openImport();
    return "unavailable";
  }
  nothingSignal.value = null;
  // One import at a time: while one runs, the command only brings its screen forward.
  if (isImporting()) {
    openImport();
    return "importing";
  }
  if (!foundSignal.peek()) {
    const newest = (await w.mac.findExports(w.lastImport).catch(() => []))[0];
    if (watching !== w) return "unavailable";
    if (newest && !foundSignal.peek()) foundSignal.value = { file: newest, state: "new", problem: null };
  }
  openImport();
  if (!foundSignal.peek()) {
    nothingSignal.value = { since: w.lastImport };
    announce("There is no new export in Downloads.");
    return "none";
  }
  await importFound();
  return "importing";
}

/** "Close" on the note that Downloads held nothing new. */
export function dismissNothing(): void {
  nothingSignal.value = null;
}

/** Tests and previews only: puts an export on offer, or the note that there is none, without a Mac. */
export function showFound(found: FoundInDownloads | null, nothing: NothingNew | null = null): void {
  foundSignal.value = found;
  nothingSignal.value = nothing;
}
