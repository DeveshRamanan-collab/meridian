/**
 * The forecast service (PLAN.md 19.9, F4; NOTES K1 to K4), built on the core's own contract like
 * the planner, so the real core and the mock share it. It reads the snapshot's day table for the
 * two outcomes and the sleep coverage, applies the engine's night rule (nights recorded thinly
 * count as missing), and runs the pure model. `record` is the core's to call when an import is
 * published; reading never records.
 */
import type { MeridianCore, SnapshotId } from "../contracts";
import type { CalibrationReport, ForecastClient, ForecastFan, ForecastOutcomeId, ForecastRecord, NightForecast, TrendsAnswer, TrendsQuery } from "../contracts/forecast";
import type { DayTable } from "../contracts/types";
import { EngineData } from "../engine/data";
import { frameFromDayTable } from "../engine/frame";
import type { VaultFs } from "../store/fs";
import { coreError } from "../util/errors";
import { isoDate, localDayOf, parseIsoDate, utcToLocal } from "../util/tz";
import { FORECAST_LEVEL, FORECAST_OUTCOMES, NIGHT_BASELINE, NIGHT_FORECAST_VERSION, NIGHT_MODEL, fanRuns, forecastFan, outcomeForecast, type OutcomeRun, type SeriesInput } from "./model";
import { calibrate, ForecastRecordStore } from "./records";
import { metricTrend, missingTrend, TREND_HORIZON_DAYS, TREND_HORIZON_RANGE, TREND_LEVEL, TREND_SPAN_DAYS, TREND_SPAN_RANGE, TREND_VERSION } from "./trends";
import { lowerLabel } from "../util/format";

/** Days of history read: the 180-day training window, 16 weeks of gates and their warm-up. */
const READ_DAYS = 420;
/** An export made at or after this local hour holds the night that ended that morning. */
const NIGHT_DONE_HOUR = 12;

export interface ForecastDeps {
  core: () => Pick<MeridianCore, "vault" | "query">;
  fs: VaultFs;
  now: () => number;
  /** The model version stamped on records (a test can act out a model update). */
  version?: string;
}

interface Loaded {
  snapshot: SnapshotId;
  zone: string;
  through: number;
  inputs: Map<ForecastOutcomeId, SeriesInput>;
  runs: Map<ForecastOutcomeId, OutcomeRun>;
}

export const recordId = (snapshot: SnapshotId) => `fc-${snapshot.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 80)}`;

export function forecastClient(d: ForecastDeps): ForecastClient & { record(snapshot: SnapshotId): Promise<ForecastRecord | null> } {
  const store = new ForecastRecordStore(d.fs);
  const version = d.version ?? NIGHT_FORECAST_VERSION;
  const cache = new Map<string, Promise<Loaded>>();

  const load = (snapshot?: SnapshotId): Promise<Loaded> => {
    const go = async (): Promise<Loaded> => {
      const core = d.core();
      const [info, settings] = await Promise.all([core.vault.info(), core.vault.settings()]);
      const id = snapshot ?? info.head;
      const snap = info.snapshots.find((s) => s.id === id);
      if (!id) throw coreError("no_snapshot", "There is no import yet, so there is nothing to forecast from.");
      if (!snap) throw coreError("not_found", `No snapshot ${String(snapshot)}.`);
      const zone = settings.displayZone;
      const exportDay = localDayOf(zone, snap.exportDate);
      const nightDone = utcToLocal(zone, snap.exportDate).hour >= NIGHT_DONE_HOUR;
      const available = new Set((await core.query.dayColumns(id)).map((c) => c.id));
      const columns = [...FORECAST_OUTCOMES.map((o) => o.id), "cov.sleep"].filter((c) => available.has(c));
      const table = (await core.query.days({ from: isoDate(exportDay - READ_DAYS), to: isoDate(exportDay), columns, snapshot: id })) as DayTable;
      const frame = frameFromDayTable(table);
      const inputs = new Map<ForecastOutcomeId, SeriesInput>();
      const runs = new Map<ForecastOutcomeId, OutcomeRun>();
      let through = exportDay - 1;
      if (frame.dates.length) {
        const data = new EngineData(frame, { lastDay: isoDate(exportDay) });
        for (const o of FORECAST_OUTCOMES) {
          if (!available.has(o.id)) continue;
          const s = data.series(o.id);
          const end = nightDone && Number.isFinite(s(exportDay)) ? exportDay : exportDay - 1;
          const input = { s, firstDay: data.firstDay, end };
          inputs.set(o.id, input);
          runs.set(o.id, outcomeForecast(o, input));
          through = Math.max(through, end);
        }
      }
      return { snapshot: id, zone, through, inputs, runs };
    };
    const key = snapshot ?? "";
    if (snapshot === undefined) return go(); // HEAD moves; only named snapshots are cached
    let p = cache.get(key);
    if (!p) {
      p = go();
      p.catch(() => cache.delete(key));
      cache.set(key, p);
      while (cache.size > 4) cache.delete(cache.keys().next().value as string);
    }
    return p;
  };

  const loadNamed = async (snapshot?: SnapshotId) => {
    if (snapshot !== undefined && typeof snapshot !== "string") throw coreError("invalid_query", "snapshot must be a snapshot id.");
    if (snapshot !== undefined) return load(snapshot);
    const head = (await d.core().vault.info()).head;
    if (!head) throw coreError("no_snapshot", "There is no import yet, so there is nothing to forecast from.");
    return load(head);
  };

  const next = async (q?: { snapshot?: SnapshotId }): Promise<NightForecast> => {
    if (q !== undefined && (q === null || typeof q !== "object")) throw coreError("invalid_query", "A forecast query must be an object.");
    const l = await loadNamed(q?.snapshot);
    const outcomes = FORECAST_OUTCOMES.flatMap((o) => (l.runs.has(o.id) ? [l.runs.get(o.id)!.forecast] : []));
    const lines = outcomes.map((o) => o.text);
    if (!outcomes.length) lines.push("This snapshot has no sleep recorded, so there is nothing to forecast.");
    return { snapshot: l.snapshot, zone: l.zone, through: isoDate(l.through), level: FORECAST_LEVEL, version, model: NIGHT_MODEL, baseline: NIGHT_BASELINE, outcomes, lines };
  };

  const fan = async (q: { outcome: ForecastOutcomeId; snapshot?: SnapshotId }): Promise<ForecastFan> => {
    if (!q || typeof q !== "object") throw coreError("invalid_query", "A fan query names an outcome.");
    const o = FORECAST_OUTCOMES.find((x) => x.id === q.outcome);
    if (!o) throw coreError("invalid_query", `"${String(q.outcome)}" is not a forecast outcome; use ${FORECAST_OUTCOMES.map((x) => x.id).join(" or ")}.`);
    const l = await loadNamed(q.snapshot);
    const input = l.inputs.get(o.id);
    const run = l.runs.get(o.id);
    if (!input || !run) throw coreError("not_found", `This snapshot has no ${lowerLabel(o.label)} recorded.`);
    return { snapshot: l.snapshot, ...forecastFan(o, input, run) };
  };

  const record = async (snapshot: SnapshotId): Promise<ForecastRecord | null> => {
    const id = recordId(snapshot);
    if (await store.get(id)) return null;
    const l = await load(snapshot);
    const points: ForecastRecord["points"] = [];
    for (const o of FORECAST_OUTCOMES) {
      const input = l.inputs.get(o.id);
      const run = l.runs.get(o.id);
      if (!input || !run) continue;
      const { fan: f, raw } = fanRuns(o, input, run);
      // what each horizon computed, shown or not: the record keeps the numbers either way
      f.horizons.forEach((p, i) => {
        const x = raw[i];
        if (!x || !Number.isFinite(x.model) || !Number.isFinite(x.low)) return;
        const r1 = (v: number) => Math.round(v * 10) / 10;
        points.push({ outcome: o.id, date: p.date, horizonDays: p.horizonDays, shown: p.estimate !== null, estimate: r1(x.model), low: r1(x.low), high: r1(x.high), baseline: p.baseline });
      });
    }
    const info = (await d.core().vault.info()).snapshots.find((s) => s.id === snapshot)!;
    const r: ForecastRecord = { id, snapshot, madeAt: Math.max(d.now(), info.exportDate), version, zone: l.zone, through: isoDate(l.through), points };
    await store.write(r);
    return r;
  };

  const calibration = async (q?: { snapshot?: SnapshotId }): Promise<CalibrationReport> => {
    if (q !== undefined && (q === null || typeof q !== "object")) throw coreError("invalid_query", "A calibration query must be an object.");
    const l = await loadNamed(q?.snapshot);
    const records = (await store.list()).filter((r) => r.snapshot !== l.snapshot);
    const outcomes = FORECAST_OUTCOMES.flatMap((o) => {
      const input = l.inputs.get(o.id);
      const run = l.runs.get(o.id);
      return input && run ? [calibrate(o, records, input.s, input.end, run.days)] : [];
    });
    const lines = outcomes.map((o) => o.text);
    if (!records.length) lines.unshift("No import has recorded forecasts yet: each import from now on records what it forecast, and later imports score it.");
    return { snapshot: l.snapshot, records: records.length, outcomes, lines };
  };

  const trends = async (q: TrendsQuery): Promise<TrendsAnswer> => {
    if (!q || typeof q !== "object") throw coreError("invalid_query", "A trends query must be an object.");
    if (!Array.isArray(q.metrics) || q.metrics.some((m) => typeof m !== "string")) throw coreError("invalid_query", "metrics must be a list of metric ids.");
    if (q.metrics.length > MAX_TREND_METRICS) throw coreError("invalid_query", `At most ${MAX_TREND_METRICS} metrics a call.`);
    const whole = (v: unknown, field: string, [lo, hi]: [number, number], dflt: number) => {
      if (v === undefined) return dflt;
      if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) throw coreError("invalid_query", `${field} must be a whole number of days from ${lo} to ${hi}.`);
      return v;
    };
    const spanDays = whole(q.spanDays, "spanDays", TREND_SPAN_RANGE, TREND_SPAN_DAYS);
    const horizonDays = whole(q.horizonDays, "horizonDays", TREND_HORIZON_RANGE, TREND_HORIZON_DAYS);
    let asked: number | undefined;
    if (q.to !== undefined) {
      asked = typeof q.to === "string" ? parseIsoDate(q.to) : NaN;
      if (!Number.isFinite(asked)) throw coreError("invalid_query", "to must be a date written YYYY-MM-DD.");
    }
    if (q.snapshot !== undefined && typeof q.snapshot !== "string") throw coreError("invalid_query", "snapshot must be a snapshot id.");
    const core = d.core();
    const [info, settings] = await Promise.all([core.vault.info(), core.vault.settings()]);
    const id = q.snapshot ?? info.head;
    if (!id) throw coreError("no_snapshot", "There is no import yet, so there is no trend to draw.");
    const snap = info.snapshots.find((s) => s.id === id);
    if (!snap) throw coreError("not_found", `No snapshot ${String(q.snapshot)}.`);
    const zone = settings.displayZone;
    // the export's own day is partial: a day's total or median is whole only the day before
    const lastComplete = localDayOf(zone, snap.exportDate) - 1;
    const to = Math.min(asked ?? lastComplete, lastComplete);
    const wanted = new Set(q.metrics);
    const columns = await core.query.dayColumns(id);
    const have = new Map(columns.filter((c) => wanted.has(c.id)).map((c) => [c.id, c]));
    const read = [...have.keys(), ...(columns.some((c) => c.id === "cov.sleep") ? ["cov.sleep"] : [])];
    const readFrom = to - spanDays + 1;
    const readTo = Math.min(lastComplete, to + horizonDays);
    const table = have.size ? ((await core.query.days({ from: isoDate(readFrom), to: isoDate(readTo), columns: [...new Set(read)], snapshot: id })) as DayTable) : null;
    const data = table && table.dates.length ? new EngineData(frameFromDayTable(table), { lastDay: isoDate(readTo) }) : null;
    const from = data ? Math.max(readFrom, data.firstDay) : readFrom;
    const items = q.metrics.map((m) => {
      const col = have.get(m);
      if (!col || !data || !data.has(m)) return missingTrend(m, to, from);
      return metricTrend({ metric: m, label: col.label, unit: col.unit, series: data.series(m), from, to, spanDays, horizonDays, lastDay: readTo });
    });
    return { snapshot: id, zone, to: isoDate(to), level: TREND_LEVEL, version: TREND_VERSION, items };
  };

  return { next, fan, calibration, records: () => store.list(), record, trends };
}

/** Measures one trends call may ask for. */
export const MAX_TREND_METRICS = 40;
