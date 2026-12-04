/**
 * Forecast records and their calibration (PLAN.md 19.9, A88; NOTES K3). Each import records the
 * forecasts it computed, shown or not, in `stores/forecasts/records/fc-<snapshot>.json`, written
 * once and never changed, with the model version that made them. A later snapshot scores the
 * shown ones: how often the 80% range held against the 80% it advertised, and the error beside
 * the weekday median's on the same days.
 */
import type { ForecastCalibration, ForecastOutcomeId, ForecastRecord, ForecastScore } from "../contracts/forecast";
import type { CanonicalUnit } from "../contracts/types";
import type { RollingDay } from "../engine/stats/rolling";
import { formatAmount } from "../engine/format";
import { coreError } from "../util/errors";
import { readJson, writeAtomic, type VaultFs } from "../store/fs";
import { parseIsoDate } from "../util/tz";
import { FORECAST_LEVEL, GATE_DAYS } from "./model";

export const RECORDS_DIR = "stores/forecasts/records";

export class ForecastRecordStore {
  constructor(private readonly fs: VaultFs) {}

  private path(id: string): string {
    if (!/^fc-[A-Za-z0-9_-]{1,80}$/.test(id)) throw coreError("not_found", `No forecast record ${String(id)}.`);
    return `${RECORDS_DIR}/${id}.json`;
  }

  async get(id: string): Promise<ForecastRecord | null> {
    return readJson<ForecastRecord>(this.fs, this.path(id)).catch(() => null);
  }

  /** Writes a new record; a record is never rewritten. */
  async write(r: ForecastRecord): Promise<void> {
    const path = this.path(r.id);
    if (await this.fs.exists(path)) throw new Error(`Forecast record ${r.id} exists; a record is never rewritten.`);
    await writeAtomic(this.fs, path, JSON.stringify(r));
  }

  /** Every readable record, newest first. */
  async list(): Promise<ForecastRecord[]> {
    const out: ForecastRecord[] = [];
    for (const name of await this.fs.list(RECORDS_DIR)) {
      const m = /^(fc-[A-Za-z0-9_-]{1,80})\.json$/.exec(name);
      if (!m) continue;
      const r = await this.get(m[1]!);
      if (r) out.push(r);
    }
    return out.sort((a, b) => b.madeAt - a.madeAt || a.id.localeCompare(b.id));
  }
}

const rd = (x: number, k = 3) => Math.round(x * 10 ** k) / 10 ** k;

function score(rows: { actual: number; estimate: number; low: number; high: number; baseline: number }[]): ForecastScore {
  const n = rows.length;
  if (!n) return { scored: 0, inside: 0, coverage: null, mae: null, baselineMae: null };
  let inside = 0;
  let ae = 0;
  let be = 0;
  for (const r of rows) {
    if (r.actual >= r.low && r.actual <= r.high) inside++;
    ae += Math.abs(r.actual - r.estimate);
    be += Math.abs(r.actual - r.baseline);
  }
  return { scored: n, inside, coverage: rd(inside / n), mae: rd(ae / n, 2), baselineMae: rd(be / n, 2) };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

/**
 * The calibration of one outcome: its shown forecasts from every record, scored where `s` (this
 * snapshot's masked series) has the day, and the next-night backtest's last 8 weeks beside them.
 */
export function calibrate(o: { id: ForecastOutcomeId; label: string; unit: CanonicalUnit }, records: ForecastRecord[], s: (day: number) => number, end: number, backtestDays: RollingDay[]): ForecastCalibration {
  const shown = records.flatMap((r) => r.points.filter((p) => p.outcome === o.id && p.shown));
  const rows = shown.flatMap((p) => {
    const day = parseIsoDate(p.date);
    const actual = day <= end ? s(day) : NaN;
    return Number.isFinite(actual) ? [{ ...p, actual }] : [];
  });
  const horizons = [...new Set(rows.map((r) => r.horizonDays))].sort((a, b) => a - b);
  const live = { recorded: shown.length, ...score(rows), byHorizon: horizons.map((h) => ({ horizonDays: h, ...score(rows.filter((r) => r.horizonDays === h)) })) };
  const bt = score(
    backtestDays.flatMap((x) => {
      const a = x.day <= end && x.day > end - GATE_DAYS ? s(x.day) : NaN;
      return Number.isFinite(a) && Number.isFinite(x.low) ? [{ actual: a, estimate: x.model, low: x.low, high: x.high, baseline: x.base }] : [];
    }),
  );
  const err = (v: number) => formatAmount(o.id, o.unit, v);
  const parts: string[] = [];
  if (!shown.length) parts.push(`${o.label}: no shown forecast has been recorded at an import yet.`);
  else if (!live.scored) parts.push(`${o.label}: ${shown.length} shown ${shown.length === 1 ? "forecast was" : "forecasts were"} recorded at imports; none of ${shown.length === 1 ? "its day has" : "their days have"} been recorded since.`);
  else {
    parts.push(
      `${o.label}: of ${live.scored} shown ${live.scored === 1 ? "forecast" : "forecasts"} made at an import and recorded since, ${live.inside} (${pct(live.coverage!)}) fell inside ${live.scored === 1 ? "its" : "their"} 80% range, against the 80% advertised.`,
      `They were off by ${err(live.mae!)} on average, against ${err(live.baselineMae!)} for the weekday median on the same days.`,
    );
  }
  if (bt.scored) parts.push(`In the last 8 weeks' backtest the next-night 80% ranges held on ${bt.inside} of ${bt.scored} days (${pct(bt.coverage!)}).`);
  return { outcome: o.id, label: o.label, unit: o.unit, level: FORECAST_LEVEL, live, backtest: bt, text: parts.join(" ") };
}
