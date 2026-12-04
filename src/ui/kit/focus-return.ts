/**
 * Focus goes back where it came from when a panel closes (NOTES U47).
 *
 * Call it before the panel's own focusing code, so it records the element that had focus
 * when the panel opened. When the panel closes it gives focus back to that element, but only
 * if focus is still inside the panel or was dropped to the page (a closing panel turns inert,
 * and the browser then moves focus to the body). Focus the person or the app moved elsewhere,
 * such as a new screen's content after a command that navigates, is left where it is.
 */
import { useLayoutEffect, useRef } from "preact/hooks";

export function useFocusReturn(open: boolean, panel: { readonly current: HTMLElement | null }): void {
  const returnTo = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (open) {
      const active = document.activeElement;
      returnTo.current = active instanceof HTMLElement && active !== document.body ? active : null;
      return;
    }
    const back = returnTo.current;
    returnTo.current = null;
    if (!back || !back.isConnected) return;
    const active = document.activeElement;
    if (!active || active === document.body || panel.current?.contains(active)) back.focus({ preventScroll: true });
  }, [open]);
}
