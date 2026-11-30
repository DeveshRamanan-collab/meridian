/**
 * A time setting that has been chosen but not saved yet, and the core's preview of it.
 *
 * Choosing another sleep-date rule or time zone asks the core what that would do to the days
 * already in the vault (`vault.previewSettings`, which writes nothing). If nothing would
 * change, as on a new vault, the choice is saved at once. Otherwise it waits here, shown
 * under its control, until the person applies it or keeps things as they are.
 */
import { signal } from "@preact/signals";
import type { DayColumnInfo, MeridianCore, Settings, SettingsPreview } from "@/contracts";
import { onVaultSwitch } from "../../core";
import { announce } from "../../ui";
import { changesAnything } from "./preview-rules";

export type SaveSettings = (patch: Partial<Settings>, what: string) => Promise<boolean>;

export interface PendingChange {
  patch: Partial<Settings>;
  /** The setting's name, for "… saved". */
  what: string;
}

export type PreviewState =
  /** Asked for. `slow` turns true when the answer has taken long enough to be worth saying so. */
  | (PendingChange & { state: "working"; slow: boolean })
  /** `columns` names and gives the unit of each compared column; empty when the core could not say, and then the lists are left out. */
  | (PendingChange & { state: "ready"; preview: SettingsPreview; columns: DayColumnInfo[] })
  | (PendingChange & { state: "failed"; message: string });

export const pendingChange = signal<PreviewState | null>(null);

/** How long a preview may take before the screen says it is being worked out. */
export const SLOW_AFTER_MS = 180;

let asked = 0;

function messageOf(e: unknown): string {
  const said = e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message).trim() : "";
  return said || "The core did not say why.";
}

/**
 * Asks the core what a change would do, then either saves it at once (nothing would change,
 * and `auto` allows it) or leaves it waiting with its preview. A later call, `keepAsIs` or a
 * vault switch overtakes it.
 */
export async function askChange(c: MeridianCore, change: PendingChange, save: SaveSettings, o: { auto?: boolean } = {}): Promise<"saved" | "shown" | "failed" | "dropped"> {
  const mine = ++asked;
  const pending: PendingChange = { patch: change.patch, what: change.what };
  pendingChange.value = { ...pending, state: "working", slow: false };
  const timer = setTimeout(() => {
    const now = pendingChange.peek();
    if (mine === asked && now?.state === "working") pendingChange.value = { ...now, slow: true };
  }, SLOW_AFTER_MS);
  let preview: SettingsPreview;
  try {
    preview = await c.vault.previewSettings(pending.patch);
  } catch (e) {
    clearTimeout(timer);
    if (mine !== asked) return "dropped";
    pendingChange.value = { ...pending, state: "failed", message: messageOf(e) };
    return "failed";
  }
  if (mine !== asked) {
    clearTimeout(timer);
    return "dropped";
  }
  if (!changesAnything(preview) && o.auto !== false) {
    clearTimeout(timer);
    asked++;
    pendingChange.value = null;
    await save(pending.patch, pending.what);
    return "saved";
  }
  let columns: DayColumnInfo[] = [];
  if (preview.to && preview.columns.length) {
    try {
      columns = (await c.query.days({ from: preview.to, to: preview.to, columns: preview.columns })).info;
    } catch {
      // Without the names and units the lists of figures are left out. The counts and the example need neither.
      columns = [];
    }
  }
  clearTimeout(timer);
  if (mine !== asked) return "dropped";
  pendingChange.value = { ...pending, state: "ready", preview, columns };
  announce("The preview is ready. Nothing has been changed yet.");
  return "shown";
}

/** Drops the waiting change, and any answer still on its way. */
export function keepAsIs(): void {
  asked++;
  pendingChange.value = null;
}

/** Saves the waiting change. Not while its preview is still being worked out. */
export async function applyChange(save: SaveSettings): Promise<boolean> {
  const p = pendingChange.peek();
  if (!p || p.state === "working") return false;
  asked++;
  pendingChange.value = null;
  return save(p.patch, p.what);
}

/**
 * Another setting that recomputes the days was just saved, so a preview on screen compares
 * against settings that no longer apply. It is asked for again, and stays waiting even if
 * the answer is now that nothing would change.
 */
export function refreshPreview(c: MeridianCore, save: SaveSettings): void {
  const p = pendingChange.peek();
  if (p) void askChange(c, p, save, { auto: false });
}

onVaultSwitch(keepAsIs);
