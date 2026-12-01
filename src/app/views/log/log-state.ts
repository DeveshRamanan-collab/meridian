/**
 * What the Log is doing right now: the form being filled in, whether it is being saved, what
 * was saved last, and how the journal is being read. Signals, so the Log screen and the
 * quick-log panel show the same thing, and plain functions that can run under Node on a mock
 * core.
 *
 * Saving goes through `core.logs` only. An edit is `logs.edit`, which keeps every earlier
 * version; nothing is ever removed.
 */
import { signal, type Signal } from "@preact/signals";
import type { LogEntry, MeridianCore } from "@/contracts";
import { regionById, isRegionId } from "@/ui/atlas/regions";
import { core, invalidateResources, onVaultSwitch, toCoreError } from "../../core";
import { displayZone } from "../../selection";
import { announce } from "../../ui";
import { RATING_MAX, SCALES, draftFromEntry, draftProblem, emptyDraft, entryFromDraft, entryLine, localFields, patchFromDraft, scaleOf, switchForm, type Draft, type FilterId, type FormId } from "./log-rules";

/** The clock the Log reads. A preview or a test replaces `now`. */
export const logClock = { now: (): number => Math.floor(Date.now() / 1000) };

/** A body region's name for a soreness entry, or nothing for a region this build does not know. */
export function regionName(id: string): string | undefined {
  return isRegionId(id) ? regionById[id].label : undefined;
}

// ───────────────────────────────────────────────────────────── the form on the Log screen

export const draft = signal<Draft>(emptyDraft("rating", logClock.now(), displayZone.peek()));
/** The entry as it was when "Change" was pressed, while `draft.editing` is set. */
export const editing = signal<LogEntry | null>(null);
export const saving = signal(false);
/** Why the last attempt to save did not go through, in plain words. */
export const problem = signal<string | null>(null);

export interface Saved {
  entry: LogEntry;
  /** True when this was a change to an existing entry. */
  changed: boolean;
}

/** The entry saved last from the form or the quick log, for the line that confirms it. */
export const saved = signal<Saved | null>(null);

export function patchDraft(patch: Partial<Draft>): void {
  draft.value = { ...draft.peek(), ...patch };
  problem.value = null;
}

export function chooseForm(form: FormId): void {
  draft.value = switchForm(draft.peek(), form);
  problem.value = null;
}

/** "Now", or a day and a time that start from this moment. */
export function chooseWhen(when: Draft["when"]): void {
  const d = draft.peek();
  if (d.when === when) return;
  patchDraft(when === "at" ? { when, ...localFields(logClock.now(), displayZone.peek()) } : { when });
}

/** Fills the form with an entry so it can be changed. */
export function startEdit(entry: LogEntry): void {
  editing.value = entry;
  draft.value = draftFromEntry(entry, displayZone.peek());
  problem.value = null;
  saved.value = null;
}

export function cancelEdit(): void {
  const d = draft.peek();
  editing.value = null;
  draft.value = emptyDraft(d.form, logClock.now(), displayZone.peek(), d.form === "rating" || d.form === "session" ? d.key : undefined);
  problem.value = null;
}

/**
 * One write to the log, the same way from every screen that writes one: the form and the
 * quick check-in here, and the soreness pins on the Body screen, which pass their own
 * `saving` and `problem`. Resolves to the entry, or null when nothing was saved.
 */
export async function writeLog(c: MeridianCore, run: () => Promise<LogEntry>, changed: boolean, state: { saving: Signal<boolean>; problem: Signal<string | null> } = { saving, problem }): Promise<LogEntry | null> {
  state.saving.value = true;
  state.problem.value = null;
  try {
    const entry = await run();
    // The vault was switched while this was being saved: the entry belongs to the one that left.
    if (core.peek() !== c) return null;
    // A log entry changes the day's columns and every fact built on them, so every cached read is dropped.
    invalidateResources();
    announce(`${changed ? "Changed" : "Saved"}. ${entryLine(entry, displayZone.peek(), regionName)}.`);
    return entry;
  } catch (e) {
    if (core.peek() === c) state.problem.value = `Not saved. ${toCoreError(e).message}`;
    return null;
  } finally {
    state.saving.value = false;
  }
}

/** A write from the form or the quick check-in, which also shows what was saved under the form. */
async function write(c: MeridianCore, run: () => Promise<LogEntry>, changed: boolean): Promise<LogEntry | null> {
  const entry = await writeLog(c, run, changed);
  if (entry) saved.value = { entry, changed };
  return entry;
}

/** Saves the form: a new entry, or a new version of the one being changed. Resolves to the entry, or null when nothing was saved. */
export async function saveDraft(c: MeridianCore | null = core.peek()): Promise<LogEntry | null> {
  if (!c || saving.peek()) return null;
  const d = draft.peek();
  const zone = displayZone.peek();
  const now = logClock.now();
  const why = draftProblem(d, now, zone);
  if (why) {
    problem.value = why;
    return null;
  }
  const original = d.editing ? editing.peek() : null;
  const entry = await write(c, () => (original ? c.logs.edit(original.id, patchFromDraft(d, now, zone, original)) : c.logs.add(entryFromDraft(d, now, zone))), !!original);
  if (!entry) return null;
  // Ready for the next one of the same kind; a check-in keeps its scale and a session its type.
  editing.value = null;
  draft.value = emptyDraft(d.form, logClock.now(), zone, d.form === "rating" || d.form === "session" ? d.key : undefined);
  return entry;
}

// ───────────────────────────────────────────────────────────── the quick log

const QUICK_SCALE = "meridian.quicklog.scale";

function rememberedScale(): string {
  try {
    const key = localStorage.getItem(QUICK_SCALE);
    return key && scaleOf(key) ? key : "energy";
  } catch {
    return "energy";
  }
}

/** The scale the quick-log panel opens on: the one used last in this window. */
export const quickScale = signal<string>(rememberedScale());

export function chooseQuickScale(key: string): void {
  if (!scaleOf(key)) return;
  quickScale.value = key;
  try {
    localStorage.setItem(QUICK_SCALE, key);
  } catch {
    // No storage in a private window or a preview: the choice lasts for this visit.
  }
}

/** What the quick-log panel holds while it is open: the number picked, a few words, and the moment after a save when it is on its way out. */
export const quickValue = signal<number | null>(null);
export const quickNote = signal("");
export const quickDone = signal(false);

/** An empty panel, for the next time it opens. */
export function clearQuick(): void {
  quickValue.value = null;
  quickNote.value = "";
  quickDone.value = false;
  problem.value = null;
}

export function pickQuick(value: number): void {
  quickValue.value = Math.min(RATING_MAX, Math.max(0, Math.round(value)));
  problem.value = null;
}

/** The next or the previous scale, starting again with no number. */
export function cycleQuickScale(by: 1 | -1): void {
  const i = SCALES.findIndex((s) => s.key === quickScale.peek());
  chooseQuickScale(SCALES[(i + by + SCALES.length) % SCALES.length]!.key);
  quickValue.value = null;
}

/** One check-in about this moment, from the quick-log panel. */
export async function saveQuick(value: number, note = "", c: MeridianCore | null = core.peek()): Promise<LogEntry | null> {
  if (!c || saving.peek()) return null;
  const zone = displayZone.peek();
  const now = logClock.now();
  const d: Draft = { ...emptyDraft("rating", now, zone, quickScale.peek()), amount: value, note };
  const why = draftProblem(d, now, zone);
  if (why) {
    problem.value = why;
    return null;
  }
  return write(c, () => c.logs.add(entryFromDraft(d, now, zone)), false);
}

// ───────────────────────────────────────────────────────────── the journal

/** "recent" is the last two weeks up to today; "week" is the week in the top bar. */
export const journalSpan = signal<"recent" | "week">("recent");
export const journalFilter = signal<FilterId>("all");

/** Everything above belongs to one vault. */
export function resetLog(): void {
  editing.value = null;
  draft.value = emptyDraft("rating", logClock.now(), displayZone.peek());
  saving.value = false;
  problem.value = null;
  saved.value = null;
  quickValue.value = null;
  quickNote.value = "";
  quickDone.value = false;
  journalSpan.value = "recent";
  journalFilter.value = "all";
}

onVaultSwitch(resetLog);
