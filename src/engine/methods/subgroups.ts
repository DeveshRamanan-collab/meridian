/**
 * subgroups (PLAN.md 19.7, A46): the interaction explorer. The difference in an outcome between
 * exposed and unexposed days (the exposure and its timing as in matched_days), overall and
 * within two subgroups of days for each split: weekday or weekend (by the outcome's date), or a
 * day-table column read on the exposure's day (a log tag: logged or not; a measure: above a cut,
 * by default its median). Each subgroup shows its counts, its means and its difference with an
 * interval; each split has an explicit interaction, the second subgroup's difference minus the
 * first's (NOTES.md N27).
 *
 * Subgroups shrink fast: a subgroup with fewer than 5 exposed or 5 unexposed days, or days from
 * fewer than 3 weeks on either side, is thin; it is shown with its counts and a note, and its
 * split is not tested (N28). Every interval resamples whole weeks (all splits from the same
 * replicates, so the two subgroups' estimates keep their dependence) and is a bootstrap-t
 * interval with weeks − 1 degrees of freedom. Subgroup differences and interactions each form
 * one family for Benjamini–Hochberg; an interaction found among several splits is exploratory
 * (N29). Associations only.
 */
import type { SubgroupGroup, SubgroupSplit, SubgroupsResult } from "../../contracts/engine";
import { median } from "../../util/num";
import { createRng, hash32 } from "../../util/random";
import { isoDate, weekStartOf } from "../../util/tz";
import { checkParams, engineError, isNightly, isWeekend, rd, stableJson, str, type EngineData } from "../data";
import { logKeyWords } from "../frame";
import { formatDelta, formatValue, lowerFirst, plural, upperFirst } from "../format";
import { benjaminiHochberg } from "../stats/multiplicity";
import { drawWeeks, weekT } from "../stats/weekt";
import type { MethodDef } from "./common";
import { exposureFor } from "./exposure";

const B = 1000;
/** A subgroup needs this many exposed and unexposed days… */
export const THIN_DAYS = 5;
/** …from this many distinct weeks on each side, or it is thin. */
export const THIN_WEEKS = 3;
const MAX_SPLITS = 6;
const DEFAULT_BY = ["weekday", "workout.count"];
/** False-discovery level for `detected`. */
const ALPHA = 0.05;

interface SplitDef {
  by: string;
  rule: string;
  cut: number | null;
  labels: [string, string];
  /** 0 or 1 for the subgroup of the outcome on `day`, −1 when it cannot be judged. */
  group(day: number): number;
}

function defaultOutcome(exposure: string): string {
  return exposure === "short_sleep" ? "log.fog" : "hrv.night";
}

/** The column an exposure reads, so a split cannot be the exposure itself. */
function exposureColumn(name: string): string {
  return name === "alcohol" ? "log.alcohol" : name === "short_sleep" ? "sleep.asleep" : name;
}

function byList(d: EngineData, v: unknown): string[] {
  if (v === undefined) return DEFAULT_BY.filter((b) => b === "weekday" || d.has(b));
  const list = typeof v === "string" && v ? [v] : Array.isArray(v) && v.every((x) => typeof x === "string" && x) ? [...new Set(v as string[])] : null;
  if (!list || !list.length || list.length > MAX_SPLITS) throw engineError("invalid_query", `Parameter by must be "weekday" or a day-table column, or a list of 1 to ${MAX_SPLITS} of them.`);
  for (const b of list) if (b !== "weekday") d.need(b, "by");
  return list;
}

/**
 * The default cut of a measure split: 0 for a count that is sometimes 0 and sometimes not (with
 * or without workouts); otherwise the median, moved down to the next lower value when nothing
 * lies above it (many days tied at the top), so neither group is empty by construction.
 */
export function defaultCut(values: number[], count: boolean): number {
  if (!values.length) return NaN;
  if (count && values.some((v) => v === 0) && values.some((v) => v > 0) && values.every((v) => v >= 0)) return 0;
  const med = median(values);
  if (values.some((v) => v > med)) return med;
  let below = -Infinity;
  for (const v of values) if (v < med && v > below) below = v;
  return Number.isFinite(below) ? below : med;
}

export const subgroups: MethodDef<SubgroupsResult> = {
  version: "subgroups-week-t@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("subgroups", raw, ["exposure", "outcome", "by", "cut", "from", "to"]);
    step("Reading the day table");
    const exposureName = str(p, "exposure", "alcohol");
    const outcome = d.need(str(p, "outcome", defaultOutcome(exposureName)), "outcome");
    const by = byList(d, p.by);
    for (const b of by) {
      if (b === outcome) throw engineError("invalid_query", `The split ${b} is the outcome itself; split by something measured before it.`);
      if (b === exposureColumn(exposureName)) throw engineError("invalid_query", `The split ${b} is the exposure itself; split by something else.`);
    }
    let cut: number | null = null;
    if (p.cut !== undefined) {
      if (typeof p.cut !== "number" || !Number.isFinite(p.cut)) throw engineError("invalid_query", "Parameter cut must be a number.");
      const only = by.length === 1 ? by[0] : "";
      if (!only || only === "weekday" || (only.startsWith("log.") && d.unit(only) === "count")) throw engineError("invalid_query", "Parameter cut needs exactly one split by a measure (not weekday or a log tag).");
      cut = p.cut;
    }
    const [a, b] = d.window(p);
    const ex = exposureFor(d, exposureName, outcome, [a, b]);
    const y = d.series(outcome);
    const unit = d.unit(outcome);
    const ly = lowerFirst(d.label(outcome));

    step("Finding exposed and unexposed days");
    const days: number[] = [];
    const ys: number[] = [];
    const es: number[] = [];
    for (let day = a; day <= b; day++) {
      const v = y(day);
      if (!Number.isFinite(v)) continue;
      const e = ex.at(day);
      if (e === null) continue;
      days.push(day);
      ys.push(v);
      es.push(e ? 1 : 0);
    }
    const nE = es.reduce((s, e) => s + e, 0);
    const nU = es.length - nE;
    if (!nE || !nU) throw engineError("not_found", `Between ${isoDate(a)} and ${isoDate(b)} there were ${plural(nE, "day")} after ${ex.rule} and ${plural(nU, "day")} without, each with a recorded ${ly}; a comparison needs both.`);
    const weekIndex = new Map<number, number>();
    const wk = days.map((day) => {
      const w = weekStartOf(day);
      let i = weekIndex.get(w);
      if (i === undefined) weekIndex.set(w, (i = weekIndex.size));
      return i;
    });
    const G = weekIndex.size;
    if (G < THIN_WEEKS) throw engineError("not_found", `The qualifying days fall in only ${plural(G, "week")}; intervals that resample whole weeks need at least ${THIN_WEEKS}.`);

    step("Splitting the days into subgroups");
    const nightly = isNightly(outcome);
    const off = 0 - ex.exposureDay(0);
    const onExposureDay = off ? "on the exposure's day, the day before the outcome" : "on the same day";
    const defs: SplitDef[] = by.map((name): SplitDef => {
      if (name === "weekday") {
        return {
          by: name,
          rule: nightly ? "weekday or weekend, by the morning each night ends" : "weekday or weekend, by the day's date",
          cut: null,
          labels: ["Weekdays", "Weekend days"],
          group: (day) => (isWeekend(day) ? 1 : 0),
        };
      }
      const s = d.series(name);
      const at = (day: number) => s(ex.exposureDay(day));
      if (name.startsWith("log.") && d.unit(name) === "count") {
        const words = logKeyWords(name.slice(4)).toLowerCase();
        return {
          by: name,
          rule: `${words} logged or not, ${onExposureDay}`,
          cut: null,
          labels: [`Days without ${words} logged`, `Days with ${words} logged`],
          group: (day) => {
            const v = at(day);
            return Number.isFinite(v) ? (v > 0 ? 1 : 0) : -1;
          },
        };
      }
      const values = days.map(at).filter(Number.isFinite);
      const c = cut ?? defaultCut(values, d.unit(name) === "count");
      const lab = lowerFirst(d.label(name));
      const u = d.unit(name);
      const fv = (v: number) => formatValue(name, u, v);
      const labels: [string, string] = !Number.isFinite(c)
        ? [`Days with lower ${lab}`, `Days with higher ${lab}`]
        : c === 0 && values.every((v) => v >= 0)
          ? [`Days without ${lab}`, `Days with ${lab}`]
          : u === "clock"
            ? [`Days with ${lab} at or before ${fv(c)}`, `Days with ${lab} after ${fv(c)}`]
            : [`Days with ${lab} at or below ${fv(c)}`, `Days with ${lab} above ${fv(c)}`];
      return {
        by: name,
        rule: Number.isFinite(c) ? (c === 0 && values.every((v) => v >= 0) ? `with or without ${lab}, ${onExposureDay}` : `${lab} above ${fv(c)} or not, ${onExposureDay}`) : `${lab}, ${onExposureDay} (no values)`,
        cut: Number.isFinite(c) ? rd(c, 3) : null,
        labels,
        group: (day) => {
          const v = at(day);
          return Number.isFinite(v) && Number.isFinite(c) ? (v > c ? 1 : 0) : -1;
        },
      };
    });
    const S = defs.length;
    const groupOf = defs.map((def) => Int8Array.from(days, (day) => def.group(day)));

    // Per-week sums: [unexposed n, Σy, exposed n, Σy] overall, then the same for each split's two groups.
    const stride = 4 + 8 * S;
    const acc = new Float64Array(G * stride);
    for (let i = 0; i < days.length; i++) {
      const base = wk[i] * stride;
      const e = es[i];
      acc[base + 2 * e] += 1;
      acc[base + 2 * e + 1] += ys[i];
      for (let s = 0; s < S; s++) {
        const g = groupOf[s][i];
        if (g < 0) continue;
        const o = base + 4 + 8 * s + 4 * g + 2 * e;
        acc[o] += 1;
        acc[o + 1] += ys[i];
      }
    }
    const diff = (T: Float64Array, o: number) => (T[o] > 0 && T[o + 2] > 0 ? T[o + 3] / T[o + 2] - T[o + 1] / T[o] : NaN);
    const total = (mult: Float64Array | null, into: Float64Array) => {
      into.fill(0);
      for (let w = 0; w < G; w++) {
        const m = mult ? mult[w] : 1;
        if (!m) continue;
        const base = w * stride;
        for (let k = 0; k < stride; k++) into[k] += m * acc[base + k];
      }
      return into;
    };
    const T = total(null, new Float64Array(stride));
    // weeks with a day in each group, on each side
    const weeksOf = (o: number) => {
      let any = 0;
      let unexp = 0;
      let exp = 0;
      for (let w = 0; w < G; w++) {
        const u0 = acc[w * stride + o];
        const e0 = acc[w * stride + o + 2];
        if (u0 + e0 > 0) any++;
        if (u0 > 0) unexp++;
        if (e0 > 0) exp++;
      }
      return { any, unexp, exp };
    };

    step("Resampling whole weeks");
    const rng = createRng(hash32(`subgroups|${stableJson(p)}|${exposureName}|${outcome}|${a}|${b}`));
    const overallR = new Float64Array(B);
    const effR = Array.from({ length: 2 * S }, () => new Float64Array(B));
    const mult = new Float64Array(G);
    const Tr = new Float64Array(stride);
    for (let r = 0; r < B; r++) {
      total(drawWeeks(G, rng, mult), Tr);
      overallR[r] = diff(Tr, 0);
      for (let k = 0; k < 2 * S; k++) effR[k][r] = diff(Tr, 4 + 4 * k);
    }

    step("Estimating each subgroup and the interactions");
    const o = weekT(diff(T, 0), overallR, G);
    const overall: SubgroupsResult["overall"] = { estimate: rd(o.estimate, 3), low: rd(o.low, 3), high: rd(o.high, 3), level: 0.95, p: rd(o.p, 6), exposedDays: nE, unexposedDays: nU, weeks: G };

    interface Work {
      group: SubgroupGroup;
      p: number;
      raw: number;
      weeks: number;
    }
    const work: Work[][] = defs.map((def, s) =>
      [0, 1].map((g): Work => {
        const off4 = 4 + 8 * s + 4 * g;
        const ne = T[off4 + 2];
        const nu = T[off4];
        const wks = weeksOf(off4);
        const est = diff(T, off4);
        const reps = effR[2 * s + g];
        let valid = 0;
        for (let r = 0; r < B; r++) if (Number.isFinite(reps[r])) valid++;
        const thin = ne < THIN_DAYS || nu < THIN_DAYS || wks.exp < THIN_WEEKS || wks.unexp < THIN_WEEKS || valid < 0.9 * B;
        const t = ne >= 2 && nu >= 2 ? weekT(est, reps, wks.any) : null;
        const ok = t !== null && Number.isFinite(t.low) && Number.isFinite(t.high) && Number.isFinite(t.p);
        return {
          group: {
            label: def.labels[g],
            exposedDays: ne,
            unexposedDays: nu,
            weeks: wks.any,
            exposedMean: ne ? rd(T[off4 + 3] / ne, 3) : null,
            unexposedMean: nu ? rd(T[off4 + 1] / nu, 3) : null,
            effect: ok ? { estimate: rd(t!.estimate, 3), low: rd(t!.low, 3), high: rd(t!.high, 3), level: 0.95, p: rd(t!.p, 6), q: 1 } : null,
            thin,
          },
          p: ok ? t!.p : NaN,
          raw: est,
          weeks: wks.any,
        };
      }),
    );
    const effPs: { s: number; g: number; p: number }[] = [];
    work.forEach((pair, s) => pair.forEach((w, g) => w.group.effect && effPs.push({ s, g, p: w.p })));
    const effQ = benjaminiHochberg(effPs.map((x) => x.p));
    effPs.forEach((x, i) => (work[x.s][x.g].group.effect!.q = rd(effQ[i], 6)));

    const inter: ({ est: number; t: ReturnType<typeof weekT> } | null)[] = defs.map((_, s) => {
      const [w0, w1] = work[s];
      if (!w0.group.effect || !w1.group.effect || w0.group.thin || w1.group.thin) return null;
      const reps = new Float64Array(B);
      for (let r = 0; r < B; r++) reps[r] = effR[2 * s + 1][r] - effR[2 * s][r];
      const t = weekT(w1.raw - w0.raw, reps, Math.min(w0.weeks, w1.weeks));
      return Number.isFinite(t.low) && Number.isFinite(t.p) ? { est: w1.raw - w0.raw, t } : null;
    });
    const tested = inter.filter((x) => x !== null).length;
    const interQ = benjaminiHochberg(inter.filter((x) => x !== null).map((x) => x!.t.p));
    let qi = 0;
    const splits: SubgroupSplit[] = defs.map((def, s) => {
      const groups = work[s].map((w) => w.group);
      const it = inter[s];
      const q = it ? interQ[qi++] : NaN;
      const detected = !!it && q < ALPHA;
      let note: string | null = null;
      const thin = groups.filter((g) => g.thin);
      if (thin.length) {
        const parts = thin.map((g) => {
          const wks = weeksOf(4 + 8 * s + 4 * groups.indexOf(g));
          const fewWeeks = Math.min(wks.exp, wks.unexp);
          return `${lowerFirst(g.label)} had ${plural(g.exposedDays, "exposed day")} and ${plural(g.unexposedDays, "other day")}${fewWeeks < THIN_WEEKS && g.exposedDays >= THIN_DAYS && g.unexposedDays >= THIN_DAYS ? `, from as few as ${plural(fewWeeks, "week")}` : ""}`;
        });
        note = `${upperFirst(parts.join(" and "))}, too few for a reliable estimate, so the two groups were not compared.`;
      } else if (!it) note = "The two groups could not be compared: their difference could not be given an interval.";
      return {
        by: def.by,
        rule: def.rule,
        cut: def.cut,
        groups,
        interaction: it ? { estimate: rd(it.est, 3), low: rd(it.t.low, 3), high: rd(it.t.high, 3), level: 0.95, p: rd(it.t.p, 6), q: rd(q, 6), detected } : null,
        exploratory: detected && tested > 1,
        note,
      };
    });

    const result: SubgroupsResult = { exposure: exposureName, exposureRule: ex.rule, outcome, unit, overall, splits, tested, maturity: "association" };
    const fd = (v: number) => formatDelta(outcome, unit, v);
    const ci = (i: { low: number; high: number }) => `95% interval ${fd(i.low)} to ${fd(i.high)}`;
    const found = splits.filter((s) => s.interaction?.detected).sort((x, z) => x.interaction!.q - z.interaction!.q || x.interaction!.p - z.interaction!.p);
    const untested = splits.length - tested;
    let summary: string;
    if (found.length) {
      const s = found[0];
      const [g0, g1] = s.groups;
      summary =
        `After ${ex.rule}, ${ly} differed by ${fd(g0.effect!.estimate)} on ${lowerFirst(g0.label)} (${g0.exposedDays} exposed and ${g0.unexposedDays} other days) and by ${fd(g1.effect!.estimate)} on ${lowerFirst(g1.label)} (${g1.exposedDays} and ${g1.unexposedDays}); ` +
        `the gap of ${fd(s.interaction!.estimate)} (${ci(s.interaction!)}) is clear${tested > 1 ? `, though with ${tested} splits tried it stays exploratory until later weeks repeat it` : ""}, an association rather than a proven cause.`;
    } else {
      const only = tested === 1 ? splits.find((x) => x.interaction)!.groups : null;
      const verdict =
        tested === 0
          ? "no split had enough days in both groups to compare"
          : only
            ? `the data do not show it differing between ${lowerFirst(only[0].label)} and ${lowerFirst(only[1].label)}`
            : `none of the ${tested} splits tested showed it differing clearly between groups`;
      summary = `After ${ex.rule}, ${ly} differed by ${fd(overall.estimate)} overall (${ci(overall)}; ${nE} exposed and ${nU} other days), and ${verdict}${untested && tested ? `; ${plural(untested, "split")} had too few days to test` : ""}.`;
    }
    return { result, summary: upperFirst(summary), days: days.length };
  },
};
