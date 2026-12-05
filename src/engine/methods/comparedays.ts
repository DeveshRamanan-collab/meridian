/**
 * compare_days (A74's workbench; NOTES LC2): a measure on one or two sets of days. A set of days
 * is a group: cohort rules that all hold (read as cohort_count reads them, so a poorly recorded
 * night is missing, not short), weekdays and a date range; the second group may be "every other
 * day" of the window. The measure is read `offset` days after each group day (a night's row is the
 * morning it ends, so the night after a day is offset 1), and each group is summed up by its mean,
 * median or the share of its days above a cut.
 *
 * Intervals and the p-value resample whole weeks (bootstrap-t with weeks − 1 degrees of freedom,
 * NOTES N28), so a run of similar days in one week counts once. A group under 5 days or 3 weeks is
 * thin: shown, but no difference is tested against it. With `matched`, each day of the first group
 * is paired with up to three days of the second on the same weekday, close in date and in the
 * measure the day before (the relationship map's matching), with every pair, the days that found
 * no match and why, and the pairs that went the other way.
 */
import type { CohortFilter, CompareDaysGroup, CompareDaysResult, DayMeasure } from "../../contracts/engine";
import { median } from "../../util/num";
import { createRng, hash32 } from "../../util/random";
import { isoDate, weekdayOf } from "../../util/tz";
import { checkParams, engineError, isNightly, range, rd, stableJson, type EngineData, type Params } from "../data";
import { formatDelta, formatValue, lowerFirst, num, plural, upperFirst } from "../format";
import { blockReplicates, weekBlocks } from "../stats/bootstrap";
import { weekT } from "../stats/weekt";
import type { MethodDef } from "./common";
import { parseFilters, parseWeekdays, passes } from "./cohort";
import { matchPairs } from "./relationships";

/** Under this many days or weeks a group is thin. */
export const THIN_DAYS = 5;
export const THIN_WEEKS = 3;
const B = 1000;
const STATS = ["mean", "median", "share_above"] as const;

interface Group {
  label: string;
  where: CohortFilter[];
  weekdays: number[] | null;
  range: [number, number] | null;
  otherwise: boolean;
}

function parseMeasure(d: EngineData, raw: unknown): Required<Omit<DayMeasure, "cut">> & { cut: number | null } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw engineError("invalid_query", "Parameter measure must be { column, offset, stat }.");
  const m = raw as Params;
  if (typeof m.column !== "string" || !m.column) throw engineError("invalid_query", "Parameter measure.column must name a day-table column.");
  const column = d.need(m.column, "measure.column");
  const offset = m.offset === undefined ? 0 : m.offset;
  if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0 || offset > 7) throw engineError("invalid_query", "Parameter measure.offset must be a whole number of days from 0 to 7.");
  const stat = m.stat === undefined ? "mean" : m.stat;
  if (!STATS.includes(stat as (typeof STATS)[number])) throw engineError("invalid_query", `Parameter measure.stat must be one of ${STATS.join(", ")}.`);
  let cut: number | null = null;
  if (stat === "share_above") {
    if (typeof m.cut !== "number" || !Number.isFinite(m.cut)) throw engineError("invalid_query", "A share above a cut needs measure.cut, a number in the measure's unit.");
    cut = m.cut;
  }
  return { column, offset, stat: stat as DayMeasure["stat"], cut };
}

function parseGroups(d: EngineData, raw: unknown): Group[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 2) throw engineError("invalid_query", "Parameter groups must list one or two groups of days.");
  return raw.map((g: unknown, i: number) => {
    if (!g || typeof g !== "object" || Array.isArray(g)) throw engineError("invalid_query", `Group ${i + 1} must be an object with a label and rules.`);
    const o = g as Params;
    const label = o.label === undefined ? (i === 0 ? "These days" : "Other days") : o.label;
    if (typeof label !== "string" || !label.trim() || label.length > 80) throw engineError("invalid_query", `Group ${i + 1} needs a label of 1 to 80 characters.`);
    const otherwise = o.otherwise === true;
    if (otherwise && i === 0) throw engineError("invalid_query", "Only the second group can be every other day.");
    return {
      label: label.trim(),
      where: parseFilters(d, o.where ?? [], `groups[${i}].where`),
      weekdays: parseWeekdays(o.weekdays),
      range: o.range === undefined ? null : range(o.range, `groups[${i}].range`),
      otherwise,
    };
  });
}

/** When the measure is read for a day, before a date: "on", "the night after", "the next day after", "3 days after". */
export function offsetWords(column: string, offset: number): string {
  if (isNightly(column)) return offset === 0 ? "the night before" : offset === 1 ? "the night after" : `the night ${offset} days after`;
  return offset === 0 ? "on" : offset === 1 ? "the day after" : `${offset} days after`;
}

/** The same as a clause after the measure's name: "", ", read the night after,", ", read 3 days later,". */
export function offsetClause(column: string, offset: number): string {
  if (isNightly(column)) return offset === 0 ? ", read the night before," : offset === 1 ? ", read the night after," : `, read the night ${offset} days after,`;
  return offset === 0 ? "" : offset === 1 ? ", read the next day," : `, read ${offset} days later,`;
}

export const compareDays: MethodDef<CompareDaysResult> = {
  version: "compare-days-weekt@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("compare_days", raw, ["measure", "groups", "matched", "from", "to"]);
    step("Reading the day table");
    const m = parseMeasure(d, p.measure);
    const groups = parseGroups(d, p.groups);
    if (p.matched !== undefined && typeof p.matched !== "boolean") throw engineError("invalid_query", "Parameter matched must be true or false.");
    const wantMatched = p.matched === true;
    if (wantMatched && groups.length < 2) throw engineError("invalid_query", "Matched days need two groups: each day of the first is matched with days of the second.");
    const [a, b0] = d.window(p);
    // a group day needs its measure read inside the data
    const b = Math.min(b0, d.lastDay - m.offset);
    const y = d.series(m.column);
    const series = new Map<string, (day: number) => number>();
    const col = (c: string) => {
      let s = series.get(c);
      if (!s) series.set(c, (s = d.series(c)));
      return s;
    };
    const own = (g: Group, day: number) => {
      if (g.weekdays && !g.weekdays.includes(weekdayOf(day))) return false;
      if (g.range && (day < g.range[0] || day > g.range[1])) return false;
      for (const f of g.where) if (!passes(col(f.column)(day), f)) return false;
      return true;
    };
    const member = (i: number, day: number) => own(groups[i], day) && !(groups[i].otherwise && own(groups[0], day));

    step("Finding the days of each group");
    const byGroup = groups.map((g, i) => {
      const days: number[] = [];
      const vals: number[] = [];
      let missing = 0;
      for (let day = a; day <= b; day++) {
        if (!member(i, day)) continue;
        const v = y(day + m.offset);
        if (Number.isFinite(v)) {
          days.push(day);
          vals.push(v);
        } else missing++;
      }
      return { g, days, vals, missing };
    });

    const statOf = (vals: number[], items: number[]): number => {
      if (!items.length) return NaN;
      if (m.stat === "median") return median(items.map((i) => vals[i]));
      if (m.stat === "share_above") return items.filter((i) => vals[i] > m.cut!).length / items.length;
      return items.reduce((s, i) => s + vals[i], 0) / items.length;
    };
    const seed = `compare_days|${stableJson(p)}|${a}|${b}`;
    const rng = createRng(hash32(seed));

    step("Summing up each group");
    const out: CompareDaysGroup[] = byGroup.map(({ g, days, vals, missing }, i) => {
      const weeks = weekBlocks(days).length;
      let value: CompareDaysGroup["value"] = null;
      if (days.length >= 3) {
        const all = days.map((_, k) => k);
        const est = statOf(vals, all);
        const reps = blockReplicates(weekBlocks(days), (items) => statOf(vals, items), B, rng.fork(`group${i}`));
        const t = weekT(est, reps, weeks);
        value = Number.isFinite(t.low) && Number.isFinite(t.high) ? { estimate: rd(est, 4), low: rd(t.low, 4), high: rd(t.high, 4), level: 0.95 } : { estimate: rd(est, 4), low: rd(est, 4), high: rd(est, 4), level: 0.95 };
      }
      return {
        label: g.label,
        days: days.length,
        missing,
        weeks,
        points: days.map((day, k) => ({ date: isoDate(day), read: isoDate(day + m.offset), value: rd(vals[k], 3) })),
        value,
        thin: days.length < THIN_DAYS || weeks < THIN_WEEKS,
      };
    });

    let difference: CompareDaysResult["difference"] = null;
    if (out.length === 2 && !out[0].thin && !out[1].thin) {
      step("Comparing the two groups");
      const [g0, g1] = byGroup;
      const days = [...g0.days, ...g1.days];
      const n0 = g0.days.length;
      const vals = [...g0.vals, ...g1.vals];
      const diff = (items: number[]) => statOf(vals, items.filter((k) => k < n0)) - statOf(vals, items.filter((k) => k >= n0));
      const est = diff(days.map((_, k) => k));
      const blocks = weekBlocks(days);
      const reps = blockReplicates(blocks, diff, B, rng.fork("difference"));
      const t = weekT(est, reps, blocks.length);
      if (Number.isFinite(t.low)) difference = { estimate: rd(est, 4), low: rd(t.low, 4), high: rd(t.high, 4), level: 0.95, p: rd(t.p, 6) };
    }

    let matched: CompareDaysResult["matched"] = null;
    if (wantMatched) {
      step("Matching each day of the first group with similar days");
      const [g0, g1] = byGroup;
      const treated = g0.days.map((day) => day + m.offset);
      const inFirst = new Set(treated);
      // a day in both groups is not matched with itself or another day of its own group
      const control = g1.days.map((day) => day + m.offset).filter((row) => !inFirst.has(row));
      const sign = difference ? Math.sign(difference.estimate) || 1 : 1;
      const ly = lowerFirst(d.label(m.column));
      const fy = (v: number) => formatValue(m.column, d.unit(m.column), v);
      matched = matchPairs({
        d,
        value: (c, day) => col(c)(day),
        seed,
        x: m.column,
        y: m.column,
        lag: m.offset,
        treated,
        control,
        xAt: (row) => (inFirst.has(row) ? 1 : 0),
        exposureWords: lowerFirst(g0.g.label),
        comparisonWords: lowerFirst(g1.g.label),
        why: (tr, c, sg) =>
          `${upperFirst(ly)} ${offsetWords(m.column, m.offset)} ${isoDate(tr - m.offset)} (${lowerFirst(g0.g.label)}) was ${fy(y(tr))}, ${sg > 0 ? "lower" : "higher"} than the ${fy(y(c))} ${offsetWords(m.column, m.offset)} its matched day ${isoDate(c - m.offset)} (${lowerFirst(g1.g.label)}).`,
        a: a + m.offset,
        b: b + m.offset,
        sign,
        full: true,
        detail: true,
      }) as CompareDaysResult["matched"];
    }

    const unit = d.unit(m.column);
    const result: CompareDaysResult = {
      measure: { column: m.column, label: d.label(m.column), unit, offset: m.offset, stat: m.stat, cut: m.cut },
      groups: out,
      difference,
      matched,
      maturity: out.length === 2 ? "association" : "exact_arithmetic",
    };
    const fv = (v: number) => (m.stat === "share_above" ? `${Math.round(v * 100)}%` : formatValue(m.column, unit, v));
    const fd = (v: number) => (m.stat === "share_above" ? `${num(v * 100, 0)} percentage points` : formatDelta(m.column, unit, v));
    const what = m.stat === "median" ? "had a median of" : "averaged";
    const one = (g: CompareDaysGroup) =>
      !g.value
        ? `could not be summed up over ${plural(g.days, "day")} (${lowerFirst(g.label)})`
        : m.stat === "share_above"
          ? `was above ${formatValue(m.column, unit, m.cut!)} on ${fv(g.value.estimate)} of ${plural(g.days, "day")} (${lowerFirst(g.label)})`
          : `${what} ${fv(g.value.estimate)} over ${plural(g.days, "day")} (${lowerFirst(g.label)})`;
    let summary = `${upperFirst(lowerFirst(d.label(m.column)))}${offsetClause(m.column, m.offset)} ${out.map(one).join(" and ")}, from ${isoDate(a)} to ${isoDate(b)}.`;
    if (difference) summary += ` The difference is ${fd(difference.estimate)} (95% interval ${fd(difference.low)} to ${fd(difference.high)}), an association rather than a proven cause.`;
    else if (out.length === 2) summary += ` ${out.some((g) => g.thin) ? "A group has too few days or weeks to compare." : "The difference could not be estimated."}`;
    const used = new Set<number>();
    for (const g of byGroup) for (const day of g.days) used.add(day);
    return { result, summary, days: used.size };
  },
};
