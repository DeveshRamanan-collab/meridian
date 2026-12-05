/**
 * relationship_map (PLAN.md 19.6 and 19.8; A10, A49): select a metric and unfold the variables
 * associated with it. Every other variable, from a different group of measures, is compared with
 * the metric at lags of 0 to maxLag days in both orders (the variable first, then the metric
 * first), by a rank correlation that allows for the weekday and for day-to-day autocorrelation
 * (stats/association.ts). All the comparisons of one map are one family for Benjamini–Hochberg.
 *
 * An association becomes an edge only when it clears q ≤ 0.05 *and* has matched-day support: days
 * in the top third of the earlier variable are matched, on the same weekday, with days in its
 * bottom third that were close in date and had a similar level of the later variable the day
 * before (so slow drifts and the day-to-day carry-over are not the difference); the mean paired
 * difference needs a 95% week-block bootstrap interval that excludes zero, in the same direction.
 * Each edge carries its matched days, the difference, the clearest counterexample and a
 * leave-one-week-out check.
 *
 * Each edge is **exploratory** until it reproduces on weeks it was not found on. The map is
 * stateless: it re-runs the same scan at the end of every earlier calendar week to find the first
 * week the edge was found (on the data up to that week only), runs the same test on each complete
 * week since, and hands both to the promotion gate (engine/promotion.ts), which says whether it is
 * **replicated**. So a snapshot always gives the same map, and the weeks used to find an edge are
 * never the weeks that confirm it. Associations are never worded as causes.
 */
import type { CanonicalUnit, IsoDate } from "../../contracts/types";
import type { MatchedDetail, RelationshipEdge, RelationshipMapResult, RelationshipMatched } from "../../contracts/engine";
import { quantileSorted } from "../../util/num";
import { createRng, hash32 } from "../../util/random";
import { isoDate, weekdayOf, weekStartOf } from "../../util/tz";
import { checkParams, int, isNightly, rd, str, strList, type EngineData } from "../data";
import { formatDelta, formatValue, lowerFirst, num, plural, upperFirst } from "../format";
import { PROMOTION_RULES, promotionGate, type HoldoutLook, type PromotionCandidate } from "../promotion";
import { lagAssociation, prepareSeries, type Association, type PreparedSeries } from "../stats/association";
import { weekBlockBootstrap } from "../stats/bootstrap";
import { gowerDistance, robustRange, type GowerFeature } from "../stats/gower";
import { benjaminiHochberg } from "../stats/multiplicity";
import type { MethodDef } from "./common";

/** The metrics a weekly broad search unfolds, when the frame has them (A49). */
export const DISCOVERY_METRICS = ["sleep.asleep", "sleep.onset", "sleep.deep", "hrv.night", "hr.resting", "hr.walking", "steps", "log.fog", "log.mood", "log.energy"];

/** Variables a map compares with its metric by default, plus every log column the frame has. */
export const MAP_VARIABLES = [
  "sleep.asleep",
  "sleep.onset",
  "sleep.wake",
  "sleep.deep",
  "sleep.rem",
  "sleep.efficiency",
  "hrv.night",
  "hr.resting",
  "hr.walking",
  "resp.night",
  "temp.wrist",
  "steps",
  "exercise.min",
  "energy.active",
  "daylight.min",
  "caffeine",
  "water",
  "mindful.min",
  "weight",
];

export const MAP_FDR = PROMOTION_RULES.fdr;
/** Default analysis window in days. */
export const MAP_WINDOW_DAYS = 365;
/** A scan needs this many days in its window. */
export const MIN_SCAN_DAYS = 56;
/** Pairs a lag needs in a scan, and in a holdout look. */
export const MIN_SCAN_PAIRS = 30;
export const MIN_HOLDOUT_PAIRS = 20;
/** Exposed days with a match needed for matched-day support. */
export const MIN_MATCHED_DAYS = 8;
const CALIPER = 0.2;
const CONTROLS_PER_DAY = 3;
const BOOT = 1000;

/**
 * The group a column belongs to. A map compares its metric only with variables of other groups:
 * deep sleep against time asleep, or steps against active energy, are parts of the same
 * measurement rather than findings. Each log rating and tag is a group of its own.
 */
export function groupOf(col: string): string {
  if (col.startsWith("log.")) return col;
  if (col.startsWith("sleep.")) return "sleep";
  if (col.startsWith("hrv") || col.startsWith("hr.") || col === "hr" || col === "vo2max") return "heart";
  if (col.startsWith("resp") || col.startsWith("spo2") || col.startsWith("temp.")) return "breathing";
  if (["steps", "steps.nonworkout", "distance", "flights", "exercise.min", "energy.active", "energy.basal", "stand.min", "stand.hours", "move.min", "effort"].includes(col) || col.startsWith("workout.")) return "activity";
  if (col === "daylight.min" || col.startsWith("audio.")) return "environment";
  if (["caffeine", "water", "alcohol", "energy.dietary"].includes(col)) return "nutrition";
  if (["weight", "bodyfat", "lean", "bmi"].includes(col)) return "body";
  if (col === "mindful.min") return "mind";
  if (col.startsWith("walk.")) return "mobility";
  return col;
}

export interface Test {
  key: string;
  variable: string;
  x: string;
  y: string;
  lag: number;
  a: Association;
  q: number;
}

export interface Scan {
  from: number;
  to: number;
  tests: Test[];
}

export interface Ctx {
  d: EngineData;
  metric: string;
  variables: string[];
  maxLag: number;
  /** Column values by day number. */
  value: (col: string, day: number) => number;
}

/** True when the column holds a logged tag (counted per day). */
function isTag(d: EngineData, col: string): boolean {
  return col.startsWith("log.") && d.unit(col) === "count";
}

export function prepared(ctx: Ctx, col: string, a: number, b: number): PreparedSeries {
  const v = new Float64Array(b - a + 1);
  for (let day = a; day <= b; day++) v[day - a] = ctx.value(col, day);
  return prepareSeries(v, a);
}

/** Every comparison of the map on [a, b], with Benjamini–Hochberg q-values over the ones that could be tested. */
export function scan(ctx: Ctx, a: number, b: number): Scan {
  const series = new Map<string, PreparedSeries>();
  const get = (col: string) => {
    let s = series.get(col);
    if (!s) series.set(col, (s = prepared(ctx, col, a, b)));
    return s;
  };
  const tests: Test[] = [];
  const m = get(ctx.metric);
  for (const v of ctx.variables) {
    const s = get(v);
    for (let lag = 0; lag <= ctx.maxLag; lag++) {
      const fwd = lagAssociation(s, m, lag);
      if (fwd.n >= MIN_SCAN_PAIRS && Number.isFinite(fwd.rho)) tests.push({ key: `${v}>${ctx.metric}@${lag}`, variable: v, x: v, y: ctx.metric, lag, a: fwd, q: 1 });
      if (lag === 0) continue;
      const back = lagAssociation(m, s, lag);
      if (back.n >= MIN_SCAN_PAIRS && Number.isFinite(back.rho)) tests.push({ key: `${ctx.metric}>${v}@${lag}`, variable: v, x: ctx.metric, y: v, lag, a: back, q: 1 });
    }
  }
  const q = benjaminiHochberg(tests.map((t) => t.a.p));
  tests.forEach((t, i) => (t.q = q[i]));
  return { from: a, to: b, tests };
}

// ───────────────────────────────────────────────────────────── matched days

interface Split {
  exposed: (v: number) => boolean;
  comparison: (v: number) => boolean;
  exposedWords: string;
  comparisonWords: string;
}

/** Top third against bottom third of the earlier variable; for two-valued columns (tags), one value against the other. */
function splitOf(d: EngineData, col: string, values: number[]): Split | null {
  const s = Float64Array.from(values).sort();
  const n = s.length;
  if (n < 6) return null;
  const lo = s[0];
  const hi = s[n - 1];
  const fv = (v: number) => formatValue(col, d.unit(col), v);
  const label = lowerFirst(d.label(col));
  if (lo === hi) return null;
  let distinct = 1;
  for (let i = 1; i < n && distinct < 3; i++) if (s[i] !== s[i - 1]) distinct++;
  if (distinct === 2) {
    if (isTag(d, col)) return { exposed: (v) => v === hi, comparison: (v) => v === lo, exposedWords: `${label} logged`, comparisonWords: "not logged" };
    return { exposed: (v) => v === hi, comparison: (v) => v === lo, exposedWords: `${label} of ${fv(hi)}`, comparisonWords: `${fv(lo)}` };
  }
  if (isTag(d, col)) return { exposed: (v) => v > 0, comparison: (v) => v === 0, exposedWords: `${label} logged`, comparisonWords: "not logged" };
  const third = Math.floor(n / 3);
  const cutHi = s[n - third];
  const cutLo = s[third - 1];
  const share = (f: (v: number) => boolean) => values.filter(f).length / n;
  if (cutHi > cutLo && share((v) => v >= cutHi) <= 0.45 && share((v) => v <= cutLo) <= 0.45) {
    return { exposed: (v) => v >= cutHi, comparison: (v) => v <= cutLo, exposedWords: `${label} in its top third (${fv(cutHi)} or more)`, comparisonWords: `its bottom third (${fv(cutLo)} or less)` };
  }
  const med = quantileSorted(s, 0.5);
  if (share((v) => v > med) >= 0.15 && share((v) => v <= med) >= 0.15) {
    return { exposed: (v) => v > med, comparison: (v) => v <= med, exposedWords: `${label} above its median of ${fv(med)}`, comparisonWords: "at or below it" };
  }
  return null;
}

interface Pairing {
  /** Outcome days (y's row) of each pair, and their outcomes. */
  treated: number[];
  control: number[];
  distance: number[];
}

/** What `matchPairs` needs: the outcome rows on each side and how to describe them. */
export interface PairInput {
  d: EngineData;
  value: (col: string, day: number) => number;
  /** Seeds the bootstrap. */
  seed: string;
  /** The outcome column, and the earlier column (for words and the pairs' x values). */
  x: string;
  y: string;
  lag: number;
  /** Outcome rows (y's day) of exposed and comparison days. */
  treated: number[];
  control: number[];
  /** The earlier value on an outcome row's exposure day (default: x, `lag` days before). */
  xAt?: (day: number) => number;
  exposureWords: string;
  comparisonWords: string;
  /** The counterexample's sentence for a pair (default: in terms of x's values). */
  why?: (treated: number, control: number, sign: number) => string;
  a: number;
  b: number;
  /** +1 when y is expected higher on exposed days, −1 lower. */
  sign: number;
  /** List the pairs, the counterexample and the influence check. */
  full: boolean;
  /** Also the unmatched days with reasons, the balance and the pairs that went the other way (Lab, NOTES LC1). */
  detail?: boolean;
}

/** Matched days for x on day e and y on day e + lag in [a, b]: the exposed and comparison outcome rows from the top and bottom thirds of x. */
export function matchedSupport(ctx: Ctx, t: Test, a: number, b: number, sign: number, full: boolean, detail = false): RelationshipMatched | MatchedDetail | null {
  const { d, value } = ctx;
  const xs: number[] = [];
  for (let e = a; e + t.lag <= b; e++) {
    const v = value(t.x, e);
    if (Number.isFinite(v)) xs.push(v);
  }
  const split = splitOf(d, t.x, xs);
  if (!split) return null;
  const treated: number[] = [];
  const control: number[] = [];
  for (let day = a + t.lag; day <= b; day++) {
    const xv = value(t.x, day - t.lag);
    const yv = value(t.y, day);
    if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
    if (split.exposed(xv)) treated.push(day);
    else if (split.comparison(xv)) control.push(day);
  }
  return matchPairs({ d, value, seed: `relationship_map|${t.key}|${a}|${b}`, x: t.x, y: t.y, lag: t.lag, treated, control, exposureWords: split.exposedWords, comparisonWords: split.comparisonWords, a, b, sign, full, detail });
}

/**
 * Pairs each exposed outcome row with up to three comparison rows on the same weekday, nearest on
 * calendar date and on y the day before the exposure (Gower distance within a caliper of 0.2),
 * and reads the mean paired difference with a week-block bootstrap interval.
 */
export function matchPairs(o: PairInput): RelationshipMatched | MatchedDetail {
  const { d, value, treated, control, a, b, sign } = o;
  const t = { x: o.x, y: o.y, lag: o.lag };
  const xAt = o.xAt ?? ((day: number) => value(t.x, day - t.lag));
  const before = (day: number) => value(t.y, day - t.lag - 1);
  const yr: number[] = [];
  for (let day = a; day <= b; day++) yr.push(value(t.y, day));
  const features: GowerFeature[] = [
    { kind: "numeric", range: Math.max(28, b - a + 1) },
    { kind: "numeric", range: robustRange(yr) },
  ];
  const vec = (day: number) => [day, before(day)];
  const cvecs = control.map(vec);
  const pairs: Pairing = { treated: [], control: [], distance: [] };
  const unmatched: { day: number; sameWeekday: number }[] = [];
  for (const tr of treated) {
    const tv = vec(tr);
    const wd = weekdayOf(tr);
    const cands: { c: number; dist: number }[] = [];
    let sameWeekday = 0;
    control.forEach((c, k) => {
      if (weekdayOf(c) !== wd) return;
      sameWeekday++;
      const dist = gowerDistance(tv, cvecs[k], features);
      if (Number.isFinite(dist) && dist <= CALIPER) cands.push({ c, dist });
    });
    if (!cands.length) unmatched.push({ day: tr, sameWeekday });
    cands.sort((u, v) => u.dist - v.dist || Math.abs(u.c - tr) - Math.abs(v.c - tr) || u.c - v.c);
    for (const { c, dist } of cands.slice(0, CONTROLS_PER_DAY)) {
      pairs.treated.push(tr);
      pairs.control.push(c);
      pairs.distance.push(dist);
    }
  }
  const diffs = pairs.treated.map((tr, i) => value(t.y, tr) - value(t.y, pairs.control[i]));
  const matchedDays = new Set(pairs.treated).size;
  const rng = createRng(hash32(o.seed));
  const boot = weekBlockBootstrap(pairs.treated, (items) => (items.length ? items.reduce((s, i) => s + diffs[i], 0) / items.length : NaN), rng, { B: BOOT });
  const ok = diffs.length > 0 && Number.isFinite(boot.low) && Number.isFinite(boot.high);
  const supports = ok && matchedDays >= MIN_MATCHED_DAYS && Math.sign(boot.estimate) === sign && (sign > 0 ? boot.low > 0 : boot.high < 0);
  const unit = d.unit(t.y);
  const against = diffs.filter((x) => sign * x < 0).length;
  const out: RelationshipMatched = {
    exposure: o.exposureWords,
    comparison: o.comparisonWords,
    exposedDays: treated.length,
    comparisonDays: control.length,
    matchedDays,
    pairs: [],
    difference: { estimate: ok ? rd(boot.estimate, 3) : 0, low: ok ? rd(boot.low, 3) : NaN, high: ok ? rd(boot.high, 3) : NaN, level: 0.95, unit },
    against,
    of: diffs.length,
    supports,
    counterexample: null,
    influence: null,
  };
  if (!o.full) return out;
  out.pairs = pairs.treated.map((tr, i) => {
    const c = pairs.control[i];
    return { treated: isoDate(tr), control: isoDate(c), distance: rd(pairs.distance[i], 4), xTreated: rd(xAt(tr), 3), xControl: rd(xAt(c), 3), yTreated: rd(value(t.y, tr), 3), yControl: rd(value(t.y, c), 3) };
  });
  const fy = (v: number) => formatValue(t.y, unit, v);
  const fx = (v: number) => formatValue(t.x, d.unit(t.x), v);
  const ly = lowerFirst(d.label(t.y));
  const why =
    o.why ??
    ((tr: number, c: number, sg: number) =>
      `On ${isoDate(tr)}, ${ly} was ${fy(value(t.y, tr))} after ${lowerFirst(d.label(t.x))} of ${fx(xAt(tr))}, ${sg > 0 ? "lower" : "higher"} than the ${fy(value(t.y, c))} of its matched day ${isoDate(c)} after ${fx(xAt(c))}.`);
  // the clearest counterexample: the pair that went furthest the other way, newest first on ties
  let worst = -1;
  diffs.forEach((x, i) => {
    if (sign * x >= 0) return;
    if (worst < 0 || sign * x < sign * diffs[worst] || (sign * x === sign * diffs[worst] && pairs.treated[i] > pairs.treated[worst])) worst = i;
  });
  if (worst >= 0) {
    const tr = pairs.treated[worst];
    const c = pairs.control[worst];
    out.counterexample = { treated: isoDate(tr), control: isoDate(c), yTreated: rd(value(t.y, tr), 3), yControl: rd(value(t.y, c), 3), why: why(tr, c, sign) };
  }
  // leave-one-week-out: the week whose removal moves the difference most
  const weeks = [...new Set(pairs.treated.map((tr) => weekStartOf(tr)))];
  const all = diffs.length ? diffs.reduce((s, x) => s + x, 0) / diffs.length : NaN;
  if (weeks.length >= 3 && Number.isFinite(all)) {
    let best: { w: number; est: number } | null = null;
    for (const w of weeks) {
      let s = 0;
      let k = 0;
      diffs.forEach((x, i) => {
        if (weekStartOf(pairs.treated[i]) !== w) {
          s += x;
          k++;
        }
      });
      if (!k) continue;
      const est = s / k;
      if (!best || Math.abs(est - all) > Math.abs(best.est - all)) best = { w, est };
    }
    if (best) out.influence = { week: isoDate(best.w), estimateAll: rd(all, 3), estimateWithout: rd(best.est, 3), driven: Math.sign(best.est) !== Math.sign(all) || Math.abs(best.est) < 0.5 * Math.abs(all) };
  }
  if (!o.detail) return out;
  // the days that found no match, why; the balance on what was matched; the pairs that went the other way
  const dayName = (day: number) => WEEKDAY_NAMES[weekdayOf(day)];
  const detail: MatchedDetail = {
    ...out,
    unmatched: unmatched.map(({ day, sameWeekday }) => ({
      date: isoDate(day),
      reason: sameWeekday
        ? `None of the ${plural(sameWeekday, `comparison ${dayName(day)}`)} was close enough in date and in ${ly} the day before.`
        : `There was no comparison day on a ${dayName(day)} to match it with.`,
    })),
    balance: balanceOf(treated, control, pairs, before, t.y),
    opposite: [],
  };
  const cov = coverageOf(d, t.y);
  detail.opposite = diffs
    .map((x, i) => ({ i, x, coverage: Math.min(cov(pairs.treated[i]), cov(pairs.control[i])) }))
    .filter((r) => sign * r.x < 0)
    .sort((u, v) => v.coverage - u.coverage || sign * u.x - sign * v.x || pairs.treated[v.i] - pairs.treated[u.i])
    .slice(0, 10)
    .map(({ i, coverage }) => {
      const tr = pairs.treated[i];
      const c = pairs.control[i];
      return { treated: isoDate(tr), control: isoDate(c), yTreated: rd(value(t.y, tr), 3), yControl: rd(value(t.y, c), 3), coverage: rd(coverage, 3), why: why(tr, c, sign) };
    });
  return detail;
}

const WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** How well a day of `col` was recorded, 0 to 1: the night's, the watch's or the phone's coverage; a logged value counts as fully recorded. */
function coverageOf(d: EngineData, col: string): (day: number) => number {
  const covCol = col.startsWith("log.") ? null : isNightly(col) ? "cov.sleep" : groupOf(col) === "heart" || groupOf(col) === "breathing" ? "cov.heart" : "cov.activity";
  if (!covCol || !d.has(covCol)) return () => 1;
  return (day) => {
    const v = d.raw(covCol, day);
    return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
  };
}

/** Balance on y the day before the exposure (the only covariate besides the weekday, which is exact, and the date). */
function balanceOf(treated: number[], control: number[], pairs: Pairing, before: (day: number) => number, y: string): MatchedDetail["balance"] {
  const stats = (days: number[]) => {
    const v = days.map(before).filter(Number.isFinite);
    const n = v.length;
    const m = n ? v.reduce((s, x) => s + x, 0) / n : NaN;
    const varr = n > 1 ? v.reduce((s, x) => s + (x - m) * (x - m), 0) / (n - 1) : 0;
    return { m, v: varr };
  };
  const tAll = stats(treated);
  const cAll = stats(control);
  const tM = stats(pairs.treated);
  const cM = stats(pairs.control);
  const pooled = Math.sqrt(((Number.isFinite(tAll.v) ? tAll.v : 0) + (Number.isFinite(cAll.v) ? cAll.v : 0)) / 2) || 1;
  return [{ covariate: `${y} the day before`, treatedMean: rd(tM.m, 3), controlMean: rd(cM.m, 3), smdBefore: rd((tAll.m - cAll.m) / pooled, 3), smdAfter: rd((tM.m - cM.m) / pooled, 3) }];
}

// ───────────────────────────────────────────────────────────── words

/** When y (on row d + lag) falls relative to x (on row d), in words; night rows are the night ending that morning. */
export function timingWords(xNight: boolean, yNight: boolean, lag: number): string {
  if (xNight === yNight) {
    const unit = xNight ? "night" : "day";
    return lag === 0 ? `the same ${unit}` : lag === 1 ? `the next ${unit}` : `${lag} ${unit}s later`;
  }
  if (!xNight && yNight) return lag === 0 ? "the night before" : lag === 1 ? "that night" : `the night ending ${lag} mornings later`;
  return lag === 0 ? "the day that followed" : lag === 1 ? "the next day" : `${lag + 1} days after the night`;
}

function edgeWords(d: EngineData, t: Test, m: RelationshipMatched, status: "exploratory" | "replicated"): string {
  const lx = d.label(t.x);
  const ly = lowerFirst(d.label(t.y));
  const when = timingWords(isNightly(t.x), isNightly(t.y), t.lag);
  const more = t.a.rho > 0 ? "more" : "less";
  const fd = (v: number) => formatDelta(t.y, d.unit(t.y), v);
  return (
    `${lx} on a ${isNightly(t.x) ? "night" : "day"} went with ${more} ${ly} ${when} (rank correlation ${num(t.a.rho, 2)}, allowing for the weekday). ` +
    `Compared with matched days, ${ly} differed by ${fd(m.difference.estimate)} after ${m.exposure} rather than ${m.comparison} (95% interval ${fd(m.difference.low)} to ${fd(m.difference.high)}). ` +
    `${status === "replicated" ? "It has reproduced on later weeks" : "It is exploratory until it reproduces on later weeks"}; it is an association, not a proven cause.`
  );
}

// ───────────────────────────────────────────────────────────── the method

/** The links among a scan's comparisons: those that clear the false-discovery check with matched-day support, each with the week it was first found and its holdout looks (shared by the map and `relate`). */
export function linksOf(ctx: Ctx, now: Scan, a: number, b: number, lower: number, W: number, family: string, step: (s: string) => void): { edges: RelationshipEdge[]; sig: Test[]; support: Map<string, RelationshipMatched | MatchedDetail | null> } {
  const { d } = ctx;
  step("Checking the strongest links on matched days");
  const sig = now.tests.filter((t) => t.q <= MAP_FDR);
  const support = new Map<string, RelationshipMatched | null>();
  for (const t of sig) support.set(t.key, matchedSupport(ctx, t, a, b, Math.sign(t.a.rho), true));
  const found = sig.filter((t) => support.get(t.key)?.supports);

  // the first earlier week each edge was found on, using only the data up to that week
  step("Finding the week each link was first found");
  const firstFound = new Map<string, { from: number; to: number; test: Test; tests: number }>();
  if (found.length) {
    const lastSunday = weekStartOf(b) + 6 <= b ? weekStartOf(b) + 6 : weekStartOf(b) - 1;
    const want = new Set(found.map((t) => t.key));
    for (let c = weekStartOf(a) + 6; c <= lastSunday && want.size; c += 7) {
      const s = windowStarts(lower, W, c);
      if (c - s + 1 < MIN_SCAN_DAYS) continue;
      const past = scan(ctx, s, c);
      for (const t of past.tests) {
        if (!want.has(t.key) || t.q > MAP_FDR) continue;
        const m = matchedSupport(ctx, t, s, c, Math.sign(t.a.rho), false);
        if (!m?.supports) continue;
        firstFound.set(t.key, { from: s, to: c, test: t, tests: past.tests.length });
        want.delete(t.key);
      }
    }
    for (const t of found) if (!firstFound.has(t.key)) firstFound.set(t.key, { from: a, to: b, test: t, tests: now.tests.length });
  }

  step("Checking each link on the weeks since it was found");
  const candidates: PromotionCandidate[] = found.map((t) => {
    const f = firstFound.get(t.key)!;
    const holdout: HoldoutLook[] = [];
    for (let w = 1; f.to + 7 * w <= b; w++) {
      const h0 = f.to + 1;
      const h1 = f.to + 7 * w;
      const ha = lagAssociation(prepared(ctx, t.x, h0, h1), prepared(ctx, t.y, h0, h1), t.lag, MIN_HOLDOUT_PAIRS);
      if (ha.n < MIN_HOLDOUT_PAIRS || !Number.isFinite(ha.rho)) continue;
      holdout.push({ from: isoDate(h0), to: isoDate(h1), weeks: w, days: ha.n, estimate: rd(ha.rho, 4), low: rd(ha.low, 4), high: rd(ha.high, 4), p: ha.p });
    }
    return {
      key: t.key,
      family,
      familySize: f.tests,
      estimate: f.test.a.rho,
      low: f.test.a.low,
      high: f.test.a.high,
      p: f.test.a.p,
      q: f.test.q,
      found: { from: isoDate(f.from), to: isoDate(f.to), weeks: Math.ceil((f.to - f.from + 1) / 7) },
      supported: true,
      holdout,
    };
  });
  const decisions = promotionGate(candidates);

  const edges: RelationshipEdge[] = found.map((t, i) => {
    const m = support.get(t.key)!;
    const dec = decisions[i];
    const cand = candidates[i];
    const status = dec.promoted ? "replicated" : "exploratory";
    return {
      key: t.key,
      variable: t.variable,
      x: t.x,
      y: t.y,
      lag: t.lag,
      rho: rd(t.a.rho, 4),
      low: rd(t.a.low, 4),
      high: rd(t.a.high, 4),
      p: rd(t.a.p, 8),
      q: rd(t.q, 8),
      n: t.a.n,
      nEff: rd(t.a.nEff, 1),
      matched: m,
      status,
      found: cand.found,
      holdout: dec.look
        ? { from: dec.look.from, to: dec.look.to, weeks: dec.look.weeks, days: dec.look.days, rho: rd(dec.look.estimate, 4), pOneSided: rd(dec.look.pOneSided, 8), level: rd(dec.look.level, 8), look: dec.look.number }
        : null,
      promotion: dec.words,
      words: edgeWords(d, t, m, status),
    };
  });
  edges.sort((u, v) => (u.status === v.status ? 0 : u.status === "replicated" ? -1 : 1) || u.q - v.q || Math.abs(v.rho) - Math.abs(u.rho) || (u.key < v.key ? -1 : 1));
  return { edges, sig, support };
}

export function windowStarts(lower: number, W: number, c: number): number {
  return Math.max(lower, c - W + 1);
}

export const relationshipMap: MethodDef<RelationshipMapResult> = {
  version: "relationship-map-bh-matched-holdout@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("relationship_map", raw, ["metric", "variables", "maxLag", "from", "to"]);
    step("Reading the day table");
    const metric = d.need(str(p, "metric", d.has("sleep.deep") ? "sleep.deep" : "sleep.asleep"), "metric");
    const maxLag = int(p, "maxLag", 7, 0, 14);
    const logCols = Object.keys(d.frame.columns).filter((c) => c.startsWith("log.")).sort();
    const asked = p.variables !== undefined;
    const pool = strList(p, "variables", [...MAP_VARIABLES.filter((c) => d.has(c)), ...logCols]);
    for (const v of pool) d.need(v, "variables");
    const skipped: RelationshipMapResult["skipped"] = [];
    const variables: string[] = [];
    for (const v of pool) {
      if (v === metric) continue;
      if (groupOf(v) === groupOf(metric)) {
        if (asked) skipped.push({ variable: v, reason: `${d.label(v)} is part of the same group of measures as ${lowerFirst(d.label(metric))}.` });
        continue;
      }
      variables.push(v);
    }
    const fromGiven = p.from !== undefined;
    const [a0, b] = d.window(p, MAP_WINDOW_DAYS);
    const lower = fromGiven ? a0 : d.firstDay;
    const W = fromGiven ? b - a0 + 1 : MAP_WINDOW_DAYS;
    const a = windowStarts(lower, W, b);

    // values by day, with the night rule (nights recorded under 60% are missing)
    const cache = new Map<string, (day: number) => number>();
    const value = (col: string, day: number) => {
      let s = cache.get(col);
      if (!s) cache.set(col, (s = d.series(col)));
      return s(day);
    };
    const ctx: Ctx = { d, metric, variables, maxLag, value };
    const unit: CanonicalUnit = d.unit(metric);
    const family = `map:${metric}`;
    const days = (() => {
      let n = 0;
      for (let day = a; day <= b; day++) if (Number.isFinite(value(metric, day))) n++;
      return n;
    })();
    const empty = (summary: string) => ({
      result: {
        metric,
        unit,
        window: { from: isoDate(a), to: isoDate(b) },
        maxLag,
        family,
        tests: 0,
        fdr: MAP_FDR,
        nodes: [],
        skipped,
        edges: [],
        unsupported: [],
        replication: replicationRule(),
        maturity: "association" as const,
      },
      summary,
      days,
    });
    if (b - a + 1 < MIN_SCAN_DAYS || days < MIN_SCAN_PAIRS) {
      return empty(`There are ${plural(days, "day")} of ${lowerFirst(d.label(metric))} from ${isoDate(a)} to ${isoDate(b)}; a relationship map needs at least ${MIN_SCAN_DAYS} days of data, so nothing is drawn yet.`);
    }

    step("Comparing each variable at each lag");
    const now = scan(ctx, a, b);
    for (const v of variables) if (!now.tests.some((t) => t.variable === v)) skipped.push({ variable: v, reason: `Too few days with both ${lowerFirst(d.label(v))} and ${lowerFirst(d.label(metric))} to compare.` });

    const { edges, sig, support } = linksOf(ctx, now, a, b, lower, W, family, step);

    const unsupported: RelationshipMapResult["unsupported"] = sig
      .filter((t) => !support.get(t.key)?.supports)
      .map((t) => {
        const m = support.get(t.key) ?? null;
        return {
          key: t.key,
          x: t.x,
          y: t.y,
          lag: t.lag,
          rho: rd(t.a.rho, 4),
          q: rd(t.q, 8),
          difference: m ? m.difference : null,
          reason: !m
            ? `${d.label(t.x)} does not vary enough to compare days high and low in it.`
            : m.matchedDays < MIN_MATCHED_DAYS
              ? `Only ${plural(m.matchedDays, "exposed day")} found a close match.`
              : `The matched days did not show a clear difference in the same direction.`,
        };
      });

    const nodes: RelationshipMapResult["nodes"] = variables.map((v) => {
      const ts = now.tests.filter((t) => t.variable === v);
      const strongest = ts.length ? ts.reduce((u, w) => (w.a.p < u.a.p || (w.a.p === u.a.p && Math.abs(w.a.rho) > Math.abs(u.a.rho)) ? w : u)) : null;
      let n = 0;
      for (let day = a; day <= b; day++) if (Number.isFinite(value(v, day))) n++;
      const e = edges.filter((x) => x.variable === v);
      return {
        variable: v,
        label: d.label(v),
        group: groupOf(v),
        days: n,
        strongest: strongest ? { x: strongest.x, y: strongest.y, lag: strongest.lag, rho: rd(strongest.a.rho, 4), q: rd(strongest.q, 8) } : null,
        edge: e.length ? (e.some((x) => x.status === "replicated") ? "replicated" : "exploratory") : "none",
      };
    });

    const result: RelationshipMapResult = {
      metric,
      unit,
      window: { from: isoDate(a), to: isoDate(b) },
      maxLag,
      family,
      tests: now.tests.length,
      fdr: MAP_FDR,
      nodes,
      skipped,
      edges,
      unsupported,
      replication: replicationRule(),
      maturity: "association",
    };
    const lm = lowerFirst(d.label(metric));
    const range = `lags of 0 to ${maxLag} day${maxLag === 1 ? "" : "s"}`;
    let summary: string;
    if (!edges.length) {
      summary = `None of the ${now.tests.length} comparisons between ${lm} and ${plural(variables.length, "other variable")} (${range}, ${isoDate(a)} to ${isoDate(b)}) cleared the false-discovery threshold with matched-day support, so the map has no links.`;
    } else {
      const rep = edges.filter((e) => e.status === "replicated").length;
      const names = edges.slice(0, 3).map((e) => `${lowerFirst(d.label(e.variable))} (${e.status})`);
      summary =
        `${upperFirst(lm)} has ${plural(edges.length, "link")} that cleared the false-discovery threshold across ${now.tests.length} comparisons (${range}) with matched-day support: ${names.join(", ")}${edges.length > 3 ? ", and more" : ""}. ` +
        `${rep === edges.length ? (rep === 1 ? "It has" : "All have") : rep ? `${rep} of them have` : "None has yet"} reproduced on weeks after ${edges.length === 1 ? "it was" : "they were"} found. These are associations, not proven causes.`;
    }
    return { result, summary, days };
  },
};

function replicationRule(): RelationshipMapResult["replication"] {
  return {
    fdr: MAP_FDR,
    level: PROMOTION_RULES.level,
    minHoldoutWeeks: PROMOTION_RULES.minHoldoutWeeks,
    rule:
      "A link is exploratory until the same comparison, run only on complete weeks after the week it was first found, goes the same way again: once the holdout has 4 weeks it is checked every week, each check at a smaller share of a 2.5% error budget, so weekly checking cannot add up to more.",
  };
}
