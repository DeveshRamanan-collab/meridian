/**
 * Magnetic targets (PLAN.md 12.2): a primary button leans up to 3 px towards the pointer
 * from 48 px away and springs back when the pointer leaves. Only primary buttons do this.
 *
 * The lean is written to the `translate` property, which composes with the `transform`
 * the button uses for its press animation.
 */
import { reducedMotion, springs } from "@/design/tokens";
import { springVec } from "@/ui/motion/spring";

const RADIUS = 48;
const MAX_PULL = 3;

const targets = new Map<HTMLElement, { set(x: number, y: number): void }>();
let listening = false;

function onMove(e: PointerEvent): void {
  if (e.pointerType === "touch" || reducedMotion.peek()) return;
  for (const [el, t] of targets) {
    const r = el.getBoundingClientRect();
    if (r.width === 0) continue;
    // Distance from the pointer to the button's edge (zero inside it).
    const dx = Math.max(r.left - e.clientX, 0, e.clientX - r.right);
    const dy = Math.max(r.top - e.clientY, 0, e.clientY - r.bottom);
    const dist = Math.hypot(dx, dy);
    if (dist >= RADIUS) {
      t.set(0, 0);
      continue;
    }
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const vx = e.clientX - cx;
    const vy = e.clientY - cy;
    const len = Math.hypot(vx, vy) || 1;
    // Strongest near the edge, fading to nothing at the radius; inside, it follows the pointer gently.
    const strength = (1 - dist / RADIUS) * MAX_PULL * Math.min(1, len / (Math.max(r.width, r.height) / 2));
    t.set((vx / len) * strength, (vy / len) * strength);
  }
}

function onLeave(): void {
  for (const t of targets.values()) t.set(0, 0);
}

/** Makes `el` magnetic until the returned function is called. */
export function magnetic(el: HTMLElement): () => void {
  const sv = springVec([0, 0], springs.snappy, ([x, y]) => {
    el.style.translate = x === 0 && y === 0 ? "" : `${x!.toFixed(2)}px ${y!.toFixed(2)}px`;
  });
  targets.set(el, { set: (x, y) => sv.set([x, y]) });
  if (!listening && typeof window !== "undefined") {
    listening = true;
    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("pointerleave", onLeave);
    window.addEventListener("blur", onLeave);
  }
  return () => {
    targets.delete(el);
    sv.dispose();
    el.style.translate = "";
  };
}
