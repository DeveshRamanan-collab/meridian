/**
 * counterexamples (PLAN.md 19.8, A50): the best-recorded days where the opposite of a claim
 * happened. A qualifying day is an exposed day (a short night; alcohol the evening before); it
 * goes against the claim when its outcome sits on the wrong side of the median after unexposed
 * days. The clearest come first: best recorded, then furthest from that median in robust
 * spreads, then newest.
 *
 * It also runs the leave-one-week-out influence check: the claim's difference of means is
 * recomputed without each calendar week in turn, and the week whose removal moves it most is
 * reported, flagged when leaving it out flips the sign or more than halves the difference.
 */
import type { CounterexamplesResult } from "../../contracts/engine";
import type { IsoDate } from "../../contracts/types";
import { median } from "../../util/num";
import { isoDate, weekStartOf } from "../../util/tz";
import { checkParams, int, oneOf, orNull, rd, type EngineData } from "../data";
import { formatValue, num, plural } from "../format";
import { safeScale } from "../stats/robust";
import type { MethodDef } from "./common";
import { claimDays, claimDef, CLAIMS, type ClaimDay } from "./exposure";

export interface WeekInfluence {
  /** Monday of the most influential week. */
  week: IsoDate;
  estimateAll: number;
  estimateWithout: number;
  /** Leaving the week out flips the sign or more than halves the difference. */
  driven: boolean;
}

export interface CounterexamplesResultWithInfluence extends CounterexamplesResult {
  /** Leave-one-week-out check (an addition to the contract's shape); null with fewer than 3 weeks. */
  influence: WeekInfluence | null;
}

function diff(rows: ClaimDay[]): number {
  let se = 0;
  let ne = 0;
  let su = 0;
  let nu = 0;
  for (const r of rows) {
    if (r.exposed) {
      se += r.y;
      ne++;
    } else {
      su += r.y;
      nu++;
    }
  }
  return ne && nu ? se / ne - su / nu : NaN;
}

export const counterexamples: MethodDef<CounterexamplesResultWithInfluence> = {
  version: "counterexamples-lowo@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("counterexamples", raw, ["claim", "k", "from", "to"]);
    step("Reading the day table");
    const claim = claimDef(oneOf(p, "claim", CLAIMS, "short_sleep_fog"));
    const k = int(p, "k", 3, 1, 20);
    const [a, b] = d.window(p);
    step("Finding qualifying days");
    const rows = claimDays(d, claim, a, b);
    const exposed = rows.filter((r) => r.exposed);
    const other = rows.filter((r) => !r.exposed).map((r) => r.y);
    const ref = median(other);
    const scale = safeScale(other);
    const against = Number.isFinite(ref) ? exposed.filter((r) => claim.direction * (r.y - ref) <= 0) : [];
    step("Ranking the clearest counterexamples");
    const cov = (day: number) => {
      const c = d.raw("cov.sleep", day);
      return Number.isFinite(c) ? c : 0;
    };
    const ranked = [...against].sort((u, v) => cov(v.day) - cov(u.day) || Math.abs(v.y - ref) / scale - Math.abs(u.y - ref) / scale || v.day - u.day);
    const fy = (v: number) => formatValue(claim.outcome, d.unit(claim.outcome), v);
    const examples: CounterexamplesResult["examples"] = ranked.slice(0, k).map((r) => {
      const driverDay = claim.exposure === "alcohol" ? r.day - 1 : r.day;
      const driverValue = d.raw(claim.driver, driverDay);
      const why =
        claim.name === "short_sleep_fog"
          ? `A night of ${formatValue("sleep.asleep", "min", driverValue)} asleep was followed by an afternoon fog of ${fy(r.y)}, no higher than the usual ${fy(ref)} after longer nights.`
          : `After an alcohol tag the evening before, overnight HRV was ${fy(r.y)}, no lower than the usual ${fy(ref)} after alcohol-free evenings.`;
      return { date: isoDate(r.day), coverage: rd(cov(r.day), 3), values: { [claim.driver]: orNull(driverValue), [claim.outcome]: orNull(r.y) }, why };
    });

    // leave-one-week-out influence
    const weeks = [...new Set(rows.map((r) => weekStartOf(r.day)))];
    const all = diff(rows);
    let influence: WeekInfluence | null = null;
    if (weeks.length >= 3 && Number.isFinite(all)) {
      let best: { w: number; est: number } | null = null;
      for (const w of weeks) {
        const est = diff(rows.filter((r) => weekStartOf(r.day) !== w));
        if (!Number.isFinite(est)) continue;
        if (!best || Math.abs(est - all) > Math.abs(best.est - all)) best = { w, est };
      }
      if (best) {
        const driven = Math.sign(best.est) !== Math.sign(all) || Math.abs(best.est) < 0.5 * Math.abs(all);
        influence = { week: isoDate(best.w), estimateAll: rd(all, 3), estimateWithout: rd(best.est, 3), driven };
      }
    }
    const result: CounterexamplesResultWithInfluence = { claim: claim.name, examples, against: against.length, of: exposed.length, influence };
    const words = claim.name === "short_sleep_fog" ? "the short-sleep and fog link" : "the alcohol and HRV link";
    let summary = `${plural(against.length, "qualifying day")} of ${exposed.length} went against ${words}`;
    summary += examples.length ? `; the clearest was ${examples[0].date}` : "";
    if (influence?.driven) summary += `, and leaving out the week of ${influence.week} moves the difference from ${num(influence.estimateAll, 2)} to ${num(influence.estimateWithout, 2)}`;
    summary += ".";
    return { result, summary: summary[0].toUpperCase() + summary.slice(1), days: rows.length };
  },
};
