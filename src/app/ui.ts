/**
 * Interface state that is not the selection: which overlays are open, the appearance
 * choice, and what the evidence drawer is showing. Signals, so any part of the shell can
 * read or change them without props.
 */
import { effect, signal } from "@preact/signals";
import type { FactId, ReceiptId } from "@/contracts";
import { onVaultSwitch } from "./core";

export const paletteOpen = signal(false);
export const shortcutsOpen = signal(false);
export const askOpen = signal(false);
export const moreOpen = signal(false);
/** The floating quick-log panel (PLAN.md 23.2): one check-in in a few keys, from any screen. */
export const quickLogOpen = signal(false);

/** Text announced politely to screen readers (PLAN.md 27: new insights are announced). */
export const announcement = signal("");

export function announce(text: string): void {
  // Clearing first makes a repeated message speak again.
  announcement.value = "";
  queueMicrotask(() => {
    announcement.value = text;
  });
}

// ───────────────────────────────────────────────────────────── evidence drawer

export interface EvidenceTarget {
  fact?: FactId;
  receipt?: ReceiptId;
  /** The claim in one sentence, shown at once while the receipt loads. */
  claim?: string;
}

export const evidenceTarget = signal<EvidenceTarget | null>(null);
/** Stays set while the drawer slides shut, so its contents do not vanish mid-animation. */
export const evidenceShown = signal<EvidenceTarget | null>(null);

export function openEvidence(target: EvidenceTarget): void {
  evidenceShown.value = target;
  evidenceTarget.value = target;
}

export function closeEvidence(): void {
  evidenceTarget.value = null;
}

// A fact or receipt belongs to one vault: the drawer does not stay open over another.
onVaultSwitch(() => {
  evidenceTarget.value = null;
  evidenceShown.value = null;
});

/** Closes the topmost overlay. Returns false when nothing was open. */
export function closeTopOverlay(): boolean {
  if (paletteOpen.value) paletteOpen.value = false;
  else if (shortcutsOpen.value) shortcutsOpen.value = false;
  else if (quickLogOpen.value) quickLogOpen.value = false;
  else if (moreOpen.value) moreOpen.value = false;
  else if (askOpen.value) askOpen.value = false;
  else if (evidenceTarget.value) closeEvidence();
  else return false;
  return true;
}

// ───────────────────────────────────────────────────────────── appearance

export type Appearance = "system" | "night" | "daylight";
export type MotionChoice = "system" | "reduced" | "full";

function remembered<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key) as T | null;
    return v && allowed.includes(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private windows and previews have no storage; the choice then lasts for this visit.
  }
}

export const appearance = signal<Appearance>(remembered("meridian.appearance", ["system", "night", "daylight"] as const, "system"));
export const motionChoice = signal<MotionChoice>(remembered("meridian.motion", ["system", "reduced", "full"] as const, "system"));

/** Applies the appearance and motion choices to the page. Call once from the shell. */
export function installAppearance(): () => void {
  const root = document.documentElement;
  const stopTheme = effect(() => {
    const a = appearance.value;
    if (a === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", a === "night" ? "dark" : "light");
    remember("meridian.appearance", a);
  });
  const stopMotion = effect(() => {
    const m = motionChoice.value;
    if (m === "system") root.removeAttribute("data-motion");
    else root.setAttribute("data-motion", m);
    remember("meridian.motion", m);
  });
  return () => {
    stopTheme();
    stopMotion();
  };
}

export function cycleAppearance(): Appearance {
  const order: Appearance[] = ["system", "night", "daylight"];
  const next = order[(order.indexOf(appearance.value) + 1) % order.length]!;
  appearance.value = next;
  return next;
}
