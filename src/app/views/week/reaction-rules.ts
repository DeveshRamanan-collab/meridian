/**
 * Reactions to briefing cards (PLAN.md 10.1): useful, already knew, wrong, tell me more,
 * snooze this metric. The core keeps them (`briefing.react`) and the next briefing reads
 * them. This file holds the words and the small pure steps; `Reactions.tsx` draws the row.
 */
import type { BriefingReaction, BriefingReactionKind, IsoDate, IsoWeek, MetricId } from "@/contracts";
import { isoDate, parseIsoDate } from "@/util/tz";

export const REACTION_ORDER: readonly BriefingReactionKind[] = ["useful", "already_knew", "wrong", "tell_me_more", "snooze"];

export const reactionWords: Record<BriefingReactionKind, { label: string; tip: string }> = {
  useful: { label: "Useful", tip: "Worth showing me. Changes like this rank higher in later briefings." },
  already_knew: { label: "Already knew", tip: "True, but not news to me. Changes like this rank lower." },
  wrong: { label: "Wrong", tip: "This does not match what happened. You can say why." },
  tell_me_more: { label: "Tell me more", tip: "Ask about this change in the Ask panel" },
  snooze: { label: "Snooze", tip: "Leave this metric out of briefings for four weeks" },
};

/** How long a snooze lasts, counted from the last day of the week the card belongs to. */
export const SNOOZE_DAYS = 28;

export function snoozeUntil(weekEnd: IsoDate, days = SNOOZE_DAYS): IsoDate {
  return isoDate(parseIsoDate(weekEnd) + days);
}

/** What one card's reaction is looked up by: which briefing it was on, and the card. */
export function reactionKey(item: string, origin: BriefingReaction["origin"] = "deterministic"): string {
  return `${origin ?? "deterministic"}|${item}`;
}

/** One reaction per briefing and card: the latest one stands. Keys are `reactionKey`s. */
export function latestByItem(list: readonly BriefingReaction[]): Map<string, BriefingReaction> {
  const out = new Map<string, BriefingReaction>();
  for (const r of list) {
    const key = reactionKey(r.item, r.origin);
    const seen = out.get(key);
    if (!seen || r.at >= seen.at) out.set(key, r);
  }
  return out;
}

export interface ReactionTarget {
  week: IsoWeek;
  /** "changed:<the card's first evidence id>", "heldUp:<insightId>", "measureNext:<index>" or "headline". */
  item: string;
  /** Which briefing the card is on. Left out for the computed one, and for an earlier insight, which is the same in both. */
  origin?: "deterministic" | "fable";
  /** The card's title as the person sees it, so Claude's memory can say which card. */
  title?: string;
  /** The metric the card is about, when it has one. Snooze needs it. */
  metric?: MetricId;
  /** The last day of the week, for the end of a snooze. */
  weekEnd: IsoDate;
}

/** Which reactions a card offers: snooze only when there is a metric to snooze. */
export function reactionsFor(target: Pick<ReactionTarget, "metric">): BriefingReactionKind[] {
  return REACTION_ORDER.filter((k) => k !== "snooze" || !!target.metric);
}

/** The reaction to send, or null when it cannot be sent (a snooze with no metric). */
export function buildReaction(target: ReactionTarget, reaction: BriefingReactionKind, note?: string): Omit<BriefingReaction, "at"> | null {
  const base: Omit<BriefingReaction, "at"> = { week: target.week, item: target.item, reaction };
  if (target.origin === "fable") base.origin = "fable";
  const title = target.title?.trim();
  if (title) base.title = title.slice(0, 200);
  const text = note?.trim();
  if (text) base.note = text.slice(0, 500);
  if (reaction !== "snooze") return base;
  if (!target.metric) return null;
  return { ...base, snooze: { metric: target.metric, until: snoozeUntil(target.weekEnd) } };
}
