/**
 * What the Body screen's soreness pins are doing right now: whether a click places a pin,
 * the pin being filled in, and the entry picked on the body. Signals, with plain functions
 * that run under Node on a mock core. Saving goes through `core.logs` only; a change is
 * `logs.edit`, which keeps every earlier version.
 */
import { signal } from "@preact/signals";
import type { LogEntry, MeridianCore } from "@/contracts";
import type { RegionId } from "@/ui/atlas/regions";
import { core, onVaultSwitch } from "../../core";
import { logClock, withdrawEntry, writeLog } from "../log/log-state";
import { againAt, entryFromPin, patchFromPin, pinFromEntry, pinProblem, placedPin, type PinDraft, type SoreEntry } from "./soreness-rules";

/** True while a click on the body places a pin instead of selecting a region. */
export const pinMode = signal(false);
/** The pin being filled in, or null. */
export const pinDraft = signal<PinDraft | null>(null);
/** The entry as it was when "Change" was pressed, while `pinDraft.editing` is set. */
export const pinOriginal = signal<SoreEntry | null>(null);
export const pinSaving = signal(false);
/** Why the last attempt to save did not go through, in plain words. */
export const pinTrouble = signal<string | null>(null);
/** The entry picked on the body or in a region's list, to show which row and which pin belong together. */
export const pinChosen = signal<string | null>(null);

/** Starts a pin at a place, or moves the one being filled in. */
export function placePin(region: RegionId, point?: [number, number, number]): void {
  pinDraft.value = placedPin(region, point, pinDraft.peek());
  pinTrouble.value = null;
}

export function patchPin(patch: Partial<Pick<PinDraft, "intensity" | "type" | "note">>): void {
  const d = pinDraft.peek();
  if (!d) return;
  pinDraft.value = { ...d, ...patch };
  pinTrouble.value = null;
}

/** Fills the form with an entry so it can be changed. */
export function changePin(entry: SoreEntry): void {
  pinOriginal.value = entry;
  pinDraft.value = pinFromEntry(entry);
  pinChosen.value = entry.id;
  pinTrouble.value = null;
}

/** A new entry at the same spot as an earlier one. */
export function logAgainAt(entry: SoreEntry): void {
  pinOriginal.value = null;
  pinDraft.value = againAt(entry);
  pinTrouble.value = null;
}

export function cancelPin(): void {
  pinDraft.value = null;
  pinOriginal.value = null;
  pinTrouble.value = null;
}

/** Saves the form: a new pin, or a new version of the one being changed. Resolves to the entry, or null when nothing was saved. */
export async function savePin(c: MeridianCore | null = core.peek()): Promise<LogEntry | null> {
  const d = pinDraft.peek();
  if (!c || !d || pinSaving.peek()) return null;
  const why = pinProblem(d);
  if (why) {
    pinTrouble.value = why;
    return null;
  }
  const original = d.editing ? pinOriginal.peek() : null;
  const now = logClock.now();
  const entry = await writeLog(c, () => (original ? c.logs.edit(original.id, patchFromPin(d)) : c.logs.add(entryFromPin(d, now))), original ? "changed" : "saved", { saving: pinSaving, problem: pinTrouble });
  if (!entry) return null;
  pinDraft.value = null;
  pinOriginal.value = null;
  pinChosen.value = entry.id;
  return entry;
}

/** Withdraws an entry from the body: its pin and its row go, and it can be put back from the region's list. */
export async function withdrawPin(entry: SoreEntry, c: MeridianCore | null = core.peek()): Promise<LogEntry | null> {
  const gone = await withdrawEntry(entry, c);
  if (gone && pinChosen.peek() === entry.id) pinChosen.value = null;
  return gone;
}

/** Everything above belongs to one vault. */
export function resetSoreness(): void {
  pinMode.value = false;
  pinDraft.value = null;
  pinOriginal.value = null;
  pinSaving.value = false;
  pinTrouble.value = null;
  pinChosen.value = null;
}

onVaultSwitch(resetSoreness);
