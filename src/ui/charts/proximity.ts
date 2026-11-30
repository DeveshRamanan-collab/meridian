/**
 * Tells a chart when the pointer is within a margin of it (80 px by default), so its
 * secondary controls can fade in before the pointer arrives, and keeps each chart's
 * bounding box cached so pointer handlers never force a layout.
 *
 * This is the kit's only document-level listener: one passive `pointermove` shared by every
 * chart, plus `scroll` and `resize` to drop the cached boxes. It does a few comparisons per
 * chart per event. Keyboard handling uses no global listener at all.
 */

interface Tracked {
  el: HTMLElement;
  margin: number;
  near: boolean;
  rect: DOMRect | null;
  cb(near: boolean): void;
}

const tracked = new Set<Tracked>();
let listening = false;

function rectOf(t: Tracked): DOMRect {
  if (!t.rect) t.rect = t.el.getBoundingClientRect();
  return t.rect;
}

function onMove(e: PointerEvent): void {
  for (const t of tracked) {
    const r = rectOf(t);
    const near =
      e.clientX >= r.left - t.margin && e.clientX <= r.right + t.margin && e.clientY >= r.top - t.margin && e.clientY <= r.bottom + t.margin;
    if (near !== t.near) {
      t.near = near;
      t.cb(near);
    }
  }
}

function onAway(): void {
  for (const t of tracked) {
    if (!t.near) continue;
    t.near = false;
    t.cb(false);
  }
}

function dropRects(): void {
  for (const t of tracked) t.rect = null;
}

function listen(on: boolean): void {
  if (on === listening || typeof document === "undefined") return;
  listening = on;
  if (on) {
    document.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("scroll", dropRects, { passive: true, capture: true });
    document.documentElement.addEventListener("pointerleave", onAway);
    window.addEventListener("resize", dropRects);
  } else {
    document.removeEventListener("pointermove", onMove);
    document.removeEventListener("scroll", dropRects, { capture: true });
    document.documentElement.removeEventListener("pointerleave", onAway);
    window.removeEventListener("resize", dropRects);
  }
}

export interface Proximity {
  /** The element's box in viewport pixels, cached until the page scrolls or resizes. */
  rect(): DOMRect;
  invalidate(): void;
  dispose(): void;
}

export function trackProximity(el: HTMLElement, cb: (near: boolean) => void, margin = 80): Proximity {
  const t: Tracked = { el, margin, near: false, rect: null, cb };
  tracked.add(t);
  listen(true);
  return {
    rect: () => rectOf(t),
    invalidate: () => {
      t.rect = null;
    },
    dispose: () => {
      tracked.delete(t);
      if (tracked.size === 0) listen(false);
    },
  };
}
