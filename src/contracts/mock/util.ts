/**
 * Small helpers shared by the mock core: errors, latency, handles, display rounding.
 * Nothing here touches the DOM, Node or the wall clock except `delay` (setTimeout), which
 * only paces delivery and never feeds data.
 */
import { coreError, isCoreError, toCoreError } from "../../util/errors";
export { coreError, isCoreError, toCoreError };

export function delay(ms: number): Promise<void> {
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Runs `fn` after the configured latency and rejects with a CoreError on any failure. */
export async function respond<T>(latencyMs: number, fn: () => T | Promise<T>): Promise<T> {
  await delay(latencyMs);
  try {
    return await fn();
  } catch (e) {
    throw toCoreError(e);
  }
}

export { createHandle } from "../../util/handle";

// ───────────────────────────────────────────────────────────── dates

export {
  countWord,
  dateOf,
  fixed,
  formatClock,
  formatDuration,
  groupThousands,
  isoInstant,
  isoWeekLabel,
  monthName,
  pad2,
  parseDateOrThrow,
  parseIsoWeek,
  shortDate,
  signed,
  weekdayName,
} from "../../util/format";

// ───────────────────────────────────────────────────────────── misc

/** 8 hex characters from a 32-bit value. */
export function hex8(n: number): string {
  return (n >>> 0).toString(16).padStart(8, "0");
}

/** Lower bound: first index i with arr[i] >= x. */
export function lowerBound(arr: ArrayLike<number>, x: number, lo = 0, hi = arr.length): number {
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Total length of overlap between [a, b) and a flat list of sorted disjoint intervals [s0, e0, s1, e1, …]. */
export function overlapWith(flat: ArrayLike<number>, a: number, b: number): number {
  let total = 0;
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const s = flat[i]!;
    const e = flat[i + 1]!;
    if (e <= a) continue;
    if (s >= b) break;
    total += Math.min(b, e) - Math.max(a, s);
  }
  return total;
}

export function clone<T>(x: T): T {
  return structuredClone(x);
}
