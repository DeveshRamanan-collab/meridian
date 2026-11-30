/**
 * decompose_change (PLAN.md 19.7, A72): why a metric's average moved between two windows.
 *
 * Time asleep uses the night's own identity, asleep = wake − onset − awake after sleep onset,
 * on the nights where all four were recorded, so the change splits exactly into falling asleep
 * later or earlier, waking later or earlier, and time awake in the night.
 *
 * Every other metric uses a Kitagawa decomposition over day types (weekday or weekend, with or
 * without a workout): a mix part (a different share of day types) and a within part for each
 * day type (a change inside comparable days). It is exact, so the residual is 0 up to rounding.
 */
import type { DecomposeChangeResult } from "../../contracts/engine";
import { isoDate, weekStartOf } from "../../util/tz";
import { checkParams, engineError, isWeekend, range, rd, str, type EngineData } from "../data";
import { formatDelta, formatValue, lowerFirst } from "../format";
import { kitagawa, type GroupStat } from "../stats/decompose";
import type { MethodDef } from "./common";

const GROUP_LABELS: Record<string, string> = {
  "weekday.workout": "Weekdays with a workout",
  "weekday.rest": "Weekdays without a workout",
  "weekend.workout": "Weekend days with a workout",
  "weekend.rest": "Weekend days without a workout",
  weekday: "Weekdays",
  weekend: "Weekend days",
};

function meanOf(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return xs.length ? s / xs.length : NaN;
}

export const decomposeChange: MethodDef<DecomposeChangeResult> = {
  version: "decompose-kitagawa@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("decompose_change", raw, ["metric", "before", "after"]);
    step("Reading the day table");
    const metric = d.need(str(p, "metric", "sleep.asleep"), "metric");
    const lastMonday = weekStartOf(d.lastDay + 1) - 7;
    const [aa, ab] = p.after !== undefined ? range(p.after, "after") : [lastMonday, lastMonday + 6];
    const [ba, bb] = p.before !== undefined ? range(p.before, "before") : [aa - 28, aa - 1];
    const unit = d.unit(metric);
    const label = d.label(metric);
    step("Comparing the two windows");

    let before: { value: number; days: number };
    let after: { value: number; days: number };
    let parts: DecomposeChangeResult["parts"];
    const identity = metric === "sleep.asleep" && d.has("sleep.onset") && d.has("sleep.wake") && d.has("sleep.waso");
    if (identity) {
      const cols = ["sleep.asleep", "sleep.onset", "sleep.wake", "sleep.waso"].map((c) => d.series(c));
      const nights = (a: number, b: number) => {
        const rows: number[][] = [];
        for (let day = a; day <= b; day++) {
          const v = cols.map((s) => s(day));
          if (v.every(Number.isFinite)) rows.push(v);
        }
        return rows;
      };
      const nb = nights(ba, bb);
      const na = nights(aa, ab);
      if (!nb.length || !na.length) throw engineError("not_found", `A window has no fully recorded nights (${nb.length} before, ${na.length} after).`);
      const m = (rows: number[][], k: number) => meanOf(rows.map((r) => r[k]));
      before = { value: m(nb, 0), days: nb.length };
      after = { value: m(na, 0), days: na.length };
      step("Splitting the change into parts");
      parts = [
        { factor: "sleep.onset", label: "Falling asleep earlier or later", contribution: -(m(na, 1) - m(nb, 1)), share: 0 },
        { factor: "sleep.wake", label: "Waking earlier or later", contribution: m(na, 2) - m(nb, 2), share: 0 },
        { factor: "sleep.waso", label: "Time awake after falling asleep", contribution: -(m(na, 3) - m(nb, 3)), share: 0 },
      ];
    } else {
      const series = d.series(metric);
      const workouts = d.has("workout.count") ? d.series("workout.count") : null;
      const groups = (a: number, b: number): GroupStat[] => {
        const by = new Map<string, GroupStat>();
        for (let day = a; day <= b; day++) {
          const v = series(day);
          if (!Number.isFinite(v)) continue;
          const key = `${isWeekend(day) ? "weekend" : "weekday"}${workouts ? (workouts(day) > 0 ? ".workout" : ".rest") : ""}`;
          let g = by.get(key);
          if (!g) by.set(key, (g = { key, n: 0, sum: 0 }));
          g.n++;
          g.sum += v;
        }
        return [...by.values()];
      };
      const gb = groups(ba, bb);
      const ga = groups(aa, ab);
      const count = (g: GroupStat[]) => g.reduce((s, x) => s + x.n, 0);
      if (!count(gb) || !count(ga)) throw engineError("not_found", `A window has no days with ${lowerFirst(label)} (${count(gb)} before, ${count(ga)} after).`);
      step("Splitting the change into parts");
      const k = kitagawa(gb, ga);
      before = { value: k.before, days: count(gb) };
      after = { value: k.after, days: count(ga) };
      parts = [{ factor: "mix", label: workouts ? "A different mix of weekdays, weekend days and workout days" : "A different mix of weekdays and weekend days", contribution: k.mix, share: 0 }];
      const order = ["weekday.workout", "weekday.rest", "weekend.workout", "weekend.rest", "weekday", "weekend"];
      for (const part of [...k.parts].sort((x, y) => order.indexOf(x.key) - order.indexOf(y.key))) {
        const inBoth = gb.some((g) => g.key === part.key) && ga.some((g) => g.key === part.key);
        if (inBoth) parts.push({ factor: `within:${part.key}`, label: `Change within ${lowerFirst(GROUP_LABELS[part.key] ?? part.key)}`, contribution: part.within, share: 0 });
      }
    }
    const total = after.value - before.value;
    const sumParts = parts.reduce((s, x) => s + x.contribution, 0);
    const residual = total - sumParts;
    for (const x of parts) {
      x.share = rd(total !== 0 ? x.contribution / total : 0, 3);
      x.contribution = rd(x.contribution, 3);
    }
    const exact = Math.abs(residual) < 1e-6 * Math.max(1, Math.abs(before.value), Math.abs(after.value));
    const result: DecomposeChangeResult = {
      metric,
      unit,
      before: { from: isoDate(ba), to: isoDate(bb), value: rd(before.value, 3), days: before.days },
      after: { from: isoDate(aa), to: isoDate(ab), value: rd(after.value, 3), days: after.days },
      total: rd(total, 3),
      parts,
      residual: rd(exact ? 0 : residual, 3),
      maturity: exact ? "exact_arithmetic" : "calculated",
    };
    const lead = [...parts].sort((x, y) => Math.abs(y.contribution) - Math.abs(x.contribution))[0];
    const fv = (v: number) => formatValue(metric, unit, v);
    const summary =
      `${label} averaged ${fv(after.value)} from ${result.after.from} to ${result.after.to} against ${fv(before.value)} from ${result.before.from} to ${result.before.to}, ` +
      `a change of ${formatDelta(metric, unit, total)}; the largest part came from ${lowerFirst(lead.label)} (${formatDelta(metric, unit, lead.contribution)}).`;
    return { result, summary, days: before.days + after.days };
  },
};
