/**
 * The cursor aura (PLAN.md 12.2). The native cursor always stays; this adds to it:
 *
 *  - a soft light about 280 px across that follows the pointer with `springs.soft` lag and
 *    dims after four seconds without movement, so it never distracts while reading;
 *  - a faint specular edge on nearby panels: every element with class `lit` gets `--mx` and
 *    `--my` (the light's position in its own box) once per frame while the light is within
 *    reach, and kit.css paints its border from them.
 *
 * Call `installAura()` once from the app shell. It does nothing for touch input, and with
 * reduced motion on the light is hidden and only the lit edges remain, without lag.
 */
import { effect } from "@preact/signals";
import { reducedMotion, springs } from "@/design/tokens";
import { springVec } from "@/ui/motion/spring";

const REACH = 180; // px beyond a panel's box within which its edge lights
const IDLE_MS = 4000;

export function installAura(host: HTMLElement = document.body): () => void {
  const light = document.createElement("div");
  light.className = "aura";
  light.setAttribute("aria-hidden", "true");
  host.prepend(light);

  let lit: HTMLElement[] = [];
  let listDirty = true;
  const active = new Set<HTMLElement>();
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let inside = false;

  const observer = new MutationObserver(() => {
    listDirty = true;
  });
  observer.observe(host, { childList: true, subtree: true });

  function paint(x: number, y: number): void {
    light.style.transform = `translate3d(${(x - 140).toFixed(1)}px, ${(y - 140).toFixed(1)}px, 0)`;
    if (listDirty) {
      lit = Array.from(host.querySelectorAll<HTMLElement>(".lit"));
      listDirty = false;
      for (const el of active) if (!el.isConnected) active.delete(el);
    }
    for (const el of lit) {
      const r = el.getBoundingClientRect();
      const near = x > r.left - REACH && x < r.right + REACH && y > r.top - REACH && y < r.bottom + REACH && r.width > 0;
      if (near) {
        el.style.setProperty("--mx", `${(x - r.left).toFixed(1)}px`);
        el.style.setProperty("--my", `${(y - r.top).toFixed(1)}px`);
        if (!active.has(el)) {
          active.add(el);
          el.style.setProperty("--lit", "1");
        }
      } else if (active.has(el)) {
        active.delete(el);
        el.style.setProperty("--lit", "0");
      }
    }
  }

  const pos = springVec([-400, -400], springs.soft, ([x, y]) => paint(x!, y!));

  function darken(): void {
    for (const el of active) el.style.setProperty("--lit", "0");
    active.clear();
  }

  function onMove(e: PointerEvent): void {
    if (e.pointerType === "touch") return;
    if (!inside) {
      inside = true;
      pos.jump([e.clientX, e.clientY]);
      light.dataset.on = "1";
    }
    if (reducedMotion.peek()) pos.jump([e.clientX, e.clientY]);
    else pos.set([e.clientX, e.clientY]);
    light.dataset.idle = "0";
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      light.dataset.idle = "1";
    }, IDLE_MS);
  }

  function onLeave(): void {
    inside = false;
    light.dataset.on = "0";
    darken();
  }

  window.addEventListener("pointermove", onMove, { passive: true });
  document.documentElement.addEventListener("pointerleave", onLeave);
  window.addEventListener("blur", onLeave);
  const stopEffect = effect(() => {
    light.dataset.reduced = reducedMotion.value ? "1" : "0";
  });

  return () => {
    window.removeEventListener("pointermove", onMove);
    document.documentElement.removeEventListener("pointerleave", onLeave);
    window.removeEventListener("blur", onLeave);
    clearTimeout(idleTimer);
    observer.disconnect();
    stopEffect();
    pos.dispose();
    darken();
    light.remove();
  };
}
