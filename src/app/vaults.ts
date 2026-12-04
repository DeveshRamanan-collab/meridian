/**
 * Which vault is on screen: the person's own, or the demo vault of invented data.
 *
 * The page's entry point says how each one is started (`setVaultStarters`). A preview or a
 * test that never does leaves the app with the core it was given, and then no demo is
 * offered and there is nothing to go back to.
 *
 * The demo vault is only for looking around. `onDemo` is true while it is on screen, so the
 * top bar and Settings can offer the way back, and so that an import started from the demo
 * goes into the person's own vault instead.
 */
import { computed, signal, type ReadonlySignal } from "@preact/signals";
import type { CoreError, MeridianCore, VaultInfo } from "@/contracts";
import { switchCore } from "./core";
import { announce } from "./ui";

export interface VaultStarters {
  /** Starts the core of the person's own vault. */
  own: () => Promise<MeridianCore>;
  /** Starts the demo vault. Left out: no demo is offered. */
  demo?: () => Promise<MeridianCore>;
}

const starters = signal<VaultStarters | null>(null);
const demoSignal = signal(false);

/** True while the demo vault opened from here is on screen. */
export const onDemo: ReadonlySignal<boolean> = demoSignal;

/** True when a demo vault can be opened at all. */
export const hasDemo: ReadonlySignal<boolean> = computed(() => !!starters.value?.demo);

/** True when the person's own vault can be opened (again): after the demo, or after a failed start. */
export const hasOwnVault: ReadonlySignal<boolean> = computed(() => !!starters.value);

export function setVaultStarters(next: VaultStarters | null): void {
  starters.value = next;
  if (!next) demoSignal.value = false;
}

/** Opens the person's own vault, replacing whatever is on screen. Resolves true when it is open. */
export async function openOwnVault(): Promise<boolean> {
  const s = starters.peek();
  if (!s) return false;
  demoSignal.value = false;
  return switchCore(s.own);
}

/** Opens the demo vault, replacing whatever is on screen. Resolves true when it is open. */
export async function openDemoVault(): Promise<boolean> {
  const s = starters.peek();
  if (!s?.demo) return false;
  demoSignal.value = false;
  const ok = await switchCore(s.demo);
  // Only a demo that actually opened counts, and only if nothing else was opened meanwhile.
  if (ok) demoSignal.value = true;
  return ok;
}

/** Back from the demo to the person's own vault. */
export async function leaveDemo(): Promise<boolean> {
  const ok = await openOwnVault();
  if (ok) announce("You have left the demo. This is your own vault.");
  return ok;
}

/**
 * Whether "look around with demo data" may be offered over this vault. Opening the demo
 * stops the core of the vault on screen. That costs nothing when the vault is empty or is
 * kept on disk, but a vault held only in memory would lose what was imported into it, and
 * an import that is running would be cut off. In those cases the demo is not offered.
 */
export function offersDemo(info: Pick<VaultInfo, "head" | "persistent"> | undefined, importing: boolean): boolean {
  if (!info || importing) return false;
  return info.head === null || info.persistent;
}

/**
 * What to say when no core could be started. The core's own sentence is passed on as it is;
 * the rest says only what is known here: nothing is open, and what can be tried.
 */
export function startWords(problem: Pick<CoreError, "code" | "message" | "detail">): { title: string; body: string; next: string; retry: boolean } {
  const said = problem.message.trim();
  const next = "You can try again. The demo is invented data, kept apart from your vault.";
  // A vault saved by a newer Meridian (NOTES S49): the place was reached and the vault is whole, so the core's sentence stands alone, and trying again would only refuse again.
  if (formatKind(problem) === "newer_format" && said) {
    return { title: "This vault needs a newer Meridian", body: said, next: "The demo is invented data, kept apart from your vault.", retry: false };
  }
  if (problem.code === "storage_unavailable") {
    return { title: "Your vault could not be opened", body: `Meridian could not reach the place where your vault is kept.${said ? ` ${said}` : ""}`, next, retry: true };
  }
  return { title: "Meridian could not start", body: `The part of Meridian that reads your data did not start.${said ? ` ${said}` : ""}`, next, retry: true };
}

/** The kind the core gives a refusal that is about the vault's format ("newer_format"), or null. */
function formatKind(problem: Pick<CoreError, "detail">): string | null {
  const detail = problem.detail;
  if (typeof detail !== "object" || detail === null) return null;
  const kind = (detail as { kind?: unknown }).kind;
  return typeof kind === "string" ? kind : null;
}
