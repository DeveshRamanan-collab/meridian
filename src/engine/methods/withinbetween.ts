/**
 * within_between (PLAN.md 19.7, A45): the hybrid within/between model with week-mean centring.
 * The within slope regresses each day's deviation of y from its week's mean on the same for x;
 * the between slope regresses weekly means of y on weekly means of x. Both intervals come from
 * one week-block bootstrap (weeks resampled together, widened for few weeks). Weeks with fewer
 * than 3 paired days are left out. Opposite signs whose intervals both exclude 0 are a reversal.
 */
import type { WithinBetweenResult } from "../../contracts/engine";
import { median } from "../../util/num";
import { createRng, hash32 } from "../../util/random";
import { isoDate, weekStartOf } from "../../util/tz";
import { checkParams, engineError, rd, stableJson, str, type EngineData } from "../data";
import { formatDelta, lowerFirst } from "../format";
import { fewBlocksFactor, percentileInterval } from "../stats/bootstrap";
import type { MethodDef } from "./common";

const MIN_DAYS_PER_WEEK = 3;
const B = 1000;

interface Week {
  xs: number[];
  ys: number[];
  mx: number;
  my: number;
}

function slopes(weeks: Week[], pick: number[]): { within: number; between: number } {
  let wxy = 0;
  let wxx = 0;
  let mx = 0;
  let my = 0;
  for (const k of pick) {
    mx += weeks[k].mx;
    my += weeks[k].my;
  }
  mx /= pick.length;
  my /= pick.length;
  let bxy = 0;
  let bxx = 0;
  for (const k of pick) {
    const w = weeks[k];
    for (let i = 0; i < w.xs.length; i++) {
      const dx = w.xs[i] - w.mx;
      wxy += dx * (w.ys[i] - w.my);
      wxx += dx * dx;
    }
    bxy += (w.mx - mx) * (w.my - my);
    bxx += (w.mx - mx) * (w.mx - mx);
  }
  return { within: wxx > 0 ? wxy / wxx : NaN, between: bxx > 0 ? bxy / bxx : NaN };
}

/** A readable step of x for slopes: an hour of minutes, 1,000 of a large count, else one unit. */
export function slopeStep(d: EngineData, x: string, xs: number[]): { size: number; words: string } {
  const unit = d.unit(x);
  const label = lowerFirst(d.label(x));
  if (unit === "min") return { size: 60, words: `extra hour of ${label}` };
  if (unit === "clock") return { size: 60, words: `hour later ${label}` };
  if (Math.abs(median(xs)) >= 2000) return { size: 1000, words: `extra 1,000 ${label}` };
  if (unit === "none" && Math.abs(median(xs)) <= 1) return { size: 0.1, words: `extra 0.1 of ${label}` };
  return { size: 1, words: `extra unit of ${label}` };
}

export const withinBetween: MethodDef<WithinBetweenResult> = {
  version: "within-between-week@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("within_between", raw, ["x", "y", "from", "to"]);
    step("Reading the day table");
    const x = d.need(str(p, "x", "sleep.asleep"), "x");
    const y = d.need(str(p, "y", "log.fog"), "y");
    const [a, b] = d.window(p);
    const sx = d.series(x);
    const sy = d.series(y);
    step("Grouping days into weeks");
    const byWeek = new Map<number, { xs: number[]; ys: number[] }>();
    for (let day = a; day <= b; day++) {
      const u = sx(day);
      const v = sy(day);
      if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
      const w = weekStartOf(day);
      let e = byWeek.get(w);
      if (!e) byWeek.set(w, (e = { xs: [], ys: [] }));
      e.xs.push(u);
      e.ys.push(v);
    }
    const weeks: Week[] = [];
    for (const e of byWeek.values()) {
      if (e.xs.length < MIN_DAYS_PER_WEEK) continue;
      const mx = e.xs.reduce((s, v) => s + v, 0) / e.xs.length;
      const my = e.ys.reduce((s, v) => s + v, 0) / e.ys.length;
      weeks.push({ xs: e.xs, ys: e.ys, mx, my });
    }
    const days = weeks.reduce((s, w) => s + w.xs.length, 0);
    if (weeks.length < 4) throw engineError("not_found", `Only ${weeks.length} weeks between ${isoDate(a)} and ${isoDate(b)} have at least ${MIN_DAYS_PER_WEEK} days with both values; within and between slopes need at least 4.`);
    step("Fitting within-week and between-week slopes");
    const all = weeks.map((_, i) => i);
    const est = slopes(weeks, all);
    const rng = createRng(hash32(`within_between|${stableJson(p)}|${x}|${y}|${a}|${b}`));
    const wr: number[] = [];
    const br: number[] = [];
    const pick = new Array<number>(weeks.length);
    for (let r = 0; r < B; r++) {
      for (let k = 0; k < weeks.length; k++) pick[k] = rng.int(weeks.length);
      const s = slopes(weeks, pick);
      if (Number.isFinite(s.within)) wr.push(s.within);
      if (Number.isFinite(s.between)) br.push(s.between);
    }
    const f = fewBlocksFactor(weeks.length);
    const interval = (e: number, reps: number[]) => {
      const pi = percentileInterval(Float64Array.from(reps).sort());
      if (!Number.isFinite(e) || !Number.isFinite(pi.low)) return { estimate: Number.isFinite(e) ? rd(e, 6) : 0, low: NaN, high: NaN, level: 0.95 };
      return { estimate: rd(e, 6), low: rd(e - Math.max(0, e - pi.low) * f, 6), high: rd(e + Math.max(0, pi.high - e) * f, 6), level: 0.95 };
    };
    const within = interval(est.within, wr);
    const between = interval(est.between, br);
    const result: WithinBetweenResult = { x, y, within, between, days, weeks: weeks.length, maturity: "association" };
    const stepX = slopeStep(d, x, weeks.flatMap((w) => w.xs));
    const uy = d.unit(y);
    const dy = (s: number) => formatDelta(y, uy, s * stepX.size);
    const ly = lowerFirst(d.label(y));
    const clear = (i: { low: number; high: number }) => i.low > 0 || i.high < 0;
    const reversal = Math.sign(within.estimate) !== Math.sign(between.estimate) && clear(within) && clear(between);
    const summary =
      `Within a week, each ${stepX.words} went with ${dy(est.within)} in ${ly}; between weeks, each ${stepX.words} in the weekly average went with ${dy(est.between)}` +
      `${reversal ? ", so the two levels point in opposite directions" : ""} (${weeks.length} weeks, ${days} days).`;
    return { result, summary, days };
  },
};
