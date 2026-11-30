/**
 * lag_scan (PLAN.md 19.6, A10): Spearman's ρ between the driver on day d and the outcome on day
 * d + lag for every lag from 0 to maxLag. Each p-value uses an effective sample size for two
 * autocorrelated series (n_eff = n(1 − r_x r_y)/(1 + r_x r_y) from the lag-1 autocorrelations of
 * their ranks), and the lags form one family for Benjamini–Hochberg. The best lag is the
 * strongest one that clears q < 0.05.
 */
import type { LagScanResult } from "../../contracts/engine";
import { ranks } from "../../util/num";
import { isoDate } from "../../util/tz";
import { checkParams, int, rd, str, type EngineData } from "../data";
import { lowerFirst, num } from "../format";
import { correlationInterval, correlationP, effectiveN, spearman } from "../stats/correlation";
import { benjaminiHochberg } from "../stats/multiplicity";
import { lag1 } from "../stats/robust";
import type { MethodDef } from "./common";

export const FDR_LEVEL = 0.05;
const MIN_PAIRS = 8;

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
}

export interface LagScanResultWithIntervals extends LagScanResult {
  lags: LagEntryWithInterval[];
}

export const lagScan: MethodDef<LagScanResultWithIntervals> = {
  version: "lag-scan-spearman-bh@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("lag_scan", raw, ["x", "y", "maxLag", "from", "to"]);
    step("Reading the day table");
    const x = d.need(str(p, "x", "sleep.asleep"), "x");
    const y = d.need(str(p, "y", "log.fog"), "y");
    const maxLag = int(p, "maxLag", 7, 0, 28);
    const [a, b] = d.window(p);
    const sx = d.series(x);
    const sy = d.series(y);
    const xs = new Float64Array(b - a + 1);
    const ys = new Float64Array(b - a + 1);
    for (let day = a; day <= b; day++) {
      xs[day - a] = sx(day);
      ys[day - a] = sy(day);
    }
    const rx = lag1(ranks(xs));
    const ry = lag1(ranks(ys));
    step("Correlating each lag");
    const lags: LagEntryWithInterval[] = [];
    let used = 0;
    for (let lag = 0; lag <= maxLag; lag++) {
      const px: number[] = [];
      const py: number[] = [];
      for (let day = a; day + lag <= b; day++) {
        const u = xs[day - a];
        const v = ys[day + lag - a];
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
      lags.push({ lag, rho: ok ? rd(r, 4) : 0, p: ok ? correlationP(r, nEff) : 1, q: 1, n, nEff: rd(nEff, 1), low: ok ? rd(ci.low, 4) : -1, high: ok ? rd(ci.high, 4) : 1 });
    }
    step("Correcting for the number of lags");
    const q = benjaminiHochberg(lags.map((l) => l.p));
    lags.forEach((l, i) => {
      l.q = rd(q[i], 6);
      l.p = rd(l.p, 6);
    });
    const sig = lags.filter((l) => l.q < FDR_LEVEL).sort((u, v) => Math.abs(v.rho) - Math.abs(u.rho) || u.lag - v.lag);
    const best = sig.length ? { lag: sig[0].lag, rho: sig[0].rho, q: sig[0].q } : null;
    const result: LagScanResultWithIntervals = { x, y, lags, best, maturity: "association" };
    const lx = d.label(x);
    const ly = lowerFirst(d.label(y));
    const summary = best
      ? `${lx} was most strongly linked with ${ly} ${best.lag === 0 ? "on the same day" : `${best.lag} day${best.lag === 1 ? "" : "s"} later`} (Spearman ρ ${num(best.rho, 2)}, ${sig.length} of ${lags.length} lags clear the false-discovery threshold), an association rather than a proven cause.`
      : `No lag from 0 to ${maxLag} days linked ${lowerFirst(lx)} with ${ly} after correcting for the ${lags.length} lags tried (${isoDate(a)} to ${isoDate(b)}).`;
    return { result, summary, days: used };
  },
};
