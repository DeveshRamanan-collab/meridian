/**
 * The small label that follows the pointer over the Atlas ("Heart · resting 52 bpm, 2 below
 * your normal"). It is an ordinary HTML element moved with the `soft` spring; the first time
 * it appears it is placed at once so it never flies in from a corner.
 */
import { springs } from "@/design/tokens";
import { springVec } from "@/ui/motion/spring";

export interface LabelFollower {
  /** Moves towards a point given in pixels from the host's top left, keeping the label inside the host. */
  moveTo(x: number, y: number, hostWidth: number, hostHeight: number): void;
  /** The next `moveTo` places the label at once. */
  reset(): void;
  dispose(): void;
}

export function createLabelFollower(el: HTMLElement): LabelFollower {
  let placed = false;
  const pos = springVec([0, 0], springs.soft, ([x, y]) => {
    el.style.transform = `translate3d(${(x ?? 0).toFixed(1)}px, ${(y ?? 0).toFixed(1)}px, 0)`;
  });
  return {
    moveTo(x, y, hostWidth, hostHeight) {
      const w = el.offsetWidth || 160;
      const h = el.offsetHeight || 28;
      const tx = Math.min(Math.max(8, x + 14), Math.max(8, hostWidth - w - 8));
      const ty = y + 18 + h > hostHeight - 8 ? y - h - 12 : y + 18;
      if (placed) pos.set([tx, ty]);
      else {
        pos.jump([tx, ty]);
        el.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0)`;
        placed = true;
      }
    },
    reset() {
      placed = false;
    },
    dispose() {
      pos.dispose();
    },
  };
}
