/**
 * The plain-text side of evidence: finding citation markers in briefing text and wording
 * sample counts. No DOM, so it is tested directly.
 */
import type { Fact } from "@/contracts";
import { formatDay, formatInt } from "@/ui/format";

const MARKER = /\[((?:f|r):[^\]\s]+)\]/g;

export type FactMap = ReadonlyMap<string, Fact>;

/** Splits text into plain runs and citation ids, in order. */
export function splitCitations(text: string): ({ text: string } | { id: string })[] {
  const out: ({ text: string } | { id: string })[] = [];
  let last = 0;
  for (const m of text.matchAll(MARKER)) {
    const at = m.index ?? 0;
    // The marker follows its number after a space; drop that space so the chip hugs the number.
    const before = text.slice(last, at).replace(/ $/, "");
    if (before) out.push({ text: before });
    out.push({ id: m[1]! });
    last = at + m[0].length;
  }
  const rest = text.slice(last);
  if (rest) out.push({ text: rest });
  return out;
}

/** The text without its markers, for labels and copying. */
export function stripCitations(text: string): string {
  return text.replace(/ ?\[(?:f|r):[^\]\s]+\]/g, "");
}

/**
 * What a claim's title opens: the first fact the claim cites, by its id, and that fact's receipt once the fact has been read.
 * The week's facts arrive a moment after the briefing that cites them. A claim pressed in that moment still names its fact,
 * and the drawer reads the fact and its receipt itself: it used to open with neither and stay empty for good.
 * A claim that cites no fact opens the first receipt it cites.
 */
export function claimEvidence(ids: readonly string[], facts: FactMap): { fact?: string; receipt?: string } {
  const read = ids.map((id) => facts.get(id)).find((f): f is Fact => !!f);
  if (read) return { fact: read.id, receipt: read.receipt };
  const fact = ids.find((id) => id.startsWith("f:"));
  return fact ? { fact } : { receipt: ids.find((id) => id.startsWith("r:")) };
}

/** "5 of 7 nights", "31 nights", "7 days", or null when the fact has no count. */
export function sampleLabel(n: Fact["n"]): string | null {
  const unit = n.nights != null ? "night" : n.days != null ? "day" : null;
  const count = n.nights ?? n.days;
  if (unit && count != null) {
    const plural = count === 1 ? unit : `${unit}s`;
    return n.of != null ? `${formatInt(count)} of ${formatInt(n.of)} ${n.of === 1 ? unit : `${unit}s`}` : `${formatInt(count)} ${plural}`;
  }
  return n.samples != null ? `${formatInt(n.samples)} ${n.samples === 1 ? "sample" : "samples"}` : null;
}

/**
 * The period a comparison was made against, in words. The core writes it as two local dates
 * ("2026-10-26..2026-11-22"); anything else is already words and is returned as it is.
 */
export function windowWords(window: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(window.trim());
  if (!m) return window;
  const sameYear = m[1]!.slice(0, 4) === m[2]!.slice(0, 4);
  return `${formatDay(m[1]!, { weekday: false, year: !sameYear })} to ${formatDay(m[2]!, { weekday: false, year: !sameYear })}`;
}
