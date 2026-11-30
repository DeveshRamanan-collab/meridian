/**
 * cohort_count (A94): the days in a window that pass every filter, by weekday. Filters read the
 * same values every method does, so a poorly recorded night counts as missing, not as short.
 */
import type { CohortCountResult, CohortFilter } from "../../contracts/engine";
import type { IsoDate } from "../../contracts/types";
import { isoDate, weekdayOf } from "../../util/tz";
import { checkParams, engineError, type EngineData } from "../data";
import { plural } from "../format";
import type { MethodDef } from "./common";

const OPS: CohortFilter["op"][] = ["<", "<=", ">", ">=", "==", "!=", "present", "missing"];

function passes(v: number, f: CohortFilter): boolean {
  if (f.op === "present") return Number.isFinite(v);
  if (f.op === "missing") return !Number.isFinite(v);
  if (!Number.isFinite(v)) return false;
  const x = f.value as number;
  switch (f.op) {
    case "<":
      return v < x;
    case "<=":
      return v <= x;
    case ">":
      return v > x;
    case ">=":
      return v >= x;
    case "==":
      return v === x;
    case "!=":
      return v !== x;
  }
}

export const cohortCount: MethodDef<CohortCountResult> = {
  version: "cohort-count@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("cohort_count", raw, ["where", "weekdays", "from", "to"]);
    step("Reading the day table");
    const [a, b] = d.window(p);
    const rawWhere = p.where ?? [];
    if (!Array.isArray(rawWhere)) throw engineError("invalid_query", "Parameter where must be a list of filters.");
    const where: CohortFilter[] = rawWhere.map((w: unknown, i: number) => {
      const f = w as Partial<CohortFilter> | null;
      if (!f || typeof f !== "object" || typeof f.column !== "string" || !OPS.includes(f.op as CohortFilter["op"])) {
        throw engineError("invalid_query", `Filter ${i + 1} needs a column and an operator (${OPS.join(", ")}).`);
      }
      d.need(f.column, `where[${i}].column`);
      const needsValue = f.op !== "present" && f.op !== "missing";
      if (needsValue && (typeof f.value !== "number" || !Number.isFinite(f.value))) throw engineError("invalid_query", `Filter on ${f.column} with ${f.op} needs a numeric value.`);
      return needsValue ? { column: f.column, op: f.op as CohortFilter["op"], value: f.value } : { column: f.column, op: f.op as CohortFilter["op"] };
    });
    let weekdays: number[] | null = null;
    if (p.weekdays !== undefined) {
      if (!Array.isArray(p.weekdays) || p.weekdays.some((w) => typeof w !== "number" || !Number.isInteger(w) || w < 0 || w > 6)) {
        throw engineError("invalid_query", "Parameter weekdays must be a list of whole numbers from 0 (Monday) to 6 (Sunday).");
      }
      weekdays = p.weekdays as number[];
    }
    step("Applying the filters");
    const series = where.map((f) => d.series(f.column));
    const dates: IsoDate[] = [];
    const byWeekday = [0, 0, 0, 0, 0, 0, 0];
    for (let day = a; day <= b; day++) {
      const wd = weekdayOf(day);
      if (weekdays && !weekdays.includes(wd)) continue;
      let ok = true;
      for (let k = 0; k < where.length && ok; k++) ok = passes(series[k](day), where[k]);
      if (!ok) continue;
      dates.push(isoDate(day));
      byWeekday[wd]++;
    }
    const ofDays = b - a + 1;
    const result: CohortCountResult = { where, days: dates.length, ofDays, dates, byWeekday };
    const summary = `${plural(dates.length, "day")} of ${ofDays} from ${isoDate(a)} to ${isoDate(b)} matched ${where.length || weekdays ? "the filters" : "(no filters were given)"}.`;
    return { result, summary: summary[0].toUpperCase() + summary.slice(1), days: ofDays };
  },
};
