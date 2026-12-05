/**
 * relate (A10, A41, A50, A49; NOTES LC1): does X go with Y. The relationship map's scan for one
 * pair: x and y compared at lags of 0 to maxLag days in both orders (x first, then y first), by the
 * rank correlation that allows for the weekday and for day-to-day autocorrelation, all the
 * comparisons one Benjamini–Hochberg family. A comparison is a link when it clears q ≤ 0.05 and
 * has matched-day support, and each link is exploratory until it reproduces on complete weeks
 * after the week it was first found: the same rules, code and promotion gate as the map
 * (relationships.ts), so a pair reads the same here as on the map, apart from the smaller family.
 *
 * One comparison is opened in full (the focus: the one asked for, else the strongest link, else
 * the strongest comparison): its days for the scatter, its matched days with every pair, the days
 * that found no match and why, the balance on what was matched, the pairs that went the other way
 * (best recorded first) and the leave-one-week-out check. Associations, never causes.
 */
import type { RelateComparison, RelateResult, PromotionState, RelationshipEdge } from "../../contracts/engine";
import { isoDate } from "../../util/tz";
import { checkParams, engineError, int, isNightly, rd, str, type EngineData } from "../data";
import { formatDelta, lowerFirst, num, plural, upperFirst } from "../format";
import type { MethodDef } from "./common";
import { linksOf, MAP_FDR, MAP_WINDOW_DAYS, matchedSupport, MIN_SCAN_DAYS, MIN_SCAN_PAIRS, prepared, scan, timingWords, windowStarts, type Ctx, type Test } from "./relationships";

function comparisonOf(t: Test): RelateComparison {
  return { x: t.x, y: t.y, lag: t.lag, rho: rd(t.a.rho, 4), low: rd(t.a.low, 4), high: rd(t.a.high, 4), p: rd(t.a.p, 8), q: rd(t.q, 8), n: t.a.n, nEff: rd(t.a.nEff, 1) };
}

export const relate: MethodDef<RelateResult> = {
  version: "relate-bh-matched-holdout@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("relate", raw, ["x", "y", "maxLag", "focus", "from", "to"]);
    step("Reading the day table");
    const x = d.need(str(p, "x", ""), "x");
    const y = d.need(str(p, "y", ""), "y");
    if (x === y) throw engineError("invalid_query", "x and y are the same column; pick two different ones.");
    const maxLag = int(p, "maxLag", 7, 0, 14);
    let focusAsked: { x: string; y: string; lag: number } | null = null;
    if (p.focus !== undefined) {
      const f = p.focus as { x?: unknown; y?: unknown; lag?: unknown } | null;
      if (!f || typeof f !== "object" || typeof f.x !== "string" || typeof f.y !== "string" || typeof f.lag !== "number" || !Number.isInteger(f.lag)) throw engineError("invalid_query", "Parameter focus must be { x, y, lag } naming one of the comparisons.");
      const pair = (f.x === x && f.y === y) || (f.x === y && f.y === x);
      if (!pair || f.lag < 0 || f.lag > maxLag || (f.lag === 0 && f.x !== x)) throw engineError("invalid_query", `The focus must be ${x} then ${y} at a lag of 0 to ${maxLag} days, or ${y} then ${x} at 1 to ${maxLag}.`);
      focusAsked = { x: f.x, y: f.y, lag: f.lag };
    }
    const fromGiven = p.from !== undefined;
    const [a0, b] = d.window(p, MAP_WINDOW_DAYS);
    const lower = fromGiven ? a0 : d.firstDay;
    const W = fromGiven ? b - a0 + 1 : MAP_WINDOW_DAYS;
    const a = windowStarts(lower, W, b);

    const cache = new Map<string, (day: number) => number>();
    const value = (col: string, day: number) => {
      let s = cache.get(col);
      if (!s) cache.set(col, (s = d.series(col)));
      return s(day);
    };
    const ctx: Ctx = { d, metric: y, variables: [x], maxLag, value };
    const family = `relate:${x}|${y}`;
    const ref = (col: string) => ({ column: col, label: d.label(col), unit: d.unit(col) });
    const lx = lowerFirst(d.label(x));
    const ly = lowerFirst(d.label(y));
    let both = 0;
    for (let day = a; day <= b; day++) if (Number.isFinite(value(x, day)) && Number.isFinite(value(y, day))) both++;

    const none = (why: string, comparisons: RelateComparison[] = []): { result: RelateResult; summary: string; days: number } => ({
      result: {
        x: ref(x),
        y: ref(y),
        window: { from: isoDate(a), to: isoDate(b) },
        maxLag,
        verdict: "no_clear_link",
        comparisons,
        edges: [],
        focus: { ...(focusAsked ?? { x, y, lag: 0 }), why },
        points: [],
        matched: null,
        promotion: { status: "none", found: null, holdout: null, family: { name: family, tests: comparisons.length, fdr: MAP_FDR }, words: why },
        maturity: "association",
      },
      summary: why,
      days: both,
    });
    if (b - a + 1 < MIN_SCAN_DAYS || both < MIN_SCAN_PAIRS) {
      return none(`There ${both === 1 ? "is" : "are"} ${plural(both, "day")} with both ${lx} and ${ly} from ${isoDate(a)} to ${isoDate(b)}; comparing them needs at least ${MIN_SCAN_PAIRS} such days in a window of ${MIN_SCAN_DAYS} days or more.`);
    }

    step("Comparing the two at each lag");
    const now = scan(ctx, a, b);
    const comparisons = now.tests.map(comparisonOf).sort((u, v) => u.lag - v.lag || (u.x === x ? -1 : 1));
    if (!now.tests.length) return none(`Too few days with both ${lx} and ${ly} at any lag of 0 to ${maxLag} days to compare them.`);

    const { edges, sig } = linksOf(ctx, now, a, b, lower, W, family, step);

    step("Opening the strongest comparison");
    const keyOf = (f: { x: string; y: string; lag: number }) => `${f.x}>${f.y}@${f.lag}`;
    const strongest = now.tests.reduce((u, w) => (w.a.p < u.a.p || (w.a.p === u.a.p && Math.abs(w.a.rho) > Math.abs(u.a.rho)) ? w : u));
    let focusTest: Test;
    let why: string;
    if (focusAsked) {
      const t = now.tests.find((t) => t.key === keyOf(focusAsked!));
      if (!t) return none(`Too few days with both ${lx} and ${ly} at that lag to compare them.`, comparisons);
      focusTest = t;
      why = "The comparison you chose.";
    } else if (edges.length) {
      focusTest = now.tests.find((t) => t.key === edges[0].key)!;
      why = edges.length === 1 ? "The only link between the two." : `The strongest of ${plural(edges.length, "link")} between the two.`;
    } else {
      focusTest = strongest;
      why = "No comparison is a link, so this is the strongest of them.";
    }
    const sign = Math.sign(focusTest.a.rho) || 1;
    const matched = (matchedSupport(ctx, focusTest, a, b, sign, true, true) as RelateResult["matched"]) ?? null;

    // the days its rho rests on: x on day e, y on day e + lag, both in the window
    const points: RelateResult["points"] = [];
    const px = prepared(ctx, focusTest.x, a, b);
    const py = prepared(ctx, focusTest.y, a, b);
    for (let i = 0; i + focusTest.lag < px.ranks.length && i + focusTest.lag < py.ranks.length; i++) {
      if (!Number.isFinite(px.ranks[i]) || !Number.isFinite(py.ranks[i + focusTest.lag])) continue;
      points.push({ date: isoDate(a + i), x: rd(value(focusTest.x, a + i), 3), y: rd(value(focusTest.y, a + i + focusTest.lag), 3) });
    }

    const edge = edges.find((e) => e.key === focusTest.key) ?? null;
    const isSig = sig.some((t) => t.key === focusTest.key);
    const promotion: PromotionState = edge
      ? { status: edge.status, found: edge.found, holdout: edge.holdout, family: { name: family, tests: now.tests.length, fdr: MAP_FDR }, words: edge.promotion }
      : {
          status: "none",
          found: null,
          holdout: null,
          family: { name: family, tests: now.tests.length, fdr: MAP_FDR },
          words: isSig
            ? `It cleared the false-discovery check across ${plural(now.tests.length, "comparison")} (q = ${num(focusTest.q, 3)}), but the matched days did not show a clear difference in the same direction, so it is not a link.`
            : `It did not clear the false-discovery check across ${plural(now.tests.length, "comparison")} (q = ${num(focusTest.q, 2)}, the threshold is ${MAP_FDR}).`,
        };
    const lead = edges[0] as RelationshipEdge | undefined;
    const verdict: RelateResult["verdict"] = lead ? (lead.rho > 0 ? "goes_with" : "goes_against") : "no_clear_link";
    const result: RelateResult = {
      x: ref(x),
      y: ref(y),
      window: { from: isoDate(a), to: isoDate(b) },
      maxLag,
      verdict,
      comparisons,
      edges,
      focus: { x: focusTest.x, y: focusTest.y, lag: focusTest.lag, why },
      points,
      matched,
      promotion,
      maturity: "association",
    };
    const range = `lags of 0 to ${maxLag} day${maxLag === 1 ? "" : "s"}`;
    let summary: string;
    if (lead) {
      const when = timingWords(isNightly(lead.x), isNightly(lead.y), lead.lag);
      const fd = (v: number) => formatDelta(lead.y, d.unit(lead.y), v);
      summary =
        `${upperFirst(lowerFirst(d.label(lead.x)))} went with ${lead.rho > 0 ? "more" : "less"} ${lowerFirst(d.label(lead.y))} ${when} (rank correlation ${num(lead.rho, 2)}, q = ${num(lead.q, 3)} across ${plural(now.tests.length, "comparison")}, ${range}), ` +
        `and matched days differed by ${fd(lead.matched.difference.estimate)} (95% interval ${fd(lead.matched.difference.low)} to ${fd(lead.matched.difference.high)}). ` +
        `${lead.status === "replicated" ? "It has reproduced on later weeks" : "It is exploratory until it reproduces on later weeks"}; an association, not a proven cause.`;
    } else {
      summary = `No comparison between ${lx} and ${ly} (${range}, ${isoDate(a)} to ${isoDate(b)}) cleared the false-discovery check with matched-day support; the strongest had a rank correlation of ${num(strongest.a.rho, 2)} (q = ${num(strongest.q, 2)}).`;
    }
    return { result, summary, days: both };
  },
};
