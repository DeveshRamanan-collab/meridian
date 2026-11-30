/**
 * Timeline state that outlives a visit: the lens, the lanes you arranged in each lens, and
 * the linked window. The arrangement is remembered on this device as a convenience; it is
 * not data, so it is not in the vault.
 */
import { signal, type ReadonlySignal } from "@preact/signals";
import type { TimeRange } from "@/contracts";
import { createChartLink, type ChartLink } from "@/ui/charts";
import { isLens, type LensId } from "./timeline-rules";

const KEY = "meridian.timeline";

type Arranged = Partial<Record<LensId, string[]>>;

function recall(): { lens: LensId; arranged: Arranged } {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as { lens?: unknown; arranged?: unknown } | null;
    const arranged: Arranged = {};
    if (raw && raw.arranged && typeof raw.arranged === "object") {
      for (const [k, v] of Object.entries(raw.arranged as Record<string, unknown>)) {
        if (isLens(k) && Array.isArray(v)) arranged[k] = v.filter((x): x is string => typeof x === "string").slice(0, 40);
      }
    }
    return { lens: raw && isLens(raw.lens) ? raw.lens : "mine", arranged };
  } catch {
    return { lens: "mine", arranged: {} };
  }
}

const start = recall();
const lensSignal = signal<LensId>(start.lens);
const arrangedSignal = signal<Arranged>(start.arranged);

function remember(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ lens: lensSignal.peek(), arranged: arrangedSignal.peek() }));
  } catch {
    // No storage: the arrangement lasts for this visit.
  }
}

export const lens: ReadonlySignal<LensId> = lensSignal;
/** The lanes you arranged, by lens. A lens without an entry shows its own default lanes. */
export const arranged: ReadonlySignal<Arranged> = arrangedSignal;

export function setLens(id: LensId): void {
  lensSignal.value = id;
  remember();
}

/** Keep an arrangement for a lens, or pass null to go back to the lens's own lanes. */
export function arrange(id: LensId, lanes: string[] | null): void {
  const next = { ...arrangedSignal.peek() };
  if (lanes) next[id] = lanes;
  else delete next[id];
  arrangedSignal.value = next;
  remember();
}

/** What the lanes last reported once the window stopped moving: the window and a lane's width in pixels. */
export const settled = signal<{ range: TimeRange; width: number } | null>(null);

let held: { key: string; link: ChartLink } | null = null;

/**
 * The one link every Timeline lane shares. It is kept while the app is open, so leaving for
 * another screen and coming back shows the same window; a different zone or snapshot extent
 * starts a new one at `opening`.
 */
export function timelineLink(zone: string, extent: TimeRange, opening: TimeRange): ChartLink {
  const key = `${zone}:${extent.start}:${extent.end}`;
  if (held?.key !== key) {
    held = { key, link: createChartLink({ range: opening, extent, zone }) };
    settled.value = null;
  }
  return held.link;
}
