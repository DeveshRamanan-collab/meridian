/**
 * Which palette colour a metric family draws in. Family ids arrive in `ImportProgress` from
 * the importer, so an id the palette does not list falls back to the neutral colour rather
 * than being trusted as a key.
 */
import { familyColor, type FamilyColor } from "@/design/tokens";

export function familyTone(id: string): FamilyColor {
  return Object.prototype.hasOwnProperty.call(familyColor, id) ? familyColor[id]! : "neutral";
}

/** The CSS custom property for a family: `var(--heart)`. Family colour keys are single lower-case words. */
export function familyToneVar(id: string): string {
  return `var(--${familyTone(id)})`;
}
