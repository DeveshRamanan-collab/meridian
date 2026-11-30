/**
 * The plain-text side of evidence: finding citation markers in briefing text and wording
 * sample counts. No DOM, so it is tested directly.
 */
import type { Fact } from "@/contracts";
import { formatInt } from "@/ui/format";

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

/** "5 of 7 nights", "31 nights", "7 days", or null when the fact has no count. */
export function sampleLabel(n: Fact["n"]): string | null {
  const unit = n.nights != null ? "night" : n.days != null ? "day" : null;
  const count = n.nights ?? n.days;
  if (unit && count != null) {
    const plural = count === 1 ? unit : `${unit}s`;
    return n.of != null ? `${formatInt(count)} of ${formatInt(n.of)} ${n.of === 1 ? unit : `${unit}s`}` : `${formatInt(count)} ${plural}`;
  }
  return n.samples != null ? `${formatInt(n.samples)} samples` : null;
}
