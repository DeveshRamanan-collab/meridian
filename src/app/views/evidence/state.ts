/**
 * What the Evidence screen remembers between visits: the open section and the metric its
 * sections are about. Other screens open a section through `openEvidenceSection`.
 */
import { signal } from "@preact/signals";
import type { MetricId } from "@/contracts";
import { go } from "../../routes";
import { tabFromHash, type EvidenceTab } from "./evidence-rules";

const hasDom = typeof window !== "undefined";

export const evidenceTab = signal<EvidenceTab>((hasDom ? tabFromHash(window.location.hash) : null) ?? "inventory");
/** The metric Inventory has selected, Coverage shows and Duplicates replays. */
export const evidenceMetric = signal<MetricId | null>(null);

export function setEvidenceTab(tab: EvidenceTab): void {
  evidenceTab.value = tab;
  // The section is part of the address, so a reload or a shared screenshot lands on it; it does not add a history entry.
  if (hasDom && window.location.hash.replace(/^#/, "").split("/")[0] === "evidence") window.history.replaceState(null, "", `#evidence/${tab}`);
}

/** Open the Evidence screen on a section, optionally about one metric. */
export function openEvidenceSection(tab: EvidenceTab, metric?: MetricId): void {
  if (metric) evidenceMetric.value = metric;
  evidenceTab.value = tab;
  go("evidence");
  if (hasDom) window.history.replaceState(null, "", `#evidence/${tab}`);
}

if (hasDom) {
  window.addEventListener("hashchange", () => {
    const tab = tabFromHash(window.location.hash);
    if (tab) evidenceTab.value = tab;
  });
}
