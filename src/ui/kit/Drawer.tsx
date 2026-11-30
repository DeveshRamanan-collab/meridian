/**
 * A panel that slides in from the right over any view (PLAN.md 10.2: "never a new page").
 * Used for the evidence drawer, Ask and inspectors.
 *
 * It stays mounted while closed so it can slide out, and is `inert` then, so nothing inside
 * can be focused. Opening moves focus into it; closing gives focus back to whatever had it.
 * Escape closes. It is not modal: the view behind stays live, which is the point of a
 * drawer that explains what you are looking at.
 */
import type { ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { IconButton } from "./basics";

export interface DrawerProps {
  open: boolean;
  onClose(): void;
  /** Accessible name. */
  label: string;
  eyebrow?: string;
  title?: ComponentChildren;
  /** Extra controls in the header, left of the close button. */
  actions?: ComponentChildren;
  footer?: ComponentChildren;
  width?: number;
  class?: string;
  children?: ComponentChildren;
}

export function Drawer(props: DrawerProps) {
  const ref = useRef<HTMLElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (props.open) {
      returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      // Focus after the slide starts, so the browser does not scroll the page to an off-screen element.
      const id = setTimeout(() => el.focus({ preventScroll: true }), 30);
      return () => clearTimeout(id);
    }
    const back = returnTo.current;
    returnTo.current = null;
    if (back && back.isConnected && el.contains(document.activeElement)) back.focus({ preventScroll: true });
    return undefined;
  }, [props.open]);

  return (
    <aside
      ref={ref}
      class={"drawer surface-float" + (props.class ? " " + props.class : "")}
      data-open={props.open ? "1" : "0"}
      // `inert` keeps a closed drawer out of the tab order and the accessibility tree.
      {...(props.open ? {} : { inert: true })}
      role="complementary"
      aria-label={props.label}
      tabIndex={-1}
      style={props.width ? { "--drawer-w": `${props.width}px` } : undefined}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.stopPropagation();
          props.onClose();
        }
      }}
    >
      <header class="drawer-head">
        <div class="drawer-titles">
          {props.eyebrow ? <p class="eyebrow">{props.eyebrow}</p> : null}
          {props.title ? <h2 class="t-15 w-600">{props.title}</h2> : null}
        </div>
        <div class="drawer-actions">
          {props.actions}
          <IconButton icon="close" label="Close" keys="Esc" onClick={props.onClose} />
        </div>
      </header>
      <div class="drawer-body">{props.children}</div>
      {props.footer ? <footer class="drawer-foot">{props.footer}</footer> : null}
    </aside>
  );
}
