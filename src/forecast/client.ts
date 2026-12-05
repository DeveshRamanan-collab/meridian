/**
 * The forecast service (PLAN.md 19.9, F4; NOTES K1 to K4), built on the core's own contract like
 * the planner, so the real core and the mock share it. It reads the snapshot's day table for the
 * two outcomes and the sleep coverage, applies the engine's night rule (nights recorded thinly
 * count as missing), and runs the pure model. `record` is the core's to call when an import is
 * published; reading never records.
 */
import type { MeridianCore, SnapshotId } from "../contracts";
import type { CalibrationReport, ForecastClient, ForecastFan, ForecastOutcomeId, ForecastRecord, NightForecast } from "../contracts/forecast";
import type { DayTable } from "../contracts/types";
import { EngineData } from "../engine/data";
import { frameFromDayTable } from "../engine/frame";
import type { VaultFs } from "../store/fs";
import { coreError } from "../util/errors";
import { isoDate, localDayOf, utcToLocal } from "../util/tz";
import { FORECAST_LEVEL, FORECAST_OUTCOMES, NIGHT_BASELINE, NIGHT_FORECAST_VERSION, NIGHT_MODEL, fanRuns, forecastFan, outcomeForecast, type OutcomeRun, type SeriesInput } from "./model";
import { calibrate, ForecastRecordStore } from "./records";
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

  return { next, fan, calibration, records: () => store.list(), record };
}
