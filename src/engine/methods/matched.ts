/**
 * matched_days (PLAN.md 19.5, A41): each exposed day is compared with the most similar unexposed
 * days. Matching is exact on weekday type (weekday or weekend; coarsened exact matching) and then
 * nearest-neighbour on a Gower distance over the covariates measured the day before the outcome
 * (so nothing the exposure could have changed is matched on) plus calendar distance ("date",
 * scaled by the window length, which keeps slow drifts out of the comparison). Each exposed day
 * takes up to CONTROLS_PER_DAY unexposed days within the caliper, each listed as a pair;
 * unexposed days may serve more than one exposed day. A pair needs at least half the covariates
 * present on both days. The effect is the mean of (treated − control) over pairs, with a
 * week-block bootstrap interval over the exposed days' weeks.
 */
import type { MatchedDaysResult } from "../../contracts/engine";
import { createRng, hash32 } from "../../util/random";
import { isoDate } from "../../util/tz";
import { checkParams, isWeekend, rd, stableJson, str, strList, type EngineData } from "../data";
import { formatDelta, lowerFirst } from "../format";
import { weekBlockBootstrap } from "../stats/bootstrap";
import { gowerDistance, gowerOverlap, robustRange, type GowerFeature } from "../stats/gower";
import type { MethodDef } from "./common";
import { exposureFor } from "./exposure";

export const CALIPER = 0.2;
/** Up to three comparison days per exposed day: the comparison's noise variance drops from 2σ² to 1.33σ² per exposed day. */
export const CONTROLS_PER_DAY = 3;
const DEFAULT_MATCH_ON = ["weekday", "date", "exercise.min", "sleep.asleep"];

function defaultOutcome(exposure: string): string {
  return exposure === "short_sleep" ? "log.fog" : "hrv.night";
}

function meanSd(xs: number[]): { m: number; v: number; n: number } {
  const f = xs.filter(Number.isFinite);
  const n = f.length;
  if (!n) return { m: NaN, v: NaN, n };
  const m = f.reduce((s, x) => s + x, 0) / n;
  const v = n > 1 ? f.reduce((s, x) => s + (x - m) * (x - m), 0) / (n - 1) : 0;
  return { m, v, n };
}

export const matchedDays: MethodDef<MatchedDaysResult> = {
  version: "matched-days-cem-gower@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("matched_days", raw, ["exposure", "outcome", "matchOn", "from", "to"]);
    step("Reading the day table");
    const exposureName = str(p, "exposure", "alcohol");
    const outcome = d.need(str(p, "outcome", defaultOutcome(exposureName)), "outcome");
    const matchOn = strList(p, "matchOn", DEFAULT_MATCH_ON.filter((c) => c === "weekday" || c === "date" || d.has(c)));
    const covs = matchOn.filter((c) => c !== "weekday" && c !== "date");
    for (const c of covs) d.need(c, "matchOn");
    const exact = matchOn.includes("weekday");
    const useDate = matchOn.includes("date");
    const [a, b] = d.window(p);
    const ex = exposureFor(d, exposureName, outcome, [a, b]);
    const y = d.series(outcome);

    step("Finding exposed days");
    const treated: number[] = [];
    const control: number[] = [];
    for (let day = a; day <= b; day++) {
      if (!Number.isFinite(y(day))) continue;
      const e = ex.at(day);
      if (e === null) continue;
      (e ? treated : control).push(day);
    }
    const cs = covs.map((c) => d.series(c));
    // covariates: the day before the outcome; then calendar position
    const vec = (day: number): number[] => {
      const v = cs.map((s) => s(day - 1));
      if (useDate) v.push(day);
      return v;
    };
    const pool = [...treated, ...control];
    const features: GowerFeature[] = covs.map((_, k) => ({ kind: "numeric", range: robustRange(pool.map((day) => cs[k](day - 1))) }));
    if (useDate) features.push({ kind: "numeric", range: Math.max(28, b - a + 1) });

    step("Matching each exposed day with a similar day");
    const controlVecs = control.map(vec);
    const pairs: MatchedDaysResult["pairs"] = [];
    const matchedControls: number[] = [];
    const matchedTreated: number[] = [];
    for (const t of treated) {
      const tv = vec(t);
      const cands: { c: number; dist: number }[] = [];
      for (let k = 0; k < control.length; k++) {
        const c = control[k];
        if (exact && isWeekend(c) !== isWeekend(t)) continue;
        let dist = 0;
        if (features.length) {
          if (gowerOverlap(tv, controlVecs[k], features) < 0.5) continue;
          dist = gowerDistance(tv, controlVecs[k], features);
        }
        if (Number.isFinite(dist) && dist <= CALIPER) cands.push({ c, dist });
      }
      cands.sort((u, v) => u.dist - v.dist || Math.abs(u.c - t) - Math.abs(v.c - t) || u.c - v.c);
      for (const { c, dist } of cands.slice(0, CONTROLS_PER_DAY)) {
        pairs.push({ treated: isoDate(t), control: isoDate(c), distance: rd(dist, 4), outcomeTreated: rd(y(t), 3), outcomeControl: rd(y(c), 3) });
        matchedTreated.push(t);
        matchedControls.push(c);
      }
    }

    step("Estimating the difference");
    const diffs = matchedTreated.map((t, i) => y(t) - y(matchedControls[i]));
    const rng = createRng(hash32(`matched_days|${stableJson(p)}|${exposureName}|${outcome}|${a}|${b}`));
    const boot = weekBlockBootstrap(matchedTreated, (items) => (items.length ? items.reduce((s, i) => s + diffs[i], 0) / items.length : NaN), rng, { B: 1000 });
    const balance: MatchedDaysResult["balance"] = [];
    const covValue = (c: string, day: number) => (c === "weekday" ? (isWeekend(day) ? 1 : 0) : d.series(c)(day - 1));
    for (const c of matchOn.filter((m) => m !== "date")) {
      const tAll = meanSd(treated.map((day) => covValue(c, day)));
      const cAll = meanSd(control.map((day) => covValue(c, day)));
      const tM = meanSd(matchedTreated.map((day) => covValue(c, day)));
      const cM = meanSd(matchedControls.map((day) => covValue(c, day)));
      const pooled = Math.sqrt(((Number.isFinite(tAll.v) ? tAll.v : 0) + (Number.isFinite(cAll.v) ? cAll.v : 0)) / 2) || 1;
      balance.push({
        covariate: c,
        treatedMean: rd(tM.m, 3),
        controlMean: rd(cM.m, 3),
        smdBefore: rd((tAll.m - cAll.m) / pooled, 3),
        smdAfter: rd((tM.m - cM.m) / pooled, 3),
      });
    }
    const unit = d.unit(outcome);
    const result: MatchedDaysResult = {
      exposure: exposureName,
      exposureRule: ex.rule,
      outcome,
      unit,
      treatedDays: treated.length,
      controlDays: control.length,
      pairs,
      balance,
      effect: {
        estimate: pairs.length ? rd(boot.estimate, 3) : 0,
        low: pairs.length ? rd(boot.low, 3) : NaN,
        high: pairs.length ? rd(boot.high, 3) : NaN,
        level: 0.95,
        unit,
      },
      maturity: "association",
    };
    const lo = lowerFirst(d.label(outcome));
    const unmatched = treated.length - new Set(matchedTreated).size;
    const fd = (v: number) => formatDelta(outcome, unit, v);
    const summary = pairs.length
      ? `Across ${pairs.length} matched pairs (${treated.length - unmatched} exposed days, each with up to ${CONTROLS_PER_DAY} similar days), ${lo} after ${ex.rule} differed by ${fd(boot.estimate)} on average (95% interval ${fd(boot.low)} to ${fd(boot.high)})` +
        `${unmatched ? `; ${unmatched} exposed day${unmatched === 1 ? " had" : "s had"} no close match` : ""}, an association rather than a proven cause.`
      : treated.length
        ? `None of the ${treated.length} days after ${ex.rule} had a close enough unexposed day to compare ${lo} with.`
        : `No days after ${ex.rule} with a recorded ${lo} were found between ${isoDate(a)} and ${isoDate(b)}.`;
    return { result, summary, days: new Set([...matchedTreated, ...matchedControls]).size };
  },
};
