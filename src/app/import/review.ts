/**
 * The plain side of the import review (PLAN.md 16.6): the order change groups are read in,
 * when a staged import may be published, and how one cell of a record is shown. No DOM.
 */
import type { ChangeClass, ChangeGroup } from "@/contracts";

export type Decision = "accept" | "keep_previous";

/** Classes in reading order: what could lose or alter data first, plain additions last. */
export const CLASS_ORDER: ChangeClass[] = ["possible_removal", "revision", "unit_change", "source_rename", "unknown_type", "late_addition", "new"];

/** Groups in reading order: the ones that need a decision first, then by class, then the larger first. */
export function orderGroups(groups: readonly ChangeGroup[]): ChangeGroup[] {
  return [...groups].sort((a, b) => Number(b.ambiguous) - Number(a.ambiguous) || CLASS_ORDER.indexOf(a.cls) - CLASS_ORDER.indexOf(b.cls) || b.count - a.count);
}

/** True when every group that needs a decision has one. */
export function readyToPublish(groups: readonly ChangeGroup[], decisions: Readonly<Record<string, Decision | undefined>>): boolean {
  return groups.filter((g) => g.ambiguous).every((g) => decisions[g.id] !== undefined);
}

/** One cell of a record as text, cut at 120 characters. Records come from the export, so this is all they ever are: text. */
export function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v.length > 120 ? v.slice(0, 117) + "…" : v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  try {
    const s = JSON.stringify(v);
    return s.length > 120 ? s.slice(0, 117) + "…" : s;
  } catch {
    return "";
  }
}
