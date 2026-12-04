/**
 * overlap (PLAN.md 12.7, A95): the UpSet-style overlap diagram. Each condition is a list of
 * cohort_count filters, all of which must pass, optionally judged some days before the day
 * ("alcohol the evening before"). Every day of the window is placed in exactly one intersection,
 * the exact combination of conditions it met (or none), so clicking an intersection selects
 * exactly its dates. A condition is judged with three values (NOTES.md N30): it fails as soon as
 * one filter fails, passes when every filter passes, and otherwise cannot be judged (a value it
 * needs is missing, such as a poorly recorded night); a day with a condition that cannot be judged
 * goes to `undetermined` rather than into a guessed intersection. A condition's own count is the
 * days it met, exactly as cohort_count counts them. Each intersection summarises an outcome on its
 * days: mean with a week-block interval, and median.
 */
import type { CohortFilter, OverlapResult, OverlapSet } from "../../contracts/engine";
import type { IsoDate } from "../../contracts/types";
import { median } from "../../util/num";
import { createRng, hash32 } from "../../util/random";
import { isoDate, weekdayOf, weekStartOf } from "../../util/tz";
import { checkParams, engineError, rd, SHORT_NIGHT_MIN, stableJson, type EngineData } from "../data";
import { logKeyWords } from "../frame";
import { formatValue, lowerFirst, plural, upperFirst } from "../format";
import { drawWeeks, weekT } from "../stats/weekt";
import type { MethodDef } from "./common";
import { parseFilters, parseWeekdays, passes } from "./cohort";

const MAX_SETS = 6;
const MAX_LAG = 7;
const B = 500;
/** An intersection with fewer outcome days than this (or fewer days, without an outcome) is thin, and under it or 3 weeks its mean has no interval. */
export const THIN_OVERLAP = 5;

const DEFAULT_SETS: OverlapSet[] = [
  { label: "Short night", where: [{ column: "sleep.asleep", op: "<", value: SHORT_NIGHT_MIN }] },
  { label: "Workout", where: [{ column: "workout.count", op: ">", value: 0 }] },
  { label: "Alcohol the evening before", where: [{ column: "log.alcohol", op: ">", value: 0 }], lag: 1 },
];

function filterWords(d: EngineData, f: CohortFilter): string {
  const lab = d.label(f.column);
  const u = d.unit(f.column);
  if (f.op === "present") return `${lab} recorded`;
  if (f.op === "missing") return `${lab} not recorded`;
  const v = f.value as number;
  if (u === "count" && ((f.op === ">" && v === 0) || (f.op === ">=" && v === 1))) {
    return f.column.startsWith("log.") ? `${logKeyWords(f.column.slice(4))} logged` : `Some ${lowerFirst(lab)}`;
  }
  const clockWords: Record<string, string> = { "<": "before", "<=": "at or before", ">": "after", ">=": "at or after", "==": "at", "!=": "not at" };
  const words: Record<string, string> = { "<": "under", "<=": "at most", ">": "over", ">=": "at least", "==": "equal to", "!=": "not equal to" };
  return `${lab} ${(u === "clock" ? clockWords : words)[f.op]} ${formatValue(f.column, u, v)}`;
}

function joinWords(xs: string[]): string {
  return xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}

function parseSets(d: EngineData, raw: unknown): { label: string; where: CohortFilter[]; lag: number }[] {
  let list: unknown[];
  if (raw === undefined) {
    list = DEFAULT_SETS.filter((s) => s.where.every((f) => d.has(f.column)));
    if (!list.length) throw engineError("not_found", "None of the default conditions (a short night, a workout, alcohol the evening before) has data here; give the conditions to compare as sets.");
  } else {
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_SETS) throw engineError("invalid_query", `Parameter sets must be a list of 1 to ${MAX_SETS} conditions.`);
    list = raw;
  }
  return list.map((x, i) => {
    const s = x as Partial<OverlapSet> | null;
    if (!s || typeof s !== "object" || Array.isArray(s)) throw engineError("invalid_query", `Condition ${i + 1} must be an object with a where list.`);
    const where = parseFilters(d, s.where, `sets[${i}].where`);
    if (!where.length) throw engineError("invalid_query", `Condition ${i + 1} needs at least one filter.`);
    const lag = s.lag ?? 0;
    if (typeof lag !== "number" || !Number.isInteger(lag) || lag < 0 || lag > MAX_LAG) throw engineError("invalid_query", `In condition ${i + 1}, lag must be a whole number of days from 0 to ${MAX_LAG}.`);
    if (s.label !== undefined && (typeof s.label !== "string" || !s.label.trim() || s.label.length > 80)) throw engineError("invalid_query", `In condition ${i + 1}, label must be a short piece of text.`);
    const when = lag === 0 ? "" : lag === 1 ? " the day before" : ` ${lag} days before`;
    const label = s.label?.trim() || `${upperFirst(joinWords(where.map((f, k) => (k ? lowerFirst(filterWords(d, f)) : filterWords(d, f)))))}${when}`;
    return { label, where, lag };
  });
}

export const overlap: MethodDef<OverlapResult> = {
  version: "overlap-upset@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("overlap", raw, ["sets", "outcome", "weekdays", "from", "to"]);
    step("Reading the day table");
    const sets = parseSets(d, p.sets);
    let outcome: string | null;
    if (p.outcome === undefined) outcome = d.has("log.fog") ? "log.fog" : null;
    else if (p.outcome === null) outcome = null;
    else if (typeof p.outcome === "string" && p.outcome) outcome = d.need(p.outcome, "outcome");
    else throw engineError("invalid_query", "Parameter outcome must be a day-table column or null.");
    const weekdays = parseWeekdays(p.weekdays);
    const [a, b] = d.window(p);

    step("Judging each condition on each day");
    const series = sets.map((s) => s.where.map((f) => d.series(f.column)));
    /** 1 met, 0 not met, −1 cannot be judged. */
    const state = (k: number, day: number): number => {
      const s = sets[k];
      let unknown = false;
      for (let j = 0; j < s.where.length; j++) {
        const f = s.where[j];
        const v = series[k][j](day - s.lag);
        if (f.op === "present" || f.op === "missing") {
          if (!passes(v, f)) return 0;
        } else if (!Number.isFinite(v)) unknown = true;
        else if (!passes(v, f)) return 0;
      }
      return unknown ? -1 : 1;
    };
    const setDates: IsoDate[][] = sets.map(() => []);
    const byMask = new Map<number, number[]>();
    const undetermined: IsoDate[] = [];
    let ofDays = 0;
    for (let day = a; day <= b; day++) {
      if (weekdays && !weekdays.includes(weekdayOf(day))) continue;
      ofDays++;
      let mask = 0;
      let open = false;
      for (let k = 0; k < sets.length; k++) {
        const st = state(k, day);
        if (st === 1) {
          mask |= 1 << k;
          setDates[k].push(isoDate(day));
        } else if (st < 0) open = true;
      }
      if (open) {
        undetermined.push(isoDate(day));
        continue;
      }
      let list = byMask.get(mask);
      if (!list) byMask.set(mask, (list = []));
      list.push(day);
    }

    step("Summarising the outcome in each intersection");
    const y = outcome ? d.series(outcome) : null;
    const unit = outcome ? d.unit(outcome) : "none";
    const rng = createRng(hash32(`overlap|${stableJson(p)}|${a}|${b}`));
    const summarise = (list: number[]): OverlapResult["intersections"][number]["outcome"] => {
      if (!y) return null;
      const vals: number[] = [];
      const weeks = new Map<number, { n: number; s: number }>();
      for (const day of list) {
        const v = y(day);
        if (!Number.isFinite(v)) continue;
        vals.push(v);
        const w = weekStartOf(day);
        let e = weeks.get(w);
        if (!e) weeks.set(w, (e = { n: 0, s: 0 }));
        e.n++;
        e.s += v;
      }
      if (!vals.length) return { days: 0, mean: 0, median: 0, interval: null };
      const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
      let interval: { low: number; high: number; level: number } | null = null;
      const G = weeks.size;
      if (vals.length >= THIN_OVERLAP && G >= 3) {
        const ws = [...weeks.values()];
        const mult = new Float64Array(G);
        const reps = new Float64Array(B);
        for (let r = 0; r < B; r++) {
          drawWeeks(G, rng, mult);
          let n = 0;
          let s = 0;
          for (let w = 0; w < G; w++) {
            n += mult[w] * ws[w].n;
            s += mult[w] * ws[w].s;
          }
          reps[r] = n ? s / n : NaN;
        }
        const t = weekT(mean, reps, G);
        if (Number.isFinite(t.low) && Number.isFinite(t.high)) interval = { low: rd(t.low, 3), high: rd(t.high, 3), level: 0.95 };
      }
      return { days: vals.length, mean: rd(mean, 3), median: rd(median(vals), 3), interval };
    };
    const all = sets.length;
    const intersections: OverlapResult["intersections"] = [...byMask.entries()]
      .map(([mask, list]) => ({ mask, list, members: sets.map((_, k) => k).filter((k) => mask & (1 << k)) }))
      .sort((x, z) => z.list.length - x.list.length || x.members.length - z.members.length || x.mask - z.mask)
      .map(({ list, members }) => {
        const names = members.map((k) => sets[k].label);
        const label = members.length === 0 ? "None of these" : members.length === all ? (all === 1 ? names[0] : `${upperFirst(joinWords(names.map((n, i) => (i ? lowerFirst(n) : n))))}`) : `${upperFirst(joinWords(names.map((n, i) => (i ? lowerFirst(n) : n))))} only`;
        const out = summarise(list);
        return { members, label, days: list.length, dates: list.map(isoDate), outcome: out, thin: out ? out.days < THIN_OVERLAP : list.length < THIN_OVERLAP };
      });

    const result: OverlapResult = {
      sets: sets.map((s, k) => ({ label: s.label, where: s.where, lag: s.lag, days: setDates[k].length, dates: setDates[k] })),
      outcome,
      unit,
      ofDays,
      intersections,
      undetermined: { days: undetermined.length, dates: undetermined },
    };
    const counts = joinWords(result.sets.map((s) => `${s.days} (${lowerFirst(s.label)})`));
    const multi = intersections.find((x) => x.members.length >= 2);
    const ly = outcome ? lowerFirst(d.label(outcome)) : "";
    const biggest = multi
      ? `; the largest overlap of two or more was ${lowerFirst(multi.label)}, on ${plural(multi.days, "day")}${multi.outcome && multi.outcome.days ? ` (${ly} averaged ${formatValue(outcome!, unit, multi.outcome.mean)} on the ${multi.outcome.days} with a value)` : ""}`
      : sets.length > 1
        ? "; no day met two or more of them"
        : "";
    const summary =
      `Of ${plural(ofDays, "day")} from ${isoDate(a)} to ${isoDate(b)}, ${sets.length > 1 ? `the conditions held on ${counts}` : `${counts} met the condition`}${biggest}` +
      `${undetermined.length ? `, and ${plural(undetermined.length, "day")} could not be placed because a value was missing` : ""}.`;
    return { result, summary, days: ofDays };
  },
};
