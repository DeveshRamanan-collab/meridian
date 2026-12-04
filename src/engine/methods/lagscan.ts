/**
 * lag_scan (PLAN.md 19.6, A10, A42): Spearman's ρ between the driver at step t and the outcome at
 * step t + lag for every lag from 0 to maxLag, in days (day-table columns) or in hours (hourly
 * bins of two measures). Each p-value uses an effective sample size for two autocorrelated series
 * (n_eff = n(1 − r_x r_y)/(1 + r_x r_y) from the lag-1 autocorrelations of their ranks), and the
 * lags form one family for Benjamini–Hochberg. The best lag is the strongest one that clears
 * q < 0.05.
 *
 * The lag explorer counts what the scan cost (NOTES.md N97): `comparisons` is the number of lags
 * tried; a lag that clears p < 0.05 on its own but not q < 0.05 once every lag is counted is
 * flagged in `extra` rather than reported; and a link found this way is "exploratory" until later
 * weeks repeat it (PLAN.md 19.8).
 */
import type { LagScanResult } from "../../contracts/engine";
import { ranks } from "../../util/num";
import { dayStartUtc, isoDate } from "../../util/tz";
import { checkParams, engineError, int, oneOf, rd, str, type EngineData } from "../data";
import { lowerFirst, num, plural } from "../format";
import { correlationInterval, correlationP, effectiveN, spearman } from "../stats/correlation";
import { benjaminiHochberg } from "../stats/multiplicity";
import { lag1 } from "../stats/robust";
import type { MethodDef } from "./common";

export const FDR_LEVEL = 0.05;
/** A lag "looks significant on its own" below this p-value. */
export const NOMINAL_LEVEL = 0.05;
const MIN_PAIRS = 8;
/** Default window for hourly lags: the last 8 weeks. */
const HOUR_DAYS = 56;

export interface LagEntryWithInterval {
  lag: number;
  rho: number;
  p: number;
  q: number;
  n: number;
  /** Effective number of independent pairs used for p and the interval (an addition). */
  nEff: number;
  /** 95% interval for ρ (Fisher z on nEff; an addition). */
  low: number;
  high: number;
  nominal: boolean;
  discovery: boolean;
}

export interface LagScanResultWithIntervals extends LagScanResult {
  lags: LagEntryWithInterval[];
}

/** One row per lag: Spearman's ρ of xs[i] with ys[i + lag], NaN pairs skipped. */
export function scanLags(xs: Float64Array, ys: Float64Array, maxLag: number): { lags: LagEntryWithInterval[]; used: number } {
  const rx = lag1(ranks(xs));
  const ry = lag1(ranks(ys));
  const lags: LagEntryWithInterval[] = [];
  let used = 0;
  for (let lag = 0; lag <= maxLag; lag++) {
    const px: number[] = [];
    const py: number[] = [];
    for (let i = 0; i + lag < xs.length; i++) {
      const u = xs[i];
      const v = ys[i + lag];
      if (Number.isFinite(u) && Number.isFinite(v)) {
        px.push(u);
        py.push(v);
      }
    }
    const n = px.length;
    used = Math.max(used, n);
    const r = n >= MIN_PAIRS ? spearman(px, py) : NaN;
    const nEff = effectiveN(n, rx, ry);
    const ok = Number.isFinite(r);
    const ci = correlationInterval(r, nEff);
    lags.push({ lag, rho: ok ? rd(r, 4) : 0, p: ok ? correlationP(r, nEff) : 1, q: 1, n, nEff: rd(nEff, 1), low: ok ? rd(ci.low, 4) : -1, high: ok ? rd(ci.high, 4) : 1, nominal: false, discovery: false });
  }
  const q = benjaminiHochberg(lags.map((l) => l.p));
  lags.forEach((l, i) => {
    l.nominal = l.p < NOMINAL_LEVEL;
    l.discovery = q[i] < FDR_LEVEL;
    l.q = rd(q[i], 6);
    l.p = rd(l.p, 6);
  });
  return { lags, used };
}

export const lagScan: MethodDef<LagScanResultWithIntervals> = {
  version: "lag-scan-spearman-bh@2",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("lag_scan", raw, ["x", "y", "maxLag", "step", "from", "to"]);
    const unit = oneOf(p, "step", ["day", "hour"] as const, "day");
    step(unit === "hour" ? "Reading the hourly bins" : "Reading the day table");
    let x: string;
    let y: string;
    let maxLag: number;
    let xs: Float64Array;
    let ys: Float64Array;
    let a: number;
    let b: number;
    if (unit === "day") {
      x = d.need(str(p, "x", "sleep.asleep"), "x");
      y = d.need(str(p, "y", "log.fog"), "y");
      maxLag = int(p, "maxLag", 7, 0, 28);
      [a, b] = d.window(p);
      const sx = d.series(x);
      const sy = d.series(y);
      xs = new Float64Array(b - a + 1);
      ys = new Float64Array(b - a + 1);
      for (let day = a; day <= b; day++) {
        xs[day - a] = sx(day);
        ys[day - a] = sy(day);
      }
    } else {
      x = str(p, "x", "steps");
      y = str(p, "y", "hr");
      maxLag = int(p, "maxLag", 12, 0, 72);
      if (!d.hourly) throw engineError("not_found", "Hourly bins are not available here, so lags can only be scanned in days.");
      [a, b] = d.window(p, HOUR_DAYS);
      const start = dayStartUtc(d.zone, a);
      const end = dayStartUtc(d.zone, b + 1);
      const hx = d.hourly(x, start, end);
      const hy = d.hourly(y, start, end);
      if (!hx) throw engineError("invalid_query", `Unknown measure ${x} (parameter x).`);
      if (!hy) throw engineError("invalid_query", `Unknown measure ${y} (parameter y).`);
      xs = hx;
      ys = hy;
    }
    step("Correlating each lag");
    const { lags, used } = scanLags(xs, ys, maxLag);
    step("Correcting for the number of lags");
    const sig = lags.filter((l) => l.discovery).sort((u, v) => Math.abs(v.rho) - Math.abs(u.rho) || u.lag - v.lag);
    const best = sig.length ? { lag: sig[0].lag, rho: sig[0].rho, q: sig[0].q } : null;
    const extra = lags.filter((l) => l.nominal && !l.discovery).map((l) => l.lag);
    const result: LagScanResultWithIntervals = { x, y, lags, best, maturity: "association", step: unit, comparisons: lags.length, extra, status: best ? "exploratory" : "none" };
    const word = unit === "day" ? "day" : "hour";
    const lx = unit === "day" ? d.label(x) : x;
    const ly = unit === "day" ? lowerFirst(d.label(y)) : y;
    let summary = best
      ? `${upperFirstWord(lx)} was most strongly linked with ${ly} ${best.lag === 0 ? `in the same ${word}` : `${plural(best.lag, word)} later`} (Spearman ρ ${num(best.rho, 2)}, ${sig.length} of ${lags.length} lags clear the false-discovery threshold), an association rather than a proven cause, and exploratory until later weeks repeat it.`
      : `No lag from 0 to ${plural(maxLag, word)} linked ${lowerFirst(lx)} with ${ly} after correcting for the ${lags.length} lags tried (${isoDate(a)} to ${isoDate(b)}).`;
    if (extra.length) summary += ` ${extra.length === 1 ? "One more lag" : `${extra.length} more lags`} (${extra.join(", ")} ${word}${extra.length === 1 && extra[0] === 1 ? "" : "s"}) looked linked on ${extra.length === 1 ? "its" : "their"} own but not once all ${lags.length} comparisons are counted.`;
    return { result, summary, days: unit === "day" ? used : b - a + 1 };
  },
};

function upperFirstWord(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}
