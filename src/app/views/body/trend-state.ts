/**
 * Body, the trends under the body: the span they are worked out over, whether they are shown,
 * and whether a region's measures without a summary this week are listed too. Kept while the
 * app is open, across regions and weeks.
 */
import { signal } from "@preact/signals";
import { onVaultSwitch } from "../../core";
import type { SpanId } from "./trend-rules";

export const trendSpan = signal<SpanId>("3m");
export const trendsOpen = signal(true);
export const trendsAll = signal(false);

onVaultSwitch(() => {
  trendSpan.value = "3m";
  trendsOpen.value = true;
  trendsAll.value = false;
});
