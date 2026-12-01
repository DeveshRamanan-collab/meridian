/**
 * "View as table": the same data a chart draws, as rows of text (PLAN.md 27). Built from the
 * layers a `TimeChart` is given, from sleep sessions or from a coverage series, with the same
 * formatters the readout uses, so the picture and the table cannot disagree. Pure: no DOM.
 */
import type { CanonicalUnit, Maturity, SeriesSlice, SleepSession, TimeRange } from "@/contracts";
import { DEFAULT_ZONE, formatClock, formatDay, formatDuration, formatInstant, formatInt, formatPercent, formatRange, formatValue } from "@/ui/format";
import { binTitle, layerLabel } from "./paint";
import { binAt, binStart, selectValues, type ValueKind } from "./series";
import type { Layer } from "./types";

export interface TableColumn {
  label: string;
  maturity?: Maturity;
}

export interface TableData {
  /** The first column heads the rows. */
  columns: TableColumn[];
  rows: string[][];
  /** Things with a start and an end rather than a value: plans, events, spans with no data. */
  spans: { kind: string; when: string; label: string }[];
}

export interface TableOptions {
  zone?: string;
  unit?: CanonicalUnit;
  format?: (v: number) => string;
  /** Only rows that overlap this range. */
  range?: TimeRange;
}

const NDASH = "–";
export const NO_DATA = "No data";

function capital(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function tableFromLayers(layers: Layer[], opts: TableOptions = {}): TableData {
  const zone = opts.zone ?? DEFAULT_ZONE;
  const columns: TableColumn[] = [{ label: "Time" }];
  const rows = new Map<number, { title: string; cells: string[] }>();
  const spans: TableData["spans"] = [];
  const shown = (a: number, b: number) => !opts.range || (b > opts.range.start && a < opts.range.end);
  const put = (t: number, title: string, col: number, text: string) => {
    let row = rows.get(t);
    if (!row) {
      row = { title, cells: [] };
      rows.set(t, row);
    }
    row.cells[col] = text;
  };
  const first = layers.find((l): l is Extract<Layer, { kind: "line" | "bars" }> => l.kind === "line" || l.kind === "bars");
  const ref = first ? { t0: first.series.t0, step: first.series.step } : null;
  const fmt = (v: number, unit?: CanonicalUnit) => (opts.format ? opts.format(v) : formatValue(v, opts.unit ?? unit ?? first?.series.unit ?? "none"));
  /** The row a loose instant belongs to: the bin of the first series that contains it. */
  const rowOf = (t: number): { key: number; title: string } => {
    if (!ref) return { key: t, title: formatInstant(t, zone) };
    const key = binStart(ref, binAt(ref, t));
    return { key, title: binTitle(key, ref.step, zone) };
  };
  const constants: { col: number; text: string }[] = [];

  for (const layer of layers) {
    if (layer.kind === "line" || layer.kind === "bars") {
      const s = layer.series;
      const kind: ValueKind = layer.value ?? (layer.kind === "bars" ? "sum" : "mean");
      const values = selectValues(s, kind);
      const envelope = layer.kind === "line" && !!layer.envelope;
      const col = columns.push({ label: layerLabel(layer), maturity: layer.kind === "line" ? (layer.maturity ?? s.maturity) : s.maturity }) - 1;
      const colRange = envelope ? columns.push({ label: "Lowest to highest" }) - 1 : -1;
      const colCount = columns.push({ label: `${capital(layer.countNoun ?? "sample")}s` }) - 1;
      for (let i = 0; i < values.length; i++) {
        const t = binStart(s, i);
        if (!shown(t, t + s.step)) continue;
        const title = binTitle(t, s.step, zone);
        const v = values[i]!;
        put(t, title, col, Number.isFinite(v) ? fmt(v, s.unit) : NO_DATA);
        if (colRange >= 0) put(t, title, colRange, Number.isFinite(v) ? `${fmt(s.min[i]!, s.unit)}${NDASH}${fmt(s.max[i]!, s.unit)}` : "");
        put(t, title, colCount, formatInt(s.count[i]!));
      }
    } else if (layer.kind === "rule") {
      const col = columns.push({ label: capital(layerLabel(layer)) }) - 1;
      constants.push({ col, text: fmt(layer.value) });
    } else if (layer.kind === "band") {
      const col = columns.push({ label: capital(layerLabel(layer)) }) - 1;
      if (typeof layer.lo === "number" && typeof layer.hi === "number") {
        constants.push({ col, text: `${fmt(layer.lo)}${NDASH}${fmt(layer.hi)}` });
        continue;
      }
      const b = { t0: layer.t0 ?? ref?.t0 ?? 0, step: layer.step ?? ref?.step ?? 86400, starts: layer.starts };
      const n = Math.max(typeof layer.lo === "number" ? 0 : layer.lo.length, typeof layer.hi === "number" ? 0 : layer.hi.length);
      for (let j = 0; j < n; j++) {
        const t = binStart(b, j);
        if (!shown(t, t + b.step)) continue;
        const lo = typeof layer.lo === "number" ? layer.lo : layer.lo[j]!;
        const hi = typeof layer.hi === "number" ? layer.hi : layer.hi[j]!;
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) continue;
        const row = rowOf(t);
        put(row.key, row.title, col, `${fmt(lo)}${NDASH}${fmt(hi)}`);
      }
    } else if (layer.kind === "rings") {
      const col = columns.push({ label: "Unusual for you" }) - 1;
      for (const pt of layer.points) {
        if (!shown(pt.t, pt.t + 1)) continue;
        const row = rowOf(pt.t);
        put(row.key, row.title, col, pt.label ? `${fmt(pt.v)} (${pt.label})` : fmt(pt.v));
      }
    } else if (layer.kind === "fan") {
      const col = columns.push({ label: `${layerLabel(layer)} range`, maturity: "forecast" }) - 1;
      const colMid = layer.mid ? columns.push({ label: "Most likely", maturity: "forecast" }) - 1 : -1;
      for (let i = 0; i < layer.t.length; i++) {
        const t = layer.t[i]!;
        if (!shown(t, t + 1)) continue;
        const row = rowOf(t);
        put(row.key, row.title, col, `${fmt(layer.lo[i]!)}${NDASH}${fmt(layer.hi[i]!)}`);
        if (colMid >= 0) put(row.key, row.title, colMid, fmt(layer.mid![i]!));
      }
    } else if (layer.kind === "plan") {
      for (const b of layer.blocks) if (shown(b.start, b.end)) spans.push({ kind: "Planned", when: formatRange(b, zone), label: b.label ?? "" });
    } else if (layer.kind === "events") {
      for (const ev of layer.events) {
        if (!shown(ev.start, Math.max(ev.end, ev.start + 1))) continue;
        spans.push({ kind: "Event", when: ev.end > ev.start ? formatRange(ev, zone) : formatInstant(ev.start, zone), label: ev.label });
      }
    } else if (layer.kind === "span") {
      if (shown(layer.range.start, layer.range.end)) spans.push({ kind: layerLabel(layer), when: formatRange(layer.range, zone), label: "" });
    } else {
      for (const sp of layer.spans) if (shown(sp.start, sp.end)) spans.push({ kind: NO_DATA, when: formatRange(sp, zone), label: "" });
    }
  }

  const keys = [...rows.keys()].sort((a, b) => a - b);
  const out: string[][] = [];
  for (const key of keys) {
    const row = rows.get(key)!;
    for (const c of constants) row.cells[c.col] = c.text;
    const cells = [row.title];
    for (let c = 1; c < columns.length; c++) cells.push(row.cells[c] ?? "");
    out.push(cells);
  }
  return { columns, rows: out, spans };
}

/** One row per night: when it began and ended and how long each stage lasted. */
export function tableFromSessions(sessions: SleepSession[], opts: { range?: TimeRange } = {}): TableData {
  const columns: TableColumn[] = [
    { label: "Night" },
    { label: "Fell asleep" },
    { label: "Woke" },
    { label: "Asleep" },
    { label: "Deep", maturity: "device_estimate" },
    { label: "Core", maturity: "device_estimate" },
    { label: "REM", maturity: "device_estimate" },
    { label: "Awake", maturity: "device_estimate" },
  ];
  const rows: string[][] = [];
  for (const s of [...sessions].sort((a, b) => a.start - b.start)) {
    if (opts.range && (s.end <= opts.range.start || s.start >= opts.range.end)) continue;
    const stage = (k: "deep" | "core" | "rem" | "awake") => (s.stagesMin[k] === undefined ? "" : formatDuration(s.stagesMin[k]));
    rows.push([
      formatDay(s.date) + (s.kind === "nap" ? " (nap)" : ""),
      formatClock(s.onsetClock),
      formatClock(s.wakeClock),
      formatDuration(s.asleepMin),
      stage("deep"),
      stage("core"),
      stage("rem"),
      stage("awake"),
    ]);
  }
  return { columns, rows, spans: [] };
}

/** One row per bin: the fraction of the bin that has samples. */
export function tableFromCoverage(series: SeriesSlice, opts: { zone?: string; range?: TimeRange } = {}): TableData {
  const zone = opts.zone ?? DEFAULT_ZONE;
  const rows: string[][] = [];
  for (let i = 0; i < series.coverage.length; i++) {
    const t = binStart(series, i);
    if (opts.range && (t + series.step <= opts.range.start || t >= opts.range.end)) continue;
    rows.push([binTitle(t, series.step, zone), formatPercent(series.coverage[i]!), formatInt(series.count[i]!)]);
  }
  return { columns: [{ label: "Time" }, { label: "Covered" }, { label: "Samples" }], rows, spans: [] };
}
