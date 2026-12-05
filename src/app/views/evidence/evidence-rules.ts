/**
 * The Evidence screen's small pure steps: which section is open, how metrics are searched
 * and grouped, how a coverage cell is looked up and shaded, and how a source order is
 * replayed. No DOM, no core calls, and no statistics: counts and totals are the core's.
 */
import type { CoverageMap, IsoDate, MetricFamily, MetricInfo, SnapshotInfo, SourceId, SourceInfo } from "@/contracts";
import { formatInt } from "@/ui/format";
import { isoDate, parseIsoDate } from "@/util/tz";

export type EvidenceTab = "inventory" | "coverage" | "sources" | "duplicates" | "snapshots" | "imports" | "claude";

export const EVIDENCE_TABS: { id: EvidenceTab; label: string; purpose: string }[] = [
  { id: "inventory", label: "Inventory", purpose: "Every kind of record in the vault" },
  { id: "coverage", label: "Coverage", purpose: "When each metric was and was not recorded" },
  { id: "sources", label: "Sources", purpose: "The devices and apps the records came from" },
  { id: "duplicates", label: "Duplicates", purpose: "How overlapping records became one total" },
  { id: "snapshots", label: "Snapshots", purpose: "The app as of an earlier export" },
  { id: "imports", label: "Imports", purpose: "Every import and its receipt" },
  { id: "claude", label: "Sent to Claude", purpose: "Every call to Claude and exactly what it was given" },
];

export function isEvidenceTab(text: string | undefined): text is EvidenceTab {
  return !!text && EVIDENCE_TABS.some((t) => t.id === text);
}

/** The section named after the destination in the address: "#evidence/coverage". */
export function tabFromHash(hash: string): EvidenceTab | null {
  const part = hash.replace(/^#/, "").split("/")[1]?.split("?")[0];
  return isEvidenceTab(part) ? part : null;
}

// ───────────────────────────────────────────────────────────── inventory

export const familyWords: Record<MetricFamily, string> = {
  activity: "Activity",
  heart: "Heart",
  sleep: "Sleep",
  breathing: "Breathing",
  body: "Body",
  mobility: "Mobility",
  environment: "Environment",
  nutrition: "Nutrition",
  mind: "Mind",
  reproductive: "Cycle",
  workouts: "Workouts",
  logs: "Your logs",
  other: "Other",
};

const FAMILY_ORDER = Object.keys(familyWords) as MetricFamily[];

/** True when every word of the query is found in the metric's name, id, family or Apple types. */
/**
 * The pieces of a name from an export between which a line may break. An app that names
 * itself by a dotted identifier ("com.example.treadmill") is one long word to a browser, and
 * a narrow card cut it wherever the line ran out ("…tre" / "admill"). It may break after a
 * dot, an underscore or a slash instead. Joined, the pieces are the name unchanged.
 */
export function nameParts(name: string): string[] {
  return name.match(/[^._/]+[._/]*|[._/]+/g) ?? [name];
}

/** A first and a last day as written, or the one day where they are the same: a source with a single weigh-in read "8 Jan 2026 to 8 Jan 2026". */
export function daySpanWords(from: string, to: string): string {
  return from === to ? from : `${from} to ${to}`;
}

export function matchMetric(m: MetricInfo, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = [m.label, m.id, familyWords[m.family], m.unit, ...m.appleTypes].join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}

export interface FamilyGroup {
  family: MetricFamily;
  label: string;
  metrics: MetricInfo[];
}

/** Metrics by family, in a fixed family order; the order inside a family is the core's. */
export function groupByFamily(metrics: readonly MetricInfo[]): FamilyGroup[] {
  const by = new Map<MetricFamily, MetricInfo[]>();
  for (const m of metrics) {
    const list = by.get(m.family) ?? [];
    list.push(m);
    by.set(m.family, list);
  }
  return FAMILY_ORDER.filter((f) => by.has(f)).map((family) => ({ family, label: familyWords[family], metrics: by.get(family)! }));
}

// ───────────────────────────────────────────────────────────── coverage

/** The days a coverage map holds, oldest first. */
export function daysOf(map: Pick<CoverageMap, "from" | "days">): IsoDate[] {
  const first = parseIsoDate(map.from);
  return Array.from({ length: map.days }, (_, i) => isoDate(first + i));
}

/** Samples in one hour of one day, or 0 outside the map. */
export function cellAt(hours: ArrayLike<number>, day: number, hour: number): number {
  if (day < 0 || hour < 0 || hour > 23) return 0;
  return hours[day * 24 + hour] ?? 0;
}

/** The busiest hour in the map: the top of the shading scale. */
export function busiest(hours: ArrayLike<number>): number {
  let max = 0;
  for (let i = 0; i < hours.length; i++) if (hours[i]! > max) max = hours[i]!;
  return max;
}

/**
 * How strongly to shade a cell, 0..1. An empty hour is exactly 0 (it is drawn as "not
 * recorded", never as "low"); one sample is already clearly visible; the scale is
 * logarithmic so an hour of workout sampling does not wash out ordinary hours.
 */
export function shade(count: number, max: number): number {
  if (!(count > 0) || !(max > 0)) return 0;
  return 0.22 + 0.78 * Math.min(1, Math.log1p(count) / Math.log1p(max));
}

/** The first day of a map that ends on `to` and holds `days` days. */
export function coverageFrom(to: IsoDate, days: number): IsoDate {
  return isoDate(parseIsoDate(to) - (days - 1));
}

// ───────────────────────────────────────────────────────────── sources and duplicates

/** Sources in the order they win when two overlap (lower priority number first). */
export function byPriority(sources: readonly SourceInfo[]): SourceInfo[] {
  return [...sources].sort((a, b) => a.priority - b.priority || a.label.localeCompare(b.label));
}

/** The same order with one source moved to the front: the order to replay a day with. */
export function promote(order: readonly SourceId[], first: SourceId): SourceId[] {
  return [first, ...order.filter((id) => id !== first)];
}

/**
 * The metrics that were recorded, as opposed to worked out. The core also lists what it works
 * out once a day from the recordings (time asleep, sleep onset, overnight HRV) so the Timeline
 * can draw it; those have day and week levels only and no samples of their own, so they have
 * no hour-by-hour coverage and no duplicates to resolve, and they are not kinds of record.
 * Evidence is about what was recorded, so every section of it reads this list.
 */
export function recordedMetrics(metrics: readonly MetricInfo[]): MetricInfo[] {
  return metrics.filter((m) => m.resolutions.some((step) => step < 86400));
}

/** Metrics that more than one source records, where duplicates had to be resolved. */
export function overlapping(metrics: readonly MetricInfo[]): MetricInfo[] {
  return recordedMetrics(metrics).filter((m) => m.sources.length > 1);
}

/**
 * What a resolved day's totals are. For a metric that adds up over a day (steps, energy)
 * they are amounts in its unit. For any other the core counts samples, as its rule says: a
 * pulse or a night's stages have no day total, and the question is how many readings were
 * kept and how many set aside.
 */
export function totalsCountSamples(metric: Pick<MetricInfo, "kind">): boolean {
  return metric.kind !== "cumulative";
}

export function sampleCountWords(n: number): string {
  return `${formatInt(n)} ${n === 1 ? "sample" : "samples"}`;
}

const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];

/** A place in an order, counted from 0: "first" to "tenth" in words, then "11th", "22nd". */
export function ordinal(n: number): string {
  const word = ORDINALS[n];
  if (word) return word;
  const place = n + 1;
  const tens = place % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : (["th", "st", "nd", "rd"][place % 10] ?? "th");
  return `${place}${suffix}`;
}

/** True when a source has records with dates. One that is named only on other entries, such as workouts, has none, and the core gives it the dates 0 and 0. */
export function hasDatedRecords(s: Pick<SourceInfo, "recordCount" | "first" | "last">): boolean {
  return s.recordCount > 0 && s.last > 0 && s.last >= s.first;
}

// ───────────────────────────────────────────────────────────── snapshots

export const snapshotWords: Record<SnapshotInfo["status"], { label: string; tip: string }> = {
  published: { label: "Current", tip: "The snapshot every screen reads" },
  superseded: { label: "Earlier", tip: "Replaced by a later import. Nothing in it was deleted." },
  ambiguous: { label: "Waiting for review", tip: "Staged, not published: it has differences only you can decide" },
  staged: { label: "Staged", tip: "Read and checked, not published yet" },
  incomplete: { label: "Incomplete", tip: "The archive was cut short, so it was never published" },
};

/** A snapshot can be looked at when it was published at some point. */
export function viewable(s: Pick<SnapshotInfo, "status">): boolean {
  return s.status === "published" || s.status === "superseded";
}
