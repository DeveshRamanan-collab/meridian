/**
 * Meridian's destinations (PLAN.md 7) and the router.
 *
 * The route is the URL hash and nothing else: `#week`, `#timeline`. The artifact host
 * reserves some hashes for itself (`settings`, `sidebar`, `customize`, `upgrade`,
 * `downloads`, `comment-…`), so Settings lives at `#prefs`. Everything finer than the
 * destination (the selection, scroll position, zoom) is kept by the selection store and by
 * each view, not in the URL.
 */
import { signal, type ReadonlySignal } from "@preact/signals";
import type { IconName } from "@/ui/kit";

export type RouteId = "week" | "body" | "timeline" | "whatif" | "experiments" | "lab" | "canvas" | "evidence" | "log" | "meds" | "prefs";

export interface Destination {
  id: RouteId;
  label: string;
  /** The question this destination answers, shown in tooltips and the command palette. */
  purpose: string;
  icon: IconName;
  /** Single key that opens it when no text field has focus; with Command it is the menu accelerator. */
  key?: string;
  group: "main" | "tools" | "system";
}

export const destinations: Destination[] = [
  { id: "week", label: "Week", purpose: "What happened, and what should I do about it?", icon: "week", key: "1", group: "main" },
  { id: "body", label: "Body", purpose: "Show me by body system", icon: "body", key: "2", group: "main" },
  { id: "timeline", label: "Timeline", purpose: "Show me everything over time", icon: "timeline", key: "3", group: "main" },
  { id: "whatif", label: "What if?", purpose: "What happens if I change my week?", icon: "whatif", key: "4", group: "main" },
  { id: "experiments", label: "Experiments", purpose: "Let me test it properly", icon: "experiments", key: "5", group: "main" },
  { id: "evidence", label: "Evidence", purpose: "Can I trust this?", icon: "evidence", key: "8", group: "tools" },
  { id: "log", label: "Log", purpose: "Quick capture and the journal", icon: "log", key: "9", group: "tools" },
  { id: "meds", label: "Medications", purpose: "What I took, as it was recorded", icon: "pill", key: "0", group: "tools" },
  { id: "prefs", label: "Settings", purpose: "Vault, sources, time and units, Claude, appearance", icon: "prefs", group: "system" },
];

/**
 * Destinations whose screens are not in this version (the first release, 5 Dec 2026). They
 * are in no list the person sees (the rail, the tab bar, search, the number keys) and their
 * addresses open the Week, so nothing unfinished is shown. Their keys, 6 and 7, are kept for
 * them: Evidence and Log stay on 8 and 9, so no key changes when these screens arrive. To
 * bring one back, move its line into `destinations` above, before Evidence.
 */
export const laterDestinations: Destination[] = [
  { id: "lab", label: "Lab", purpose: "Pattern tools", icon: "lab", key: "6", group: "tools" },
  { id: "canvas", label: "Canvas", purpose: "A comparison board that stays", icon: "canvas", key: "7", group: "tools" },
];

export const destinationById = new Map(destinations.map((d) => [d.id, d]));

const hasDom = typeof window !== "undefined";

function parse(hash: string): RouteId {
  const id = hash.replace(/^#/, "").split(/[/?]/)[0] as RouteId;
  return destinationById.has(id) ? id : "week";
}

const routeSignal = signal<RouteId>(hasDom ? parse(window.location.hash) : "week");

if (hasDom) {
  window.addEventListener("hashchange", () => {
    routeSignal.value = parse(window.location.hash);
  });
}

/** The destination on screen. */
export const route: ReadonlySignal<RouteId> = routeSignal;

/** Go to a destination. Uses the hash so the browser's back and forward work. */
export function go(id: RouteId): void {
  if (!destinationById.has(id)) return;
  if (hasDom && parse(window.location.hash) !== id) {
    window.location.hash = id;
  }
  routeSignal.value = id;
}
