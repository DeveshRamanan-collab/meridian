/**
 * In-page keyboard shortcuts (PLAN.md 13). Every function is reachable without a pointer.
 *
 * A binding is a key combination and what it does. Single keys (`1`, `[`, `?`) only fire
 * when no text field has focus; combinations with Command or Control fire anywhere. The
 * shell binds the global ones; a view binds its own while it is on screen with `useHotkeys`.
 * The list of live bindings is a signal, so the shortcut overlay (`?`) always shows what
 * works right now.
 *
 * Combination syntax: `mod+k` (Command on a Mac, Control elsewhere), `shift+Backspace`,
 * `alt+shift+m`, `ArrowLeft`, `?`, `[`, `plus`, `Space`. Letters are lower case; Shift is only written for
 * named keys and together with `mod` or `alt` ("?" already implies Shift).
 */
import { signal, type ReadonlySignal } from "@preact/signals";
import { useLayoutEffect } from "preact/hooks";

export interface Binding {
  combo: string | string[];
  /** What it does, for the shortcut overlay. */
  label: string;
  group: "Go to" | "Selection" | "Time" | "View" | "Tools" | "General";
  run(e: KeyboardEvent): void;
  /** Fire even when a text field has focus (Command combinations do this by default). */
  inFields?: boolean;
  /** Leave the event alone when this returns false. */
  when?(): boolean;
  /** Keep out of the overlay (aliases and internals). */
  hidden?: boolean;
}

const live = signal<Binding[]>([]);

/** Bindings in force right now. */
export const bindings: ReadonlySignal<Binding[]> = live;

export function comboOf(e: KeyboardEvent): string {
  const mod = e.metaKey || e.ctrlKey;
  const named = e.key.length > 1;
  // "+" and the space bar get names, because "+" separates the parts of a combination.
  const key = e.key === "+" ? "plus" : e.key === " " ? "Space" : named ? e.key : e.key.toLowerCase();
  let out = "";
  if (mod) out += "mod+";
  if (e.altKey) out += "alt+";
  if (e.shiftKey && (named || mod || e.altKey)) out += "shift+";
  return out + key;
}

function inTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag !== "INPUT") return false;
  const type = (target as HTMLInputElement).type;
  return !["checkbox", "radio", "button", "range", "submit", "reset", "file", "color"].includes(type);
}

function onKeyDown(e: KeyboardEvent): void {
  if (e.defaultPrevented || e.isComposing) return;
  const combo = comboOf(e);
  const field = inTextField(e.target);
  const list = live.peek();
  // Later bindings win: a view's keys take precedence over the shell's.
  for (let i = list.length - 1; i >= 0; i--) {
    const b = list[i]!;
    const combos = typeof b.combo === "string" ? [b.combo] : b.combo;
    if (!combos.includes(combo)) continue;
    if (field && !(b.inFields ?? combo.startsWith("mod+"))) continue;
    if (b.when && !b.when()) continue;
    e.preventDefault();
    b.run(e);
    return;
  }
}

let installed = 0;

/** Starts listening. Call once from the shell; returns a function that stops. */
export function installHotkeys(): () => void {
  if (installed++ === 0) window.addEventListener("keydown", onKeyDown);
  return () => {
    if (--installed === 0) window.removeEventListener("keydown", onKeyDown);
  };
}

/** Adds bindings until the returned function is called. */
export function bindKeys(list: Binding[]): () => void {
  live.value = [...live.peek(), ...list];
  return () => {
    live.value = live.peek().filter((b) => !list.includes(b));
  };
}

/**
 * Binds keys while the calling component is mounted. `deps` re-binds when they change.
 *
 * The keys are bound as the screen is put on the page, not a frame later: a screen whose
 * first frame is slow (the Body builds its 3D model then) would otherwise show itself and
 * ignore its own keys for a moment.
 */
export function useHotkeys(make: () => Binding[], deps: unknown[] = []): void {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => bindKeys(make()), deps);
}

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** "mod+shift+t" as key caps separated by spaces: "⌘ ⇧ T" on a Mac, "Ctrl ⇧ T" elsewhere. */
export function comboLabel(combo: string): string {
  const names: Record<string, string> = {
    mod: isMac ? "⌘" : "Ctrl",
    alt: isMac ? "⌥" : "Alt",
    shift: "⇧",
    ArrowLeft: "←",
    ArrowRight: "→",
    ArrowUp: "↑",
    ArrowDown: "↓",
    Backspace: "⌫",
    Enter: "↩",
    Escape: "Esc",
    plus: "+",
  };
  return combo
    .split("+")
    .map((p) => names[p] ?? (p.length === 1 ? p.toUpperCase() : p))
    .join(" ");
}
