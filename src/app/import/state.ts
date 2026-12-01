/**
 * The import in progress, as signals (PLAN.md 8 step 3, 16.5, 16.6).
 *
 * One import runs at a time. The core does the work and owns the truth: this file starts
 * it, relays progress, and maps the receipt's outcome to what the Portal shows. Nothing on
 * screen changes until the core publishes a snapshot and reports it through `vault.onChange`.
 */
import { batch, signal, type ReadonlySignal } from "@preact/signals";
import type { CoreError, ImportProgress, ImportReceipt, MeridianCore } from "@/contracts";
import type { PortalState } from "@/ui/portal/Portal";
import { core, onVaultSwitch } from "../core";
import { announce } from "../ui";
import { onDemo, openOwnVault } from "../vaults";

export interface ImportView {
  state: PortalState;
  progress: ImportProgress | null;
  receipt: ImportReceipt | null;
  fileName: string | undefined;
  /** Why an import could not even start, or broke without a receipt. */
  problem: string | null;
  /** The same file can be tried again. */
  retryable: boolean;
}

const idle: ImportView = {
  state: "idle",
  progress: null,
  receipt: null,
  fileName: undefined,
  problem: null,
  retryable: false,
};

const viewSignal = signal<ImportView>(idle);
const openSignal = signal(false);
/** The receipt on screen in the receipt view: an import id, or null for the Portal. */
const receiptSignal = signal<string | null>(null);

export const importView: ReadonlySignal<ImportView> = viewSignal;
export const importOpen: ReadonlySignal<boolean> = openSignal;
export const receiptShown: ReadonlySignal<string | null> = receiptSignal;

/** Screenshots only: hold the Portal's animation on the last progress event. */
export const portalFrozen = signal(false);

let running: { cancel(): void } | null = null;
let lastFile: File | null = null;

/** Why no import can start right now, in a sentence, or null. */
const holdSignal = signal<string | null>(null);

/**
 * Keeps imports from starting while something else has the whole vault in hand (a backup
 * being copied, a restore). `why` is what the person is told if they try. Call the returned
 * function when it is over.
 */
export function holdImports(why: string): () => void {
  holdSignal.value = why;
  return () => {
    if (holdSignal.peek() === why) holdSignal.value = null;
  };
}

const publishedListeners = new Set<(receipt: ImportReceipt, c: MeridianCore) => void>();

/**
 * Calls back each time an import has just been published into the vault on screen: at the end
 * of an import, or when a staged one is published after its review. Opening an older receipt
 * does not count. Returns what stops the calls.
 */
export function onImportPublished(cb: (receipt: ImportReceipt, c: MeridianCore) => void): () => void {
  publishedListeners.add(cb);
  return () => void publishedListeners.delete(cb);
}

function tellPublished(receipt: ImportReceipt, c: MeridianCore | null = core.peek()): void {
  if (!c || receipt.outcome !== "published") return;
  for (const cb of [...publishedListeners]) cb(receipt, c);
}

export function isImporting(): boolean {
  return viewSignal.peek().state === "importing";
}

/** What the Portal shows for a receipt. */
export function stateForOutcome(outcome: ImportReceipt["outcome"]): PortalState {
  switch (outcome) {
    case "published":
    case "identical":
      return "done";
    case "staged_for_review":
      return "review";
    case "cancelled":
      return "cancelled";
    case "refused_incomplete":
    case "failed":
      return "failed";
  }
}

/** True for the files an import accepts: Apple's ZIP, or the export.xml inside it. */
export function looksLikeExport(name: string): boolean {
  return /\.(zip|xml)$/i.test(name.trim());
}

/**
 * The demo vault is only for looking around, so an import asked for while it is on screen
 * goes into the person's own vault: the demo is left first, and `then` runs once their vault
 * is open. Returns true when it took the request over.
 */
function leaveDemoFirst(then: () => void): boolean {
  if (!onDemo.peek()) return false;
  void openOwnVault().then((ok) => {
    if (!ok) return;
    announce("You have left the demo. Imports go into your own vault.");
    then();
  });
  return true;
}

export function openImport(): void {
  if (leaveDemoFirst(openImport)) return;
  batch(() => {
    receiptSignal.value = null;
    openSignal.value = true;
    // A finished import leaves its result on the Portal until the next time it is opened fresh.
    const v = viewSignal.peek();
    if (v.state === "cancelled") viewSignal.value = idle;
  });
}

export function openReceipt(importId: string): void {
  batch(() => {
    receiptSignal.value = importId;
    openSignal.value = true;
  });
}

/** Back from a receipt to the Portal. */
export function backToPortal(): void {
  receiptSignal.value = null;
}

/** Hides the layer. An import that is running keeps running, shown as a pill in the top bar. */
export function closeImport(): void {
  batch(() => {
    openSignal.value = false;
    receiptSignal.value = null;
    const v = viewSignal.peek();
    if (v.state === "done" || v.state === "cancelled" || v.state === "failed" || v.state === "over") viewSignal.value = idle;
  });
}

export function setDragOver(over: boolean): void {
  const v = viewSignal.peek();
  if (over && v.state === "idle") viewSignal.value = { ...v, state: "over" };
  else if (!over && v.state === "over") viewSignal.value = { ...v, state: "idle" };
}

export function startImport(file: File, c: MeridianCore | null = core.peek()): void {
  // A file dropped on the window while the demo is on screen: leave the demo, then import it.
  if (
    c === core.peek() &&
    leaveDemoFirst(() => {
      openImport();
      startImport(file);
    })
  )
    return;
  if (!c || isImporting()) return;
  const held = holdSignal.peek();
  if (held) {
    // The same file can be tried again once the vault is free.
    lastFile = file;
    viewSignal.value = { ...idle, state: "failed", fileName: file.name, problem: held, retryable: true };
    return;
  }
  if (!looksLikeExport(file.name)) {
    lastFile = null;
    viewSignal.value = {
      ...idle,
      state: "failed",
      fileName: file.name,
      problem: "That file is not a Health export. Choose the export ZIP from your iPhone, or the export.xml inside it.",
    };
    return;
  }
  lastFile = file;
  viewSignal.value = {
    state: "importing",
    progress: null,
    receipt: null,
    fileName: file.name,
    problem: null,
    retryable: true,
  };
  announce(`Importing ${file.name}`);
  let handle;
  try {
    handle = c.ingest.importArchive({ kind: "file", file, name: file.name });
  } catch (e) {
    viewSignal.value = {
      ...idle,
      state: "failed",
      fileName: file.name,
      problem: messageOf(e),
      retryable: true,
    };
    return;
  }
  running = handle;
  const stop = handle.onProgress((p) => {
    const v = viewSignal.peek();
    if (running === handle && v.state === "importing") viewSignal.value = { ...v, progress: p };
  });
  handle.done.then(
    (receipt) => {
      stop();
      // The vault this import belonged to has left the screen: its result is not this vault's.
      if (running !== handle) return;
      running = null;
      viewSignal.value = {
        state: stateForOutcome(receipt.outcome),
        progress: viewSignal.peek().progress,
        receipt,
        fileName: file.name,
        problem: null,
        retryable: true,
      };
      announce(receipt.headline);
      tellPublished(receipt, c);
    },
    (e: unknown) => {
      stop();
      if (running !== handle) return;
      running = null;
      const cancelled = (e as CoreError | undefined)?.code === "cancelled";
      viewSignal.value = {
        state: cancelled ? "cancelled" : "failed",
        progress: null,
        receipt: null,
        fileName: file.name,
        problem: cancelled ? null : messageOf(e),
        retryable: true,
      };
      announce(cancelled ? "Import cancelled. Nothing changed." : "The import failed. Nothing changed.");
    },
  );
}

export function cancelImport(): void {
  running?.cancel();
}

export function retryImport(): void {
  if (lastFile) startImport(lastFile);
  else viewSignal.value = idle;
}

/** After a review is decided or a staged import discarded: show the new receipt, or go back to idle. */
export function settleReview(receipt: ImportReceipt | null): void {
  viewSignal.value = receipt
    ? {
        ...viewSignal.peek(),
        state: stateForOutcome(receipt.outcome),
        receipt,
        problem: null,
        retryable: true,
      }
    : idle;
  if (receipt) tellPublished(receipt);
}

function messageOf(e: unknown): string {
  const m = (e as { message?: unknown } | undefined)?.message;
  return typeof m === "string" && m ? m : "The import stopped unexpectedly.";
}

/** A different vault is on screen: stop an import into the one that left, and clear what the layer showed of it. */
export function forgetImport(): void {
  const was = running;
  running = null;
  lastFile = null;
  was?.cancel();
  batch(() => {
    viewSignal.value = idle;
    openSignal.value = false;
    receiptSignal.value = null;
  });
}

onVaultSwitch(forgetImport);

/** Tests only. */
export function resetImportState(): void {
  running = null;
  lastFile = null;
  batch(() => {
    holdSignal.value = null;
    viewSignal.value = idle;
    openSignal.value = false;
    receiptSignal.value = null;
  });
}
