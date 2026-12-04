/**
 * competing_explanations (PLAN.md 24.2, A78): candidate explanations of a change in a metric
 * between two windows, side by side, each with how much of the change it accounts for and its
 * uncertainty (NOTES.md N31, N32).
 *
 * Each candidate driver (an exposure such as alcohol the evening before, a short night or a log
 * tag, or a measure such as steps) gets an effect on the metric from a within-week regression
 * over a reference window: every value is taken against its own week's mean, so slow drifts,
 * level shifts and anything else that moves whole weeks (including whatever moved the metric
 * itself) cannot be mistaken for a driver's effect; the drivers are fitted together, with weekday
 * or weekend, so two drivers that changed together are not both credited with the same part. A
 * driver's contribution is its effect times how much it changed between the windows (the share
 * of days exposed, or the measure's average). The change splits exactly into the contributions,
 * the part from a changed share of weekend days, and what is left unexplained. Intervals resample
 * whole weeks (bootstrap-t with weeks − 1 degrees of freedom); contributions are one family for
 * Benjamini–Hochberg. Beside each exposure, the matched-days estimate (matched_days on the
 * reference window) and the contribution it implies give a second, independent view, and
 * decompose_change on the same windows says where in the week the change happened.
 */
import type { CompetingExplanation, CompetingExplanationsResult, Interval } from "../../contracts/engine";
import { createRng, hash32 } from "../../util/random";
import { isoDate, weekStartOf } from "../../util/tz";
import { checkParams, engineError, isNightly, isWeekend, optDay, range, rd, stableJson, str, strList, type EngineData } from "../data";
import { logKeyWords } from "../frame";
import { formatAmount, formatDelta, formatValue, lowerFirst, plural, upperFirst } from "../format";
import { benjaminiHochberg } from "../stats/multiplicity";
import { solveSpd } from "../stats/regression";
import { drawWeeks, weekT } from "../stats/weekt";
import type { MethodDef } from "./common";
import { decomposeChange } from "./decompose";
import { exposureFor } from "./exposure";
import { matchedDays } from "./matched";
import { slopeStep } from "./withinbetween";

const B = 1000;
const MAX_CANDIDATES = 8;
/** A candidate must be known on at least this share of the reference days with the metric. */
const MIN_KNOWN = 0.5;
const DEFAULT_CANDIDATES = ["alcohol", "short_sleep", "workout.count", "steps"];
const ALPHA = 0.05;
const REFERENCE_DAYS = 180;

interface Driver {
  name: string;
  label: string;
  rule: string;
  kind: "exposure" | "measure";
  /** 0 or 1 for an exposure, the value for a measure, NaN when unknown, for the metric on `day`. */
  value(day: number): number;
}

function driverFor(d: EngineData, name: string, metric: string, ref: [number, number]): Driver {
  if (name === "alcohol" || name === "short_sleep" || (name.startsWith("log.") && d.has(name) && d.unit(name) === "count")) {
    const ex = exposureFor(d, name, metric, ref);
    const before = ex.exposureDay(0) < 0 ? (name === "alcohol" ? " the evening before" : " the day before") : "";
    const label = name === "alcohol" ? "Alcohol the evening before" : name === "short_sleep" ? `Short night${isNightly(metric) ? " before" : ""}` : `${logKeyWords(name.slice(4))} logged${before}`;
    return {
      name,
      label,
      rule: ex.rule,
      kind: "exposure",
      value: (day) => {
        const e = ex.at(day);
        return e === null ? NaN : e ? 1 : 0;
      },
    };
  }
  d.need(name, "candidates");
  const off = isNightly(metric) && !isNightly(name) ? 1 : 0;
  const s = d.series(name);
  const label = `${d.label(name)}${off ? " the day before" : ""}`;
  return { name, label, rule: lowerFirst(label), kind: "measure", value: (day) => s(day - off) };
}

/** Within-week cross-products of [drivers…, weekend, metric] for each week with at least 2 complete days. */
function weekMatrices(rows: { day: number; z: number[] }[]): number[][][] {
  const byWeek = new Map<number, number[][]>();
  for (const r of rows) {
    const w = weekStartOf(r.day);
    let l = byWeek.get(w);
    if (!l) byWeek.set(w, (l = []));
    l.push(r.z);
  }
  const out: number[][][] = [];
  for (const zs of byWeek.values()) {
    if (zs.length < 2) continue;
    const P = zs[0].length;
    const m = new Array<number>(P).fill(0);
    for (const z of zs) for (let k = 0; k < P; k++) m[k] += z[k] / zs.length;
    const C = Array.from({ length: P }, () => new Array<number>(P).fill(0));
    for (const z of zs) {
      for (let i = 0; i < P; i++) {
        const di = z[i] - m[i];
        if (di === 0) continue;
        for (let j = 0; j < P; j++) C[i][j] += di * (z[j] - m[j]);
      }
    }
    out.push(C);
  }
  return out;
}

/** Least squares on summed within-week cross-products: the last column is the response, `keep` the regressors used. */
function solveWithin(mats: number[][][], mult: Float64Array | null, keep: number[], P: number): number[] | null {
  const q = keep.length;
  const A = Array.from({ length: q }, () => new Array<number>(q).fill(0));
  const bv = new Array<number>(q).fill(0);
  for (let w = 0; w < mats.length; w++) {
    const m = mult ? mult[w] : 1;
    if (!m) continue;
    const C = mats[w];
    for (let i = 0; i < q; i++) {
      bv[i] += m * C[keep[i]][P - 1];
      for (let j = 0; j < q; j++) A[i][j] += m * C[keep[i]][keep[j]];
    }
  }
  let x = solveSpd(A, bv);
  if (!x) {
    const ridge = 1e-9 * Math.max(1e-12, ...A.map((r, i) => r[i]));
    x = solveSpd(
      A.map((r, i) => r.map((v, j) => (i === j ? v + ridge : v))),
      bv,
    );
  }
  return x;
}

const interval = (t: { estimate: number; low: number; high: number }, digits = 3): Interval => ({ estimate: rd(t.estimate, digits), low: rd(t.low, digits), high: rd(t.high, digits), level: 0.95 });

export const competingExplanations: MethodDef<CompetingExplanationsResult> = {
  version: "competing-explanations-within-week@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("competing_explanations", raw, ["metric", "before", "after", "candidates", "from", "to"]);
    step("Reading the day table");
    const metric = d.need(str(p, "metric", "hr.resting"), "metric");
    const lastMonday = weekStartOf(d.lastDay + 1) - 7;
    const [aa, ab] = p.after !== undefined ? range(p.after, "after") : [lastMonday, lastMonday + 6];
    const [ba, bb] = p.before !== undefined ? range(p.before, "before") : [aa - 28, aa - 1];
    const refTo = optDay(p, "to") ?? ab;
    const refFrom = optDay(p, "from") ?? Math.min(ba, ab - REFERENCE_DAYS + 1);
    if (refFrom > refTo) throw engineError("invalid_query", `The reference window is empty: from ${isoDate(refFrom)} is after to ${isoDate(refTo)}.`);
    const r0 = Math.max(refFrom, d.firstDay);
    const r1 = Math.min(refTo, d.lastDay);
    if (r0 > r1) throw engineError("not_found", `No data in the reference window ${isoDate(refFrom)} to ${isoDate(refTo)}; the data run from ${isoDate(d.firstDay)} to ${isoDate(d.lastDay)}.`);
    const explicit = p.candidates !== undefined;
    const names = strList(p, "candidates", DEFAULT_CANDIDATES).filter((c) => explicit || (c === "alcohol" ? d.has("log.alcohol") : c === "short_sleep" ? d.has("sleep.asleep") : d.has(c) && c !== metric));
    if (names.length > MAX_CANDIDATES) throw engineError("invalid_query", `Parameter candidates takes at most ${MAX_CANDIDATES} candidates.`);
    for (const c of names) if (c === metric) throw engineError("invalid_query", `The candidate ${c} is the metric itself.`);
    let drivers = names.map((c) => driverFor(d, c, metric, [r0, r1]));
    const y = d.series(metric);
    const unit = d.unit(metric);
    const label = d.label(metric);
    const lm = lowerFirst(label);

    step("Estimating each candidate's effect within weeks");
    const skipped: CompetingExplanationsResult["skipped"] = [];
    let withY = 0;
    for (let day = r0; day <= r1; day++) if (Number.isFinite(y(day))) withY++;
    if (!withY) throw engineError("not_found", `No ${lm} values between ${isoDate(r0)} and ${isoDate(r1)}.`);
    drivers = drivers.filter((dr) => {
      let known = 0;
      for (let day = r0; day <= r1; day++) if (Number.isFinite(y(day)) && Number.isFinite(dr.value(day))) known++;
      if (known >= MIN_KNOWN * withY) return true;
      skipped.push({ driver: dr.name, why: `It was known on only ${known} of the ${withY} days with ${lm}, too few to compare.` });
      return false;
    });
    const rowsFor = (a: number, b: number, ds: Driver[]) => {
      const rows: { day: number; z: number[] }[] = [];
      for (let day = a; day <= b; day++) {
        const v = y(day);
        if (!Number.isFinite(v)) continue;
        const xs = ds.map((dr) => dr.value(day));
        if (xs.some((x) => !Number.isFinite(x))) continue;
        rows.push({ day, z: [...xs, isWeekend(day) ? 1 : 0, v] });
      }
      return rows;
    };
    // Drop candidates that never vary within a week (their effect cannot be told from week-to-week change), until all can be estimated.
    let ref = rowsFor(r0, r1, drivers);
    let mats = weekMatrices(ref);
    for (;;) {
      const P = drivers.length + 2;
      const scale = (k: number) => {
        let s = 0;
        for (const C of mats) s += C[k][k];
        return s;
      };
      const flat = drivers.findIndex((_, k) => !(scale(k) > 1e-9 * Math.max(1, ref.length)));
      if (flat < 0 || P === 2) break;
      skipped.push({ driver: drivers[flat].name, why: "It never changed within a week here, so its effect cannot be told apart from other week-to-week changes." });
      drivers = drivers.filter((_, k) => k !== flat);
      ref = rowsFor(r0, r1, drivers);
      mats = weekMatrices(ref);
    }
    const G = mats.length;
    if (G < 3) throw engineError("not_found", `Only ${plural(G, "week")} between ${isoDate(r0)} and ${isoDate(r1)} have two or more days with ${lm} and every candidate; the effects need at least 3.`);
    const m = drivers.length;
    const P = m + 2;
    let weekendVaries = 0;
    for (const C of mats) weekendVaries += C[m][m];
    const keep = [...drivers.map((_, k) => k), ...(weekendVaries > 0 ? [m] : [])];
    const beta = solveWithin(mats, null, keep, P);
    if (!beta) throw engineError("not_found", "The candidates move too closely together to separate their effects.");
    const coef = (bv: number[], k: number) => {
      const i = keep.indexOf(k);
      return i < 0 ? 0 : bv[i];
    };

    step("Measuring how much each candidate changed between the windows");
    const rb = rowsFor(ba, bb, drivers);
    const ra = rowsFor(aa, ab, drivers);
    if (!rb.length || !ra.length) throw engineError("not_found", `A window has no days with ${lm} and every candidate known (${rb.length} before, ${ra.length} after).`);
    const means = (rows: { z: number[] }[]) => Array.from({ length: P }, (_, k) => rows.reduce((s, r) => s + r.z[k], 0) / rows.length);
    const before = means(rb);
    const after = means(ra);
    const delta = before.map((v, k) => after[k] - v);
    const total = delta[P - 1];

    step("Resampling whole weeks");
    const rng = createRng(hash32(`competing_explanations|${stableJson(p)}|${metric}|${drivers.map((x) => x.name).join(",")}|${r0}|${r1}`));
    const mult = new Float64Array(G);
    const betaR = Array.from({ length: P - 1 }, () => new Float64Array(B));
    for (let r = 0; r < B; r++) {
      const bv = solveWithin(mats, drawWeeks(G, rng, mult), keep, P);
      for (let k = 0; k < P - 1; k++) betaR[k][r] = bv ? coef(bv, k) : NaN;
    }
    const contribR = (k: number) => betaR[k].map((b) => b * delta[k]);
    const effT = drivers.map((_, k) => weekT(coef(beta, k), betaR[k], G));
    const conT = drivers.map((_, k) => weekT(coef(beta, k) * delta[k], contribR(k), G));
    const mixT = weekT(coef(beta, m) * delta[m], contribR(m), G);
    const unexR = new Float64Array(B);
    for (let r = 0; r < B; r++) {
      let s = total;
      for (let k = 0; k < P - 1; k++) s -= betaR[k][r] * delta[k];
      unexR[r] = s;
    }
    let unexplainedRaw = total;
    for (let k = 0; k < P - 1; k++) unexplainedRaw -= coef(beta, k) * delta[k];
    const unexT = weekT(unexplainedRaw, unexR, G);
    const q = benjaminiHochberg(conT.map((t) => t.p));

    step("Checking each exposure with matched days");
    const fd = (v: number) => formatDelta(metric, unit, v);
    const fa = (v: number) => formatAmount(metric, unit, v);
    const ci = (t: { low: number; high: number }) => `95% interval ${fd(t.low)} to ${fd(t.high)}`;
    const pct = (x: number) => `${Math.round(100 * x)}%`;
    const explanations: CompetingExplanation[] = drivers.map((dr, k) => {
      const effect = interval(effT[k], 4);
      const contribution = { ...interval(conT[k]), p: rd(conT[k].p, 6), q: rd(q[k], 6) };
      const clear = q[k] < ALPHA && contribution.estimate !== 0;
      const role: CompetingExplanation["role"] = !clear ? "unclear" : contribution.estimate * total > 0 ? "accounts" : "offsets";
      let matched: CompetingExplanation["matched"] = null;
      if (dr.kind === "exposure") {
        try {
          const mr = matchedDays.run(d, { exposure: dr.name, outcome: metric, from: isoDate(r0), to: isoDate(r1) }, () => undefined).result;
          if (mr.pairs.length && Number.isFinite(mr.effect.low) && Number.isFinite(mr.effect.high)) {
            const lo = mr.effect.low * delta[k];
            const hi = mr.effect.high * delta[k];
            matched = {
              effect: { estimate: mr.effect.estimate, low: mr.effect.low, high: mr.effect.high, level: 0.95 },
              contribution: { estimate: rd(mr.effect.estimate * delta[k], 3), low: rd(Math.min(lo, hi), 3), high: rd(Math.max(lo, hi), 3), level: 0.95 },
              pairs: mr.pairs.length,
              exposedDays: new Set(mr.pairs.map((x) => x.treated)).size,
            };
          }
        } catch {
          matched = null;
        }
      }
      const exposed = dr.kind === "exposure" ? ref.reduce((s, r) => s + r.z[k], 0) : null;
      const part =
        delta[k] === 0
          ? "but it did not change between the windows, so it accounts for none of the change"
          : role === "accounts"
            ? `so it accounts for ${fd(contribution.estimate)} of the ${fd(total)} change (${ci(contribution)})`
            : role === "offsets"
              ? `so it worked against the change by ${fa(contribution.estimate)} (${ci(contribution)})`
              : conT[k].p < ALPHA
                ? `so its part in the change, ${fd(contribution.estimate)} (${ci(contribution)}), is not clear once the ${plural(drivers.length, "candidate")} tried are allowed for`
                : `so its part in the change, ${fd(contribution.estimate)} (${ci(contribution)}), is not clear`;
      let summary: string;
      if (dr.kind === "exposure") {
        summary = `${dr.label}: ${pct(before[k])} of days before and ${pct(after[k])} after; on such days ${lm} was ${fd(effect.estimate)} against other days of the same week (${ci(effect)}), ${part}.`;
      } else {
        const st = slopeStep(d, dr.name, ref.map((r) => r.z[k]));
        const fx = (v: number) => formatValue(dr.name, d.unit(dr.name), v);
        summary = `${dr.label} averaged ${fx(before[k])} before and ${fx(after[k])} after; each ${st.words} went with ${fd(effect.estimate * st.size)} in ${lm} within a week (95% interval ${fd(effect.low * st.size)} to ${fd(effect.high * st.size)}), ${part}.`;
      }
      return {
        id: `driver:${dr.name}`,
        driver: dr.name,
        label: dr.label,
        rule: dr.rule,
        kind: dr.kind,
        before: rd(before[k], 4),
        after: rd(after[k], 4),
        change: rd(delta[k], 4),
        days: ref.length,
        exposedDays: exposed,
        effect,
        contribution,
        share: rd(total !== 0 ? contribution.estimate / rd(total, 3) : 0, 3),
        role,
        matched,
        summary: upperFirst(summary),
      };
    });
    explanations.sort((x, z) => Math.abs(z.contribution.estimate) - Math.abs(x.contribution.estimate) || x.driver.localeCompare(z.driver));

    step("Splitting the change by day type");
    let decomposition: CompetingExplanationsResult["decomposition"] = null;
    try {
      const dc = decomposeChange.run(d, { metric, before: { from: isoDate(ba), to: isoDate(bb) }, after: { from: isoDate(aa), to: isoDate(ab) } }, () => undefined).result;
      decomposition = { total: dc.total, parts: dc.parts.map((x) => ({ id: `part:${x.factor}`, ...x })), residual: dc.residual, maturity: dc.maturity };
    } catch {
      decomposition = null;
    }

    // The rounded parts add up to the rounded total exactly; the remainder takes the rounding.
    const totalR = rd(total, 3);
    const weekdayMix = interval(mixT);
    const unexplained = interval(unexT);
    unexplained.estimate = rd(totalR - explanations.reduce((s, e) => s + e.contribution.estimate, 0) - weekdayMix.estimate, 3);
    const result: CompetingExplanationsResult = {
      metric,
      label,
      unit,
      before: { from: isoDate(ba), to: isoDate(bb), value: rd(before[P - 1], 3), days: rb.length },
      after: { from: isoDate(aa), to: isoDate(ab), value: rd(after[P - 1], 3), days: ra.length },
      total: totalR,
      reference: { from: isoDate(r0), to: isoDate(r1), days: ref.length, weeks: G },
      explanations,
      weekdayMix,
      unexplained,
      decomposition,
      skipped,
      maturity: "association",
    };
    const fv = (v: number) => formatValue(metric, unit, v);
    const accounts = explanations.filter((e) => e.role === "accounts");
    const offsets = explanations.filter((e) => e.role === "offsets");
    const named = accounts.length
      ? joinWords(accounts.map((e) => `${lowerFirst(e.label)} accounts for ${fd(e.contribution.estimate)} (${ci(e.contribution)})`))
      : explanations.length
        ? `none of the ${plural(explanations.length, "candidate")} clearly accounts for it`
        : "no candidate could be compared";
    const against = offsets.length ? `, ${joinWords(offsets.map((e) => lowerFirst(e.label)))} worked against it` : "";
    const summary =
      `${label} averaged ${fv(result.after.value)} from ${result.after.from} to ${result.after.to} against ${fv(result.before.value)} from ${result.before.from} to ${result.before.to} (${fd(totalR)}); ` +
      `${named}${against}, and ${fd(unexplained.estimate)} is not accounted for by the candidates (${ci(unexplained)}). These are associations, not proven causes.`;
    return { result, summary: upperFirst(summary), days: ref.length };
  },
};

function joinWords(xs: string[]): string {
  return xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}
