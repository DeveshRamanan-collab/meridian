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

/** One reaction per card: the latest one stands. */
export function latestByItem(list: readonly BriefingReaction[]): Map<string, BriefingReaction> {
  const out = new Map<string, BriefingReaction>();
  for (const r of list) {
    const seen = out.get(r.item);
    if (!seen || r.at >= seen.at) out.set(r.item, r);
  }
  return out;
}

export interface ReactionTarget {
  week: IsoWeek;
  /** "changed:<index>", "heldUp:<insightId>", "measureNext:<index>" or "headline". */
  item: string;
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
  const text = note?.trim();
  if (text) base.note = text.slice(0, 500);
  if (reaction !== "snooze") return base;
  if (!target.metric) return null;
  return { ...base, snooze: { metric: target.metric, until: snoozeUntil(target.weekEnd) } };
}
