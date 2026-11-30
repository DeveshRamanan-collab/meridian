/**
 * pattern_search (PLAN.md 19.12, A9): earlier stretches whose shape resembles a query stretch.
 * Windows with less than 70% coverage are left out; small gaps are filled by interpolation; each
 * window and the query are z-normalised, so level does not matter, only shape. Every window is
 * scored by root-mean-square distance (what MASS computes), the closest non-overlapping
 * candidates are re-ranked by dynamic time warping inside a Sakoe–Chiba band (the timing
 * tolerance: about a day per week of query), and the best k are returned with that distance.
 */
import type { PatternSearchResult } from "../../contracts/engine";
import { isoDate, weekStartOf } from "../../util/tz";
import { checkParams, engineError, int, orNull, range, rd, str, type EngineData } from "../data";
import { lowerFirst, num } from "../format";
import { dtwBand, fillGaps, rmsDistance, zNormalize } from "../stats/shape";
import type { MethodDef } from "./common";

export const MIN_COVERAGE = 0.7;

export const patternSearch: MethodDef<PatternSearchResult> = {
  version: "pattern-search-znorm-dtw@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("pattern_search", raw, ["metric", "query", "k", "from", "to"]);
    step("Reading the day table");
    const metric = d.need(str(p, "metric", "sleep.onset"), "metric");
    const k = int(p, "k", 5, 1, 20);
    const lastMonday = weekStartOf(d.lastDay + 1) - 7;
    const [qa, qb] = p.query !== undefined ? range(p.query, "query") : [lastMonday, lastMonday + 6];
    const m = qb - qa + 1;
    if (m < 3 || m > 61) throw engineError("invalid_query", "The query stretch must be 3 to 61 days long.");
    const [a, b] = d.window(p, 365);
    const s = d.series(metric);
    const qv = Array.from({ length: m }, (_, i) => s(qa + i));
    const covered = (v: number[]) => v.filter(Number.isFinite).length / v.length;
    if (covered(qv) < MIN_COVERAGE) throw engineError("not_found", `The query stretch ${isoDate(qa)} to ${isoDate(qb)} has values on only ${qv.filter(Number.isFinite).length} of ${m} days.`);
    const qz = zNormalize(fillGaps(qv));

    step("Sliding the query window");
    const cands: { s: number; dist: number; z: Float64Array }[] = [];
    for (let st = a; st + m - 1 <= b; st++) {
      if (st + m - 1 >= qa && st <= qb) continue;
      const v = Array.from({ length: m }, (_, i) => s(st + i));
      if (covered(v) < MIN_COVERAGE) continue;
      const z = zNormalize(fillGaps(v));
      cands.push({ s: st, dist: rmsDistance(qz, z), z });
    }
    cands.sort((u, v) => u.dist - v.dist || v.s - u.s);
    const shortlist: typeof cands = [];
    for (const c of cands) {
      if (shortlist.length >= 4 * k) break;
      if (shortlist.some((x) => Math.abs(x.s - c.s) < m)) continue;
      shortlist.push(c);
    }
    step("Ranking matches");
    const band = Math.max(1, Math.round(m / 7));
    const ranked = shortlist.map((c) => ({ s: c.s, dist: dtwBand(qz, c.z, band) })).sort((u, v) => u.dist - v.dist || v.s - u.s);
    const picked = ranked.slice(0, k);
    const result: PatternSearchResult = {
      metric,
      query: { from: isoDate(qa), to: isoDate(qb), values: qv.map((v) => orNull(v)) },
      matches: picked.map(({ s: st, dist }) => ({
        from: isoDate(st),
        to: isoDate(st + m - 1),
        distance: rd(dist, 4),
        values: Array.from({ length: m }, (_, i) => orNull(s(st + i))),
      })),
    };
    const top = result.matches[0];
    const summary = top
      ? `The stretch whose ${lowerFirst(d.label(metric))} most resembled ${result.query.from} to ${result.query.to} in shape was ${top.from} to ${top.to} (distance ${num(top.distance, 2)} in standardised units), one of ${result.matches.length} close matches.`
      : `No stretch between ${isoDate(a)} and ${isoDate(b)} with enough data resembled ${result.query.from} to ${result.query.to}.`;
    return { result, summary, days: b - a + 1 };
  },
};
