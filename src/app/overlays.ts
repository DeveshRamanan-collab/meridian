/**
 * Whether a panel sits over the screen: search, the shortcut list, the quick check-in, the
 * import layer, first-run setup, More, Ask or the evidence drawer. While one does, Escape
 * belongs to it, and a screen's own Escape (leaving a mode, closing its form) waits.
 */
import { importOpen } from "./import/state";
import { askOpen, evidenceTarget, moreOpen, paletteOpen, quickLogOpen, shortcutsOpen } from "./ui";
import { onboardingOpen } from "./views/prefs/onboarding-state";

export function overlayOpen(): boolean {
  return paletteOpen.value || shortcutsOpen.value || quickLogOpen.value || importOpen.value || onboardingOpen.value || moreOpen.value || askOpen.value || evidenceTarget.value !== null;
}
