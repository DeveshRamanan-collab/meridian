/**
 * Builds the evidence system's input from a derived snapshot (src/derive) and your log, so the
 * real core computes facts exactly the way the tests do: one function, no hidden state.
 */
import type { SnapshotId, UtcSeconds } from "../contracts/types";
import type { Derived } from "../derive/derive";
import { addLogColumns, frameFromDayTable, type FrameLog } from "../engine/frame";
import type { EvidenceInput, SourceCount } from "./facts";

/** Which derived metric's records stand behind a day-table column, for receipts. */
const COLUMN_METRIC: Record<string, string> = {
  "hrv.night": "hrv.sdnn",
  "hrv.night_count": "hrv.sdnn",
  "resp.night": "resp",
  "spo2.night": "spo2",
  "hr.sleep": "hr",
  "hr.min": "hr",
  "hr.max": "hr",
  "mix.watch_steps": "steps",
  "steps.nonworkout": "steps",
};

export interface FromDerivedOptions {
  snapshot: SnapshotId;
  zone: string;
  end: UtcSeconds;
  importerVersion: string;
  baselineDays: number;
  logs: FrameLog[];
  plan?: { workoutsPerWeek: number } | null;
}

export function evidenceInputFromDerived(d: Derived, o: FromDerivedOptions): EvidenceInput {
  const frame = addLogColumns(frameFromDayTable(d.days), o.logs, o.zone);
  const labels = d.sources.list.map((s) => s.label);
  // Per metric: local day → source index → record count, built on first use.
  const perDay = new Map<string, Map<number, Map<number, number>>>();
  const countsFor = (metricId: string): Map<number, Map<number, number>> | null => {
    const hit = perDay.get(metricId);
    if (hit) return hit;
    const m = d.metrics.get(metricId);
    if (!m || m.partial) return null;
    const out = new Map<number, Map<number, number>>();
    const s = m.samples;
    const atEnd = m.def.anchor === "end" || m.def.id === "sleep";
    for (let i = 0; i < s.n; i++) {
      if (m.kept && !m.kept[i]) continue;
      const day = d.clock.day(atEnd ? s.t1[i]! : (s.t0[i]! + s.t1[i]!) / 2);
      let bySrc = out.get(day);
      if (!bySrc) out.set(day, (bySrc = new Map()));
      bySrc.set(s.src[i]!, (bySrc.get(s.src[i]!) ?? 0) + 1);
    }
    perDay.set(metricId, out);
    return out;
  };
  const sum = (byDay: Map<number, Map<number, number>>, days: number[]): SourceCount[] => {
    const total = new Map<number, number>();
    for (const day of days) for (const [src, n] of byDay.get(day) ?? []) total.set(src, (total.get(src) ?? 0) + n);
    return mergeLabels([...total].sort((a, b) => b[1] - a[1]).map(([src, records]) => ({ label: labels[src] ?? "Unknown source", records })));
  };
  const sourcesFor = (column: string, days: number[]): SourceCount[] => {
    if (column.startsWith("cov.")) return [];
    if (column.startsWith("workout.")) {
      const want = new Set(days);
      const total = new Map<number, number>();
      for (const w of d.workouts) if (want.has(d.clock.day(w.start))) total.set(w.src, (total.get(w.src) ?? 0) + 1);
      return mergeLabels([...total].sort((a, b) => b[1] - a[1]).map(([src, records]) => ({ label: labels[src] ?? "Unknown source", records })));
    }
    const metricId = COLUMN_METRIC[column] ?? (column.startsWith("sleep.") ? "sleep" : column);
    const byDay = countsFor(metricId);
    return byDay ? sum(byDay, days) : [];
  };
  const topLabels = (metricId: string, k: number): string[] => {
    const byDay = countsFor(metricId);
    if (!byDay) return [];
    return sum(byDay, [...byDay.keys()]).slice(0, k).map((s) => s.label);
  };
  return {
    snapshot: o.snapshot,
    zone: o.zone,
    end: o.end,
    frame,
    baselineDays: o.baselineDays,
    versions: { importer: o.importerVersion, derive: d.version },
    sourcesFor,
    coverageSources: { sleep: topLabels("sleep", 2), heart: topLabels("hr", 1) },
    plan: o.plan ?? null,
  };
}

/** Two sources with the same generic label (two watches) read as one line. */
function mergeLabels(list: SourceCount[]): SourceCount[] {
  const out = new Map<string, number>();
  for (const s of list) out.set(s.label, (out.get(s.label) ?? 0) + s.records);
  return [...out].map(([label, records]) => ({ label, records }));
}
