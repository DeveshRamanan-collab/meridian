/**
 * Claude's briefing for the week on screen: asking for it, what has arrived while it is
 * being written, and which of the two briefings the person chose to read. One briefing is
 * written at a time. The computed briefing is never touched by any of this.
 */
import { signal } from "@preact/signals";
import type { Briefing, BriefingDelta, Handle, IsoWeek, MeridianCore } from "@/contracts";
import { core, invalidateResources, onVaultSwitch, toCoreError } from "../../core";
import { announce } from "../../ui";
import { draftAfter, emptyDraft, failureWords, type BriefingChoice, type FableDraft } from "./fable-rules";

/** Claude's briefing while it is being written; null when nothing is. */
export const fableDraft = signal<FableDraft | null>(null);

/** The briefing Claude last finished here, shown at once while the saved copy is read back. */
export const fableWritten = signal<Briefing | null>(null);

/** Why the last attempt did not produce a briefing, for the week it was asked for. */
export const fableProblem = signal<{ week: IsoWeek; text: string } | null>(null);

/** Which briefing to read when Claude's exists. Asking Claude to write chooses Claude's. */
export const briefingChoice = signal<BriefingChoice>("claude");

let running: Handle<Briefing, BriefingDelta> | null = null;

export function isWriting(): boolean {
  return running !== null;
}

/** Asks Claude to write the week's briefing. Does nothing while one is already being written. */
export function writeWithClaude(week: IsoWeek, c: MeridianCore | null = core.peek()): boolean {
  if (!c || running) return false;
  fableProblem.value = null;
  briefingChoice.value = "claude";
  let handle: Handle<Briefing, BriefingDelta>;
  try {
    handle = c.briefing.fable(week, { effort: "high" });
  } catch (e) {
    const err = toCoreError(e);
    fableProblem.value = { week, text: failureWords(err.code, err.message) };
    return false;
  }
  running = handle;
  fableDraft.value = emptyDraft(week);
  const stop = handle.onProgress((d) => {
    const draft = fableDraft.peek();
    if (running === handle && draft) fableDraft.value = draftAfter(draft, d);
  });
  handle.done.then(
    (b) => {
      stop();
      // Another vault opened meanwhile: this briefing belongs to the one that left.
      if (running !== handle) return;
      running = null;
      fableWritten.value = b;
      fableDraft.value = null;
      invalidateResources("briefing.saved:");
      invalidateResources("ai.ledger");
      announce("Claude's briefing is ready");
    },
    (e: unknown) => {
      stop();
      if (running !== handle) return;
      running = null;
      fableDraft.value = null;
      const err = toCoreError(e);
      fableProblem.value = { week, text: failureWords(err.code, err.message) };
      // A failed call is in the ledger too.
      invalidateResources("ai.ledger");
      announce(err.code === "cancelled" ? "Stopped" : "Claude did not finish the briefing");
    },
  );
  return true;
}

export function stopWriting(): void {
  running?.cancel();
}

/** Forgets everything about the vault that left, and stops a briefing being written for it. */
function forget(): void {
  const handle = running;
  running = null;
  handle?.cancel();
  fableDraft.value = null;
  fableWritten.value = null;
  fableProblem.value = null;
  briefingChoice.value = "claude";
}

onVaultSwitch(forget);

/** Tests only. */
export function resetFable(): void {
  forget();
}
