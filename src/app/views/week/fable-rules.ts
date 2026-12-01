/**
 * Which briefing the Week screen shows (PLAN.md 8 step 5, 24): the one computed on this Mac
 * is always there first; Claude's is shown in its place once it has been written for the
 * same week and the same snapshot, and while Claude writes its cards arrive on top one by
 * one. No DOM and no core calls.
 */
import type { Briefing, BriefingDelta, BriefingItem, IsoWeek } from "@/contracts";

/** What the person asked to read when both exist. */
export type BriefingChoice = "claude" | "computed";

/** Claude's briefing while it is being written: what has arrived so far. */
export interface FableDraft {
  week: IsoWeek;
  /** What the core says it is doing. */
  status: string;
  headline: string | null;
  /** The "changed" cards by position; a card that has not arrived yet is missing. */
  changed: (BriefingItem | undefined)[];
  removed: Briefing["removed"];
}

export function emptyDraft(week: IsoWeek): FableDraft {
  return { week, status: "Starting", headline: null, changed: [], removed: [] };
}

/** The draft after one more piece arrived. Pieces for other sections arrive whole with the finished briefing. */
export function draftAfter(draft: FableDraft, d: BriefingDelta): FableDraft {
  switch (d.type) {
    case "status":
      return { ...draft, status: d.text };
    case "headline":
      return { ...draft, headline: d.text };
    case "item": {
      if (d.section !== "changed" || !Number.isInteger(d.index) || d.index < 0) return draft;
      const changed = [...draft.changed];
      changed[d.index] = d.item;
      return { ...draft, changed };
    }
    case "removed":
      return { ...draft, removed: [...draft.removed, { text: d.text, reason: d.reason }] };
    default:
      return draft;
  }
}

/** True when a saved briefing is Claude's, for this week, written from the snapshot on screen. */
export function usable(saved: Briefing | null | undefined, computed: Pick<Briefing, "week" | "snapshot">): saved is Briefing {
  return !!saved && saved.origin !== "deterministic" && saved.week === computed.week && saved.snapshot === computed.snapshot;
}

/** True when Claude wrote this week's briefing from another import than the one on screen. */
export function outdated(saved: Briefing | null | undefined, computed: Pick<Briefing, "week" | "snapshot">): boolean {
  return !!saved && saved.origin !== "deterministic" && saved.week === computed.week && saved.snapshot !== computed.snapshot;
}

/** One "changed" card on screen: whose it is, and its position in that briefing. */
export interface PickedCard {
  item: BriefingItem;
  from: "computed" | "claude";
  index: number;
}

export interface BriefingPick {
  /** The briefing to draw. */
  shown: Briefing;
  /** The "changed" cards of `shown`, each with whose it is. */
  cards: PickedCard[];
  /** Whose words are on screen: this Mac's, Claude's finished briefing, or Claude's as it arrives. */
  from: "computed" | "claude" | "writing";
  /** Claude's finished briefing for this week and snapshot exists, shown or not. */
  hasClaude: boolean;
  /** Claude's briefing for this week was written from another import, so it is not offered. */
  outdated: boolean;
}

const cardsOf = (b: Briefing, from: PickedCard["from"]): PickedCard[] => b.changed.map((item, index) => ({ item, from, index }));

/**
 * While Claude writes, its headline and its cards take the place of the computed ones as
 * they arrive, position by position; everything that has not arrived is still the computed
 * briefing. Afterwards Claude's finished briefing is shown unless the person asked for the
 * computed one. A briefing saved from another snapshot is never shown over this one: its
 * numbers were checked against different facts.
 */
export function pickBriefing(computed: Briefing, saved: Briefing | null | undefined, choice: BriefingChoice, draft: FableDraft | null): BriefingPick {
  const hasClaude = usable(saved, computed);
  const stale = outdated(saved, computed);
  if (draft && draft.week === computed.week) {
    const cards: PickedCard[] = [];
    for (let index = 0; index < Math.max(computed.changed.length, draft.changed.length); index++) {
      const arrived = draft.changed[index];
      const item = arrived ?? computed.changed[index];
      if (item) cards.push({ item, from: arrived ? "claude" : "computed", index });
    }
    return {
      shown: { ...computed, headline: draft.headline ?? computed.headline, changed: cards.map((c) => c.item), removed: draft.removed },
      cards,
      from: "writing",
      hasClaude,
      outdated: stale,
    };
  }
  if (hasClaude && choice === "claude") return { shown: saved as Briefing, cards: cardsOf(saved as Briefing, "claude"), from: "claude", hasClaude, outdated: false };
  return { shown: computed, cards: cardsOf(computed, "computed"), from: "computed", hasClaude, outdated: stale };
}

/**
 * What a "changed" card's reaction is kept under (NOTES W14): the card's first evidence id,
 * which stays the same when the briefing is written again in another order, and which
 * briefing the card was on, because Claude's cards are not the computed ones. A card with no
 * evidence id falls back to its position.
 */
export function reactionOf(card: PickedCard): { item: string; origin: "deterministic" | "fable" } {
  return { item: `changed:${card.item.ids[0] ?? card.index}`, origin: card.from === "claude" ? "fable" : "deterministic" };
}

/** What the Week screen offers about Claude's briefing, given what exists and what is allowed. */
export interface ClaudeOffer {
  /** Claude can be asked to write the week on screen now. */
  canWrite: boolean;
  writeLabel: string;
  /** Both briefings exist for this week and snapshot, so the reader can choose. */
  canChoose: boolean;
  /** Claude is writing another week than the one on screen. */
  busyElsewhere: IsoWeek | null;
  /** A sentence under the controls, when something needs saying. */
  note: string | null;
}

/**
 * Claude writes from the latest import only, so writing is offered only while that import is
 * on screen, when Claude can be reached from this window, and when nothing is being written.
 */
export function claudeOffer(o: { claude: boolean | undefined; atHead: boolean; pick: BriefingPick; draft: FableDraft | null }): ClaudeOffer {
  const writingHere = o.pick.from === "writing";
  const canWrite = o.claude === true && o.atHead && !o.draft;
  let note: string | null = null;
  if (!writingHere && o.pick.outdated && !o.pick.hasClaude) {
    note = o.atHead
      ? "Claude wrote this week before your latest import, and its numbers were checked against the data as it was then. That briefing is not shown over the newer data."
      : "Claude's briefing for this week was written from a later import than the one on screen, so it is not shown here.";
  }
  return {
    canWrite,
    writeLabel: o.pick.hasClaude || o.pick.outdated ? "Ask Claude to write it again" : "Ask Claude to write this week",
    canChoose: o.pick.hasClaude && !writingHere,
    busyElsewhere: o.draft && !writingHere ? o.draft.week : null,
    note,
  };
}

/** Who wrote the briefing on screen, for the mark beside the week. */
export function authorWords(b: Pick<Briefing, "origin" | "model">, from: BriefingPick["from"]): { label: string; tip: string; claude: boolean } {
  if (from === "writing") return { label: "Claude is writing", tip: "Claude's headline and cards replace the computed ones as they arrive. Every number is checked before it is shown.", claude: true };
  if (b.origin === "deterministic") return { label: "Computed on this Mac", tip: "Built on this Mac from your data with fixed templates. Nothing was sent anywhere.", claude: false };
  if (b.origin === "fallback_model") {
    return { label: "Written by another Claude model, numbers checked", tip: `The model that was asked for did not answer, so ${b.model ? b.model : "another model"} wrote this. Every number was checked against the engine.`, claude: true };
  }
  return { label: "Written by Claude, numbers checked", tip: "Written by Claude from the same facts. Every number was checked against the engine.", claude: true };
}

/** What to say when Claude could not write the briefing. The computed one is untouched either way. */
export function failureWords(code: string, message: string): string {
  const said = message.trim();
  if (code === "cancelled") return "Stopped. The computed briefing is unchanged.";
  if (code === "permission_denied") return `Claude cannot be asked in this window.${said ? ` ${said}` : ""}`;
  return `Claude did not finish this briefing.${said ? ` ${said}` : ""} The computed briefing is unchanged.`;
}
