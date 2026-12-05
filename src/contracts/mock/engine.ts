/**
 * The engine methods, computed on the mock's day table. The statistics are simple but
 * honest: they run on the same columns the facts use, so the planted patterns show up (the
 * resting-HR change point, short nights and fog, alcohol and HRV). Results are stored by id so
 * `evidence.receipt("r:engine:…")` resolves and `reproduce` can recompute them.
 */
import type { EngineClient, EngineMethod, EngineResult, Handle } from "../clients";
import type {
  AnaloguesResult,
  BacktestResult,
  BaselineResult,
  ChangepointsResult,
  CohortCountResult,
  CohortFilter,
  CompetingExplanation,
  CompetingExplanationsResult,
  CounterexamplesResult,
  DecomposeChangeResult,
  EngineResultMap,
  Interval,
  LagScanResult,
  LookalikesResult,
  MatchedDaysResult,
  OverlapResult,
  PatternSearchResult,
  RelationshipEdge,
  RelationshipMapResult,
  ResponseCurveResult,
  RobustnessResult,
  SubgroupGroup,
  SubgroupsResult,
  TrendResult,
  WithinBetweenResult,
} from "../engine";
import type { CanonicalUnit, EvidenceReceipt, IsoDate, ReproduceResult } from "../types";
import { dayStartUtc, isoDate, weekdayOf, weekStartOf } from "../../util/tz";
import { MAD_TO_SD, mad, median, normCdf, quantile } from "../../util/num";
import { smoothCurve } from "../../engine/stats/loess";
import { groupOf, MAP_VARIABLES } from "../../engine/methods/relationships";
import type { DayFrame } from "../../engine/frame";
import { runEngine } from "../../engine/run";
import { createRng, hash32 } from "../../util/random";
import { COLUMN_BY_ID, VERSIONS } from "./catalog";
import { snapKey, type SnapView } from "./data";
import { format, formatDelta, SHORT_NIGHT_MIN, type Evidence } from "./facts";
import { coreError, createHandle, delay, fixed, formatDuration, groupThousands, hex8, parseDateOrThrow, weekdayName } from "./util";
import { lowerLabel } from "../../util/format";

export const ENGINE_VERSION = "mock-engine@1";

export const ENGINE_METHODS: EngineMethod[] = [
  "matched_days",
  "analogues",
  "lag_scan",
  "changepoints",
  "decompose_change",
  "within_between",
  "robustness",
  "counterexamples",
  "response_curve",
  "pattern_search",
  "cohort_count",
  "backtest",
  "baseline",
  "trend",
  "lookalikes",
  "relationship_map",
  "subgroups",
  "overlap",
  "competing_explanations",
  "compare_days",
  "relate",
];

const STEPS: Record<EngineMethod, string[]> = {
  matched_days: ["Reading the day table", "Finding exposed days", "Matching each exposed day with a similar day", "Estimating the difference"],
  analogues: ["Reading the day table", "Scaling the features", "Finding the closest days", "Summarising what followed"],
  lag_scan: ["Reading the day table", "Correlating each lag", "Correcting for the number of lags"],
  changepoints: ["Reading the day table", "Searching for shifts in level", "Summarising the segments"],
  decompose_change: ["Reading the day table", "Comparing the two windows", "Splitting the change into parts"],
  within_between: ["Reading the day table", "Grouping days into weeks", "Fitting within-week and between-week slopes"],
  robustness: ["Reading the day table", "Re-running the claim under each specification", "Counting agreement"],
  counterexamples: ["Reading the day table", "Finding qualifying days", "Ranking the clearest counterexamples"],
  response_curve: ["Reading the day table", "Binning the driver", "Classifying the shape", "Smoothing the curve"],
  pattern_search: ["Reading the day table", "Sliding the query window", "Ranking matches"],
  cohort_count: ["Reading the day table", "Applying the filters"],
  backtest: ["Reading the day table", "Forecasting each held-out day", "Scoring against the simple baseline"],
  baseline: ["Reading the day table", "Computing the median and spread"],
  trend: ["Reading the day table", "Fitting the Theil–Sen slope", "Testing for a monotone trend"],
  lookalikes: ["Reading the day table", "Scaling the features", "Ranking look-alikes"],
  relationship_map: ["Reading the day table", "Comparing each variable at each lag", "Checking the strongest links on matched days", "Checking each link on later weeks"],
  subgroups: ["Reading the day table", "Splitting the days into subgroups", "Estimating each subgroup and the interactions"],
  overlap: ["Reading the day table", "Judging each condition on each day", "Summarising the outcome in each intersection"],
  competing_explanations: ["Reading the day table", "Estimating each candidate's effect", "Splitting the change"],
  compare_days: ["Reading the day table", "Finding the days of each group", "Summing up each group", "Comparing the two groups"],
  relate: ["Reading the day table", "Comparing the two at each lag", "Checking the links on matched days and later weeks", "Opening the strongest comparison"],
};

const METHOD_WORDS: Record<EngineMethod, string> = {
  matched_days: "Each exposed day is paired with the most similar unexposed day (same weekday preferred, closest covariates); the effect is the mean paired difference with a block-bootstrap interval.",
  analogues: "Days are compared on scaled features; the closest past days and what followed them are listed.",
  lag_scan: "Spearman correlation of the driver on day d with the outcome on day d + lag, with Benjamini–Hochberg correction across lags.",
  changepoints: "Binary segmentation of the daily values: a split is kept when the standardised difference in level exceeds the threshold.",
  decompose_change: "The change between two windows is split into named parts; whatever the parts do not explain is the residual.",
  within_between: "Slopes of the outcome on the driver within weeks (deviations from each week's mean) and between weeks (weekly means).",
  robustness: "The claim is re-estimated under every combination of reasonable choices; the verdict counts how many agree.",
  counterexamples: "Qualifying days whose outcome went against the claim, best-recorded first.",
  response_curve: "The driver is cut into equal-count bins; each point is the bin's mean outcome with a 95% interval. A smooth curve runs only across the observed range, with an 80% band for a single day.",
  pattern_search: "Every window of the same length is compared with the query window by scaled distance; the closest non-overlapping windows are listed.",
  cohort_count: "Days in the window that pass every filter.",
  backtest: "Each held-out day is forecast from the days before it and compared with a simple baseline forecast.",
  baseline: "Median and 1.4826 × MAD of the daily values in the window.",
  trend: "Theil–Sen slope of the daily values with a Mann–Kendall test.",
  lookalikes: "Nights, days or workouts compared on scaled features; similarity is 1 / (1 + distance).",
  relationship_map:
    "The chosen measure is compared with each other measure at each lag by Spearman correlation, corrected across all the map's comparisons with Benjamini–Hochberg; a link needs a clear matched difference too. The mock checks reproduction on the last third of the window only.",
  subgroups: "The outcome after the exposure against other days within each subgroup, and how much that difference changes between the two subgroups.",
  overlap: "Each day is placed in exactly one combination of the chosen conditions; days where a condition cannot be judged are listed apart.",
  competing_explanations: "Each candidate's effect times how much it changed between the windows; the parts and the unexplained rest add up to the change.",
  compare_days: "The measure on one or two sets of days, read a set number of days later, with intervals from resampling whole weeks. The demo runs the real engine for this method.",
  relate: "The two measures at each lag in both orders, corrected together for false discoveries, with matched days and a check on later weeks. The demo runs the real engine for this method.",
};

interface Table {
  d0: number;
  d1: number;
  cols: Record<string, Float64Array>;
}

interface Ctx {
  ev: Evidence;
  t: Table;
  snap: SnapView;
  /** Last complete day in the snapshot. */
  last: number;
  baselineDays: number;
  col(id: string): Float64Array;
  v(id: string, day: number): number;
  window(p: { from?: unknown; to?: unknown }, days?: number): { a: number; b: number };
}

interface Stored {
  result: EngineResult;
  params: Record<string, unknown>;
  snap: SnapView;
  days: number;
}

// ───────────────────────────────────────────────────────────── small statistics

function finiteVals(xs: number[]): number[] {
  return xs.filter((x) => Number.isFinite(x));
}

function meanOf(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return xs.length ? s / xs.length : NaN;
}

function sdOf(xs: number[]): number {
  if (xs.length < 2) return NaN;
  const m = meanOf(xs);
  let s = 0;
  for (const x of xs) s += (x - m) ** 2;
  return Math.sqrt(s / (xs.length - 1));
}

function robustScale(xs: number[]): number {
  const f = finiteVals(xs);
  const s = MAD_TO_SD * mad(f);
  if (s > 0) return s;
  const sd = sdOf(f);
  return sd > 0 ? sd : 1;
}

function rankArr(xs: number[]): number[] {
  const idx = xs.map((_, i) => i).sort((a, b) => xs[a]! - xs[b]!);
  const out = new Array<number>(xs.length);
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && xs[idx[j + 1]!] === xs[idx[i]!]) j++;
    for (let k = i; k <= j; k++) out[idx[k]!] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return out;
}

function pearson(x: number[], y: number[]): number {
  const mx = meanOf(x);
  const my = meanOf(y);
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < x.length; i++) {
    sxy += (x[i]! - mx) * (y[i]! - my);
    sxx += (x[i]! - mx) ** 2;
    syy += (y[i]! - my) ** 2;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
}

function spearman(x: number[], y: number[]): number {
  return pearson(rankArr(x), rankArr(y));
}

/** Two-sided p for a correlation, from the Fisher z approximation. */
function corrP(r: number, n: number): number {
  if (n < 4) return 1;
  const z = Math.atanh(Math.max(-0.999999, Math.min(0.999999, r))) * Math.sqrt(n - 3);
  return 2 * (1 - normCdf(Math.abs(z)));
}

function bh(ps: number[]): number[] {
  const n = ps.length;
  const order = ps.map((_, i) => i).sort((a, b) => ps[b]! - ps[a]!);
  const q = new Array<number>(n);
  let min = 1;
  order.forEach((i, k) => {
    const rank = n - k;
    min = Math.min(min, (ps[i]! * n) / rank);
    q[i] = min;
  });
  return q;
}

function ols(x: number[], y: number[]): Interval {
  const n = x.length;
  const mx = meanOf(x);
  const my = meanOf(y);
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (x[i]! - mx) ** 2;
    sxy += (x[i]! - mx) * (y[i]! - my);
  }
  const b = sxx > 0 ? sxy / sxx : 0;
  let rss = 0;
  for (let i = 0; i < n; i++) rss += (y[i]! - my - b * (x[i]! - mx)) ** 2;
  const se = n > 2 && sxx > 0 ? Math.sqrt(rss / (n - 2) / sxx) : 0;
  return { estimate: b, low: b - 1.96 * se, high: b + 1.96 * se, level: 0.95 };
}

function round(x: number, digits = 3): number {
  if (!Number.isFinite(x)) return x;
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}

function nullable(x: number): number | null {
  return Number.isFinite(x) ? round(x) : null;
}

function unitOf(col: string): CanonicalUnit {
  return COLUMN_BY_ID.get(col)?.unit ?? "none";
}

function labelOf(col: string): string {
  return COLUMN_BY_ID.get(col)?.label ?? col;
}

// ───────────────────────────────────────────────────────────── the engine

export class MockEngine implements EngineClient {
  private readonly stored = new Map<string, Stored>();
  private seq = 0;

  constructor(
    private readonly ev: Evidence,
    private readonly snapFor: (id?: string) => SnapView,
    private readonly baselineDays: () => number,
    private readonly stepMs: () => number,
  ) {}

  run<T = unknown>(method: EngineMethod, params: Record<string, unknown>, opts?: { snapshot?: string }): Handle<EngineResult<T>, { step: string }> {
    const handleId = `run:${method}:${++this.seq}`;
    return createHandle<EngineResult<T>, { step: string }>(handleId, async ({ emit, cancelled, signalCancelled }) => {
      if (!ENGINE_METHODS.includes(method)) throw coreError("invalid_query", `Unknown engine method ${String(method)}.`);
      const p = params && typeof params === "object" ? params : {};
      const snap = this.snapFor(opts?.snapshot);
      const steps = STEPS[method];
      for (let i = 0; i < steps.length - 1; i++) {
        emit({ step: steps[i]! });
        await delay(this.stepMs());
        if (cancelled()) throw signalCancelled();
      }
      emit({ step: steps[steps.length - 1]! });
      const out = this.compute(method, p, snap);
      await delay(this.stepMs());
      if (cancelled()) throw signalCancelled();
      return out as EngineResult<T>;
    });
  }

  /** Synchronous computation; stores the result so its receipt resolves. */
  compute(method: EngineMethod, params: Record<string, unknown>, snap: SnapView): EngineResult {
    const ctx = this.ctx(snap);
    const { result, summary, days } = this.dispatch(method, params, ctx);
    const id = `r:engine:${method}:${hex8(hash32(`${method}|${stableJson(params)}|${snapKey(snap)}|${this.baselineDays()}`))}`;
    const out: EngineResult = { id, method, snapshot: snap.id, version: ENGINE_VERSION, result, summary };
    this.stored.set(id, { result: out, params, snap, days });
    return out;
  }

  has(id: string): boolean {
    return this.stored.has(id);
  }

  receipt(id: string): EvidenceReceipt {
    const s = this.stored.get(id);
    if (!s) throw coreError("not_found", `No engine result ${id}. Engine receipts exist once the method has run.`);
    const r = s.result;
    return {
      id,
      title: `${labelMethod(r.method)}: ${r.summary}`,
      formulaWords: METHOD_WORDS[r.method],
      sources: [{ label: "Day table", records: s.days }],
      recordCount: s.days,
      distinctDays: s.days,
      coverageByDay: [],
      exclusions: [],
      snapshot: r.snapshot,
      versions: { ...VERSIONS, method: ENGINE_VERSION },
      query: { method: r.method, params: s.params },
    };
  }

  reproduce(id: string): ReproduceResult {
    const s = this.stored.get(id);
    if (!s) throw coreError("not_found", `No engine result ${id}.`);
    const before = stableJson(s.result.result);
    const again = this.compute(s.result.method, s.params, s.snap);
    const after = stableJson(again.result);
    return { receipt: id, identical: before === after, before: s.result.summary, after: again.summary };
  }

  private ctx(snap: SnapView): Ctx {
    const t = this.ev.fullTable(snap) as Table;
    const z = this.ev.data.zone();
    let last = t.d1;
    while (last > t.d0 && dayStartUtc(z, last + 1) > snap.end) last--;
    const col = (id: string): Float64Array => {
      const c = t.cols[id];
      if (!c) throw coreError("invalid_query", `Unknown day-table column ${String(id)}.`);
      return c;
    };
    return {
      ev: this.ev,
      t,
      snap,
      last,
      baselineDays: this.baselineDays(),
      col,
      v: (id, day) => (day >= t.d0 && day <= t.d1 ? col(id)[day - t.d0]! : NaN),
      window: (p, days = 180) => {
        const b = p.to !== undefined ? Math.min(parseDateOrThrow(p.to, "to"), last) : last;
        const a = p.from !== undefined ? Math.max(parseDateOrThrow(p.from, "from"), t.d0) : Math.max(t.d0, b - days + 1);
        if (a > b) throw coreError("invalid_query", "The window is empty: `from` is after `to` or outside the data.");
        return { a, b };
      },
    };
  }

  private dispatch(method: EngineMethod, p: Record<string, unknown>, c: Ctx): { result: EngineResultMap[EngineMethod]; summary: string; days: number } {
    switch (method) {
      case "matched_days":
        return matchedDays(p, c);
      case "analogues":
        return analogues(p, c);
      case "lag_scan":
        return lagScan(p, c);
      case "changepoints":
        return changepoints(p, c);
      case "decompose_change":
        return decomposeChange(p, c);
      case "within_between":
        return withinBetween(p, c);
      case "robustness":
        return robustness(p, c);
      case "counterexamples":
        return counterexamples(p, c);
      case "response_curve":
        return responseCurve(p, c);
      case "pattern_search":
        return patternSearch(p, c);
      case "cohort_count":
        return cohortCount(p, c);
      case "backtest":
        return backtest(p, c);
      case "baseline":
        return baseline(p, c, this.ev);
      case "trend":
        return trend(p, c);
      case "lookalikes":
        return lookalikes(p, c, this.ev);
      case "relationship_map":
        return relationshipMap(p, c);
      case "subgroups":
        return subgroups(p, c);
      case "overlap":
        return overlapDays(p, c);
      case "competing_explanations":
        return competingExplanations(p, c);
      case "compare_days":
      case "relate":
        return realEngine(method, p, c);
    }
  }
}

// ───────────────────────────────────────────────────────────── the real engine on the demo's table

const FRAMES = new WeakMap<Table, DayFrame>();

/** The demo's day table as the engine's frame (columns shared, not copied). */
function frameOf(t: Table): DayFrame {
  let f = FRAMES.get(t);
  if (!f) {
    const dates: IsoDate[] = [];
    for (let d = t.d0; d <= t.d1; d++) dates.push(isoDate(d));
    const info: DayFrame["info"] = {};
    for (const id of Object.keys(t.cols)) {
      const c = COLUMN_BY_ID.get(id);
      if (c) info[id] = { label: c.label, unit: c.unit, maturity: c.maturity };
    }
    f = { firstDay: t.d0, dates, columns: t.cols, info };
    FRAMES.set(t, f);
  }
  return f;
}

/** The Lab's methods (NOTES LC1) run the real engine on the demo's day table, so the demo answers as the app does. */
function realEngine(method: "compare_days" | "relate", p: Record<string, unknown>, c: Ctx): { result: EngineResultMap[EngineMethod]; summary: string; days: number } {
  const bd = c.baselineDays === 28 || c.baselineDays === 90 ? c.baselineDays : 60;
  const out = runEngine(frameOf(c.t), method, p, { lastDay: isoDate(c.last), zone: c.ev.data.zone(), baselineDays: bd });
  return { result: out.result, summary: out.summary, days: out.days };
}

function labelMethod(m: EngineMethod): string {
  const s = m.replace(/_/g, " ");
  return s[0]!.toUpperCase() + s.slice(1);
}

function stableJson(x: unknown): string {
  return JSON.stringify(x, (_k, v: unknown) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      return Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));
    }
    if (typeof v === "number" && !Number.isFinite(v)) return String(v);
    return v;
  });
}

function str(p: Record<string, unknown>, key: string, dflt: string): string {
  const v = p[key];
  if (v === undefined) return dflt;
  if (typeof v !== "string" || !v) throw coreError("invalid_query", `Parameter ${key} must be a non-empty string.`);
  return v;
}

function int(p: Record<string, unknown>, key: string, dflt: number, lo: number, hi: number): number {
  const v = p[key];
  if (v === undefined) return dflt;
  if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) throw coreError("invalid_query", `Parameter ${key} must be a whole number from ${lo} to ${hi}.`);
  return v;
}

function column(c: Ctx, p: Record<string, unknown>, key: string, dflt: string): string {
  const id = str(p, key, dflt);
  c.col(id);
  return id;
}

/** Display a value of a column the way facts do. */
function show(ev: Evidence | null, col: string, v: number): string {
  const def = ev?.weekDef(col);
  if (def) return `${format(def.fmt, v)}${def.unitWord}`;
  const u = unitOf(col);
  if (u === "min") return formatDuration(v);
  return Math.abs(v) >= 100 ? groupThousands(v) : fixed(v, 1);
}

function showDelta(ev: Evidence | null, col: string, d: number): string {
  const def = ev?.weekDef(col);
  if (def) return `${formatDelta(def.fmt, d)}${def.unitWord}`;
  return `${d >= 0 ? "+" : "−"}${fixed(Math.abs(d), 1)}`;
}

// ───────────────────────────────────────────────────────────── matched days

function exposureOf(c: Ctx, exposure: string): { rule: string; on: (d: number) => boolean | null } {
  if (exposure === "alcohol") return { rule: "alcohol tag on the evening before", on: (d) => (c.v("log.alcohol", d - 1) > 0 ? true : false) };
  if (exposure === "short_sleep") {
    return {
      rule: `night under ${formatDuration(SHORT_NIGHT_MIN)} asleep, well recorded`,
      on: (d) => {
        const sl = c.v("sleep.asleep", d);
        if (!Number.isFinite(sl) || !(c.v("cov.sleep", d) >= 0.6)) return null;
        return sl < SHORT_NIGHT_MIN;
      },
    };
  }
  c.col(exposure);
  return {
    rule: `${labelOf(exposure)} above its window median`,
    on: (() => {
      let med = NaN;
      return (d: number) => {
        const x = c.v(exposure, d);
        if (!Number.isFinite(x)) return null;
        if (Number.isNaN(med)) {
          const all: number[] = [];
          for (let k = c.t.d0; k <= c.last; k++) all.push(c.v(exposure, k));
          med = median(finiteVals(all));
        }
        return x > med;
      };
    })(),
  };
}

function matchedDays(p: Record<string, unknown>, c: Ctx) {
  const exposure = str(p, "exposure", "alcohol");
  const outcome = column(c, p, "outcome", exposure === "short_sleep" ? "log.fog" : "hrv.night");
  const matchOnRaw = p.matchOn;
  const matchOn = Array.isArray(matchOnRaw) ? matchOnRaw.map(String) : ["weekday", "exercise.min"];
  for (const m of matchOn) if (m !== "weekday") c.col(m);
  const { a, b } = c.window(p);
  const ex = exposureOf(c, exposure);
  const treated: number[] = [];
  const control: number[] = [];
  for (let d = a; d <= b; d++) {
    const y = c.v(outcome, d);
    const e = ex.on(d);
    if (!Number.isFinite(y) || e === null) continue;
    (e ? treated : control).push(d);
  }
  const covs = matchOn.filter((m) => m !== "weekday");
  const scale = new Map(covs.map((m) => [m, robustScale([...treated, ...control].map((d) => c.v(m, d - 1)))]));
  const dist = (x: number, y: number): number => {
    let s = matchOn.includes("weekday") && weekdayOf(x) !== weekdayOf(y) ? 1 : 0;
    for (const m of covs) {
      const dx = (c.v(m, x - 1) - c.v(m, y - 1)) / scale.get(m)!;
      s += Number.isFinite(dx) ? dx * dx : 1;
    }
    return Math.sqrt(s);
  };
  const pairs: MatchedDaysResult["pairs"] = [];
  for (const d of treated) {
    let best = -1;
    let bd = Infinity;
    for (const k of control) {
      const dd = dist(d, k);
      if (dd < bd || (dd === bd && Math.abs(k - d) < Math.abs(best - d))) {
        bd = dd;
        best = k;
      }
    }
    if (best >= 0) pairs.push({ treated: isoDate(d), control: isoDate(best), distance: round(bd), outcomeTreated: round(c.v(outcome, d)), outcomeControl: round(c.v(outcome, best)) });
  }
  const diffs = pairs.map((x) => x.outcomeTreated - x.outcomeControl);
  const est = meanOf(diffs);
  const rng = createRng(`engine|matched_days|${exposure}|${outcome}|${a}|${b}`);
  const boots: number[] = [];
  for (let r = 0; r < 400 && diffs.length; r++) {
    let s = 0;
    for (let i = 0; i < diffs.length; i++) s += diffs[rng.int(diffs.length)]!;
    boots.push(s / diffs.length);
  }
  const balance: MatchedDaysResult["balance"] = covs.map((m) => {
    const tv = finiteVals(treated.map((d) => c.v(m, d - 1)));
    const cv = finiteVals(control.map((d) => c.v(m, d - 1)));
    const mv = finiteVals(pairs.map((x) => c.v(m, parseDateOrThrow(x.control, "control") - 1)));
    const pooled = Math.sqrt(((sdOf(tv) || 0) ** 2 + (sdOf(cv) || 0) ** 2) / 2) || 1;
    return { covariate: m, treatedMean: round(meanOf(tv)), controlMean: round(meanOf(mv)), smdBefore: round((meanOf(tv) - meanOf(cv)) / pooled), smdAfter: round((meanOf(tv) - meanOf(mv)) / pooled) };
  });
  const unit = unitOf(outcome);
  const result: MatchedDaysResult = {
    exposure,
    exposureRule: ex.rule,
    outcome,
    unit,
    treatedDays: treated.length,
    controlDays: control.length,
    pairs,
    balance,
    effect: { estimate: round(est), low: round(boots.length ? quantile(boots, 0.025) : NaN), high: round(boots.length ? quantile(boots, 0.975) : NaN), level: 0.95, unit },
    maturity: "association",
  };
  const ev = c.ev;
  const summary = pairs.length
    ? `Across ${pairs.length} matched pairs, ${lowerLabel(labelOf(outcome))} after ${ex.rule} differed by ${showDelta(ev, outcome, est)} on average, an association rather than a proven cause.`
    : `No exposed days with a recorded ${lowerLabel(labelOf(outcome))} were found in the window.`;
  return { result, summary, days: treated.length + control.length };
}

// ───────────────────────────────────────────────────────────── analogues and look-alikes

function scaledDistance(c: Ctx, features: string[], scale: Map<string, number>, x: number, y: number): number {
  let s = 0;
  let n = 0;
  for (const f of features) {
    const d = (c.v(f, x) - c.v(f, y)) / scale.get(f)!;
    if (Number.isFinite(d)) {
      s += d * d;
      n++;
    }
  }
  return n ? Math.sqrt((s * features.length) / n) : Infinity;
}

function analogues(p: Record<string, unknown>, c: Ctx) {
  const target = p.target !== undefined ? parseDateOrThrow(p.target, "target") : c.last;
  if (target < c.t.d0 || target > c.last) throw coreError("invalid_query", "The target date is outside the data.");
  const features = Array.isArray(p.features) ? p.features.map(String) : ["sleep.asleep", "sleep.onset", "hr.resting", "steps"];
  for (const f of features) c.col(f);
  const k = int(p, "k", 5, 1, 30);
  const { a, b } = c.window(p, 365);
  const scale = new Map(features.map((f) => {
    const xs: number[] = [];
    for (let d = a; d <= b; d++) xs.push(c.v(f, d));
    return [f, robustScale(xs)] as const;
  }));
  const cands: { d: number; dist: number }[] = [];
  for (let d = a; d <= Math.min(b, target - 2); d++) {
    const dist = scaledDistance(c, features, scale, target, d);
    if (Number.isFinite(dist)) cands.push({ d, dist });
  }
  cands.sort((x, y) => x.dist - y.dist || y.d - x.d);
  const picked = cands.slice(0, k);
  const next = ["log.fog", "hr.resting", "sleep.asleep"];
  const result: AnaloguesResult = {
    target: isoDate(target),
    features,
    analogues: picked.map(({ d, dist }) => ({
      date: isoDate(d),
      distance: round(dist),
      features: Object.fromEntries(features.map((f) => [f, nullable(c.v(f, d))])),
      next: Object.fromEntries(next.map((f) => [f, nullable(c.v(f, d + 1))])),
    })),
    outlook: next.map((f) => {
      const vals = finiteVals(picked.map(({ d }) => c.v(f, d + 1)));
      return { column: f, median: vals.length ? round(median(vals)) : null, low: vals.length ? round(Math.min(...vals)) : null, high: vals.length ? round(Math.max(...vals)) : null };
    }),
  };
  const fog = result.outlook[0]!;
  const summary = picked.length
    ? `The ${picked.length} days most like ${isoDate(target)} were followed by a median afternoon fog of ${fog.median ?? "unknown"}.`
    : `No comparable days were found for ${isoDate(target)}.`;
  return { result, summary, days: b - a + 1 };
}

function lookalikes(p: Record<string, unknown>, c: Ctx, ev: Evidence) {
  const kind = str(p, "kind", "night");
  if (kind !== "night" && kind !== "day" && kind !== "workout") throw coreError("invalid_query", "kind must be night, day or workout.");
  const k = int(p, "k", 5, 1, 30);
  const { a, b } = c.window(p, 365);
  if (kind === "workout") {
    const data = ev.data;
    const z = data.zone();
    const list = data.workoutsIn(dayStartUtc(z, a), dayStartUtc(z, b + 1), c.snap).map((w) => data.workoutSummary(w.raw, w.unit, c.snap));
    if (!list.length) throw coreError("not_found", "No workouts in the window.");
    const id = str(p, "id", list[list.length - 1]!.id);
    const target = list.find((w) => w.id === id);
    if (!target) throw coreError("not_found", `No workout ${id} in the window.`);
    const feats = ["durationMin", "avgHr", "energyKcal"] as const;
    const sc = new Map(feats.map((f) => [f, robustScale(list.map((w) => w[f] ?? NaN))]));
    const matches = list
      .filter((w) => w.id !== id)
      .map((w) => {
        let s = 0;
        for (const f of feats) {
          const d = ((w[f] ?? NaN) - (target[f] ?? NaN)) / sc.get(f)!;
          s += Number.isFinite(d) ? d * d : 1;
        }
        return { w, dist: Math.sqrt(s) + (w.activity === target.activity ? 0 : 2) };
      })
      .sort((x, y) => x.dist - y.dist)
      .slice(0, k);
    const result: LookalikesResult = {
      target: { kind, id },
      features: [...feats],
      matches: matches.map(({ w, dist }) => ({ id: w.id, date: isoDate(Math.floor((w.start - dayStartUtc(z, a)) / 86400) + a), similarity: round(1 / (1 + dist)), features: Object.fromEntries(feats.map((f) => [f, w[f] === null ? null : round(w[f]!)])) })),
    };
    return { result, summary: `Found ${matches.length} workouts most like ${target.label} on ${result.matches.length ? "similar effort and length" : "no comparable sessions"}.`, days: b - a + 1 };
  }
  const features = kind === "night" ? ["sleep.asleep", "sleep.onset", "sleep.efficiency", "hrv.night"] : ["steps", "exercise.min", "log.fog", "hr.resting"];
  const target = p.id !== undefined ? parseDateOrThrow(p.id, "id") : c.last;
  if (target < c.t.d0 || target > c.last) throw coreError("invalid_query", "The target date is outside the data.");
  const scale = new Map(features.map((f) => {
    const xs: number[] = [];
    for (let d = a; d <= b; d++) xs.push(c.v(f, d));
    return [f, robustScale(xs)] as const;
  }));
  const cands: { d: number; dist: number }[] = [];
  for (let d = a; d <= b; d++) {
    if (d === target) continue;
    const dist = scaledDistance(c, features, scale, target, d);
    if (Number.isFinite(dist)) cands.push({ d, dist });
  }
  cands.sort((x, y) => x.dist - y.dist || y.d - x.d);
  const picked = cands.slice(0, k);
  const result: LookalikesResult = {
    target: { kind, id: isoDate(target) },
    features,
    matches: picked.map(({ d, dist }) => ({ id: isoDate(d), date: isoDate(d), similarity: round(1 / (1 + dist)), features: Object.fromEntries(features.map((f) => [f, nullable(c.v(f, d))])) })),
  };
  const top = result.matches[0];
  const summary = top ? `The ${kind} most like ${isoDate(target)} was ${weekdayName(weekdayOf(parseDateOrThrow(top.date, "date")))} ${top.date}, with a similarity of ${fixed(top.similarity, 2)}.` : `No comparable ${kind}s were found.`;
  return { result, summary, days: b - a + 1 };
}

// ───────────────────────────────────────────────────────────── associations

function pairsFor(c: Ctx, x: string, y: string, a: number, b: number, lag = 0): { xs: number[]; ys: number[]; days: number[] } {
  const xs: number[] = [];
  const ys: number[] = [];
  const days: number[] = [];
  for (let d = a; d + lag <= b; d++) {
    const xv = c.v(x, d);
    const yv = c.v(y, d + lag);
    if (x.startsWith("sleep.") && !(c.v("cov.sleep", d) >= 0.6)) continue;
    if (Number.isFinite(xv) && Number.isFinite(yv)) {
      xs.push(xv);
      ys.push(yv);
      days.push(d);
    }
  }
  return { xs, ys, days };
}

function lagScan(p: Record<string, unknown>, c: Ctx) {
  const x = column(c, p, "x", "sleep.asleep");
  const y = column(c, p, "y", "log.fog");
  const maxLag = int(p, "maxLag", 7, 0, 28);
  const { a, b } = c.window(p);
  const lags: LagScanResult["lags"] = [];
  for (let lag = 0; lag <= maxLag; lag++) {
    const { xs, ys } = pairsFor(c, x, y, a, b, lag);
    const rho = xs.length >= 4 ? spearman(xs, ys) : 0;
    // Fisher z interval on n (the mock does not correct for autocorrelation, so nEff = n).
    const z = Math.atanh(Math.max(-0.999999, Math.min(0.999999, rho)));
    const se = xs.length > 3 ? 1 / Math.sqrt(xs.length - 3) : Infinity;
    const low = Number.isFinite(se) ? Math.tanh(z - 1.96 * se) : -1;
    const high = Number.isFinite(se) ? Math.tanh(z + 1.96 * se) : 1;
    lags.push({ lag, rho: round(rho), p: round(corrP(rho, xs.length), 5), q: 1, n: xs.length, nEff: xs.length, low: round(low), high: round(high) });
  }
  const q = bh(lags.map((l) => l.p));
  lags.forEach((l, i) => (l.q = round(q[i]!, 5)));
  const sig = lags.filter((l) => l.q < 0.05).sort((u, v) => Math.abs(v.rho) - Math.abs(u.rho));
  const best = sig.length ? { lag: sig[0]!.lag, rho: sig[0]!.rho, q: sig[0]!.q } : null;
  const result: LagScanResult = { x, y, lags, best, maturity: "association" };
  const summary = best
    ? `${labelOf(x)} was most strongly linked with ${lowerLabel(labelOf(y))} ${best.lag === 0 ? "on the same day" : `${best.lag} day${best.lag === 1 ? "" : "s"} later`} (Spearman ρ ${fixed(best.rho, 2)}), an association rather than a proven cause.`
    : `No lag from 0 to ${maxLag} days linked ${lowerLabel(labelOf(x))} with ${lowerLabel(labelOf(y))} after correcting for the number of lags.`;
  return { result, summary, days: b - a + 1 };
}

function withinBetween(p: Record<string, unknown>, c: Ctx) {
  const x = column(c, p, "x", "sleep.asleep");
  const y = column(c, p, "y", "log.fog");
  const { a, b } = c.window(p);
  const { xs, ys, days } = pairsFor(c, x, y, a, b);
  const weeks = new Map<number, number[]>();
  days.forEach((d, i) => {
    const w = weekStartOf(d);
    let arr = weeks.get(w);
    if (!arr) weeks.set(w, (arr = []));
    arr.push(i);
  });
  const wx: number[] = [];
  const wy: number[] = [];
  const bx: number[] = [];
  const by: number[] = [];
  for (const idx of weeks.values()) {
    if (idx.length < 2) continue;
    const mx = meanOf(idx.map((i) => xs[i]!));
    const my = meanOf(idx.map((i) => ys[i]!));
    for (const i of idx) {
      wx.push(xs[i]! - mx);
      wy.push(ys[i]! - my);
    }
    bx.push(mx);
    by.push(my);
  }
  const within = ols(wx, wy);
  const between = ols(bx, by);
  const r = (i: Interval): Interval => ({ estimate: round(i.estimate, 5), low: round(i.low, 5), high: round(i.high, 5), level: 0.95 });
  const result: WithinBetweenResult = { x, y, within: r(within), between: r(between), days: wx.length, weeks: bx.length, maturity: "association" };
  const per = unitOf(x) === "min" ? 60 : 1;
  const summary = `Within a week, each extra ${per === 60 ? "hour" : "unit"} of ${lowerLabel(labelOf(x))} went with a change of ${fixed(within.estimate * per, 2)} in ${lowerLabel(labelOf(y))}; between weeks the slope was ${fixed(between.estimate * per, 2)}.`;
  return { result, summary, days: wx.length };
}

function responseCurve(p: Record<string, unknown>, c: Ctx) {
  const x = column(c, p, "x", "sleep.asleep");
  const y = column(c, p, "y", "log.fog");
  const nb = int(p, "bins", 5, 2, 12);
  const { a, b } = c.window(p);
  const { xs, ys, days } = pairsFor(c, x, y, a, b);
  const order = xs.map((_, i) => i).sort((i, j) => xs[i]! - xs[j]!);
  const points: ResponseCurveResult["points"] = [];
  for (let k = 0; k < nb; k++) {
    const lo = Math.floor((k * order.length) / nb);
    const hi = Math.floor(((k + 1) * order.length) / nb);
    const idx = order.slice(lo, hi);
    if (!idx.length) continue;
    const yv = idx.map((i) => ys[i]!);
    const m = meanOf(yv);
    const se = idx.length > 1 ? sdOf(yv) / Math.sqrt(idx.length) : 0;
    points.push({ x: round(median(idx.map((i) => xs[i]!))), y: round(m), low: round(m - 1.96 * se), high: round(m + 1.96 * se), n: idx.length });
  }
  const ysP = points.map((q) => q.y);
  const range = Math.max(...ysP) - Math.min(...ysP);
  const scale = robustScale(ys);
  let shape: ResponseCurveResult["shape"] = "flat";
  if (range >= 0.25 * scale && points.length >= 2) {
    const diffs = ysP.slice(1).map((v, i) => v - ysP[i]!);
    const minIdx = ysP.indexOf(Math.min(...ysP));
    const maxStep = Math.max(...diffs.map(Math.abs));
    if (diffs.every((d) => d >= -0.05 * scale)) shape = maxStep > 0.7 * range ? "threshold" : "monotone_up";
    else if (diffs.every((d) => d <= 0.05 * scale)) shape = maxStep > 0.7 * range ? "threshold" : "monotone_down";
    else if (minIdx > 0 && minIdx < ysP.length - 1) shape = "u_shaped";
    else shape = "threshold";
  }
  // the same smooth curve as the real engine's, on the mock's days
  const monotone = p.monotone === "up" || p.monotone === "down" ? p.monotone : "none";
  const sc = smoothCurve(xs, ys, days.map((d) => Math.floor((d - (days[0] ?? 0)) / 7) % 5), { level: 0.8, monotone: monotone === "none" ? null : monotone });
  const curve = sc ? sc.points.map((q) => ({ x: round(q.x, 3), y: round(q.y, 3), low: round(q.low, 3), high: round(q.high, 3) })) : [];
  const observed = xs.length ? { min: round(Math.min(...xs), 3), max: round(Math.max(...xs), 3) } : { min: NaN, max: NaN };
  const result: ResponseCurveResult = { x, y, points, shape, maturity: "association", curve, range: observed, rug: sc ? sc.rug : [], level: 0.8, monotone };
  const ev = c.ev;
  const first = points[0];
  const lastP = points[points.length - 1];
  const summary = first && lastP
    ? `${labelOf(y)} averaged ${fixed(first.y, 1)} in the lowest band of ${lowerLabel(labelOf(x))} (around ${show(ev, x, first.x)}) and ${fixed(lastP.y, 1)} in the highest (around ${show(ev, x, lastP.x)}).` +
      (curve.length ? ` The curve covers ${lowerLabel(labelOf(x))} from ${show(ev, x, observed.min)} to ${show(ev, x, observed.max)}, where your days are, and stops there; its shaded band is an 80% range for a single day.` : "")
    : `Too few days to draw a response curve.`;
  return { result, summary, days: xs.length };
}

// ───────────────────────────────────────────────────────────── change

function changepoints(p: Record<string, unknown>, c: Ctx) {
  const metric = column(c, p, "metric", "hr.resting");
  const maxChanges = int(p, "maxChanges", 3, 1, 10);
  const { a, b } = c.window(p);
  const days: number[] = [];
  const vals: number[] = [];
  for (let d = a; d <= b; d++) {
    const v = c.v(metric, d);
    if (Number.isFinite(v)) {
      days.push(d);
      vals.push(v);
    }
  }
  // noise scale from first differences, robust to level shifts
  const diffs = vals.slice(1).map((v, i) => v - vals[i]!);
  const sigma = Math.max(1e-9, (MAD_TO_SD * mad(diffs)) / Math.SQRT2 || sdOf(vals) || 1);
  const threshold = 5;
  const minSeg = 7;
  const splits: { i: number; stat: number }[] = [];
  const segs: [number, number][] = [[0, vals.length]];
  while (splits.length < maxChanges) {
    let best: { seg: number; i: number; stat: number } | null = null;
    segs.forEach(([s, e], si) => {
      const n = e - s;
      if (n < 2 * minSeg) return;
      let total = 0;
      for (let i = s; i < e; i++) total += vals[i]!;
      let left = 0;
      for (let i = s; i < e - 1; i++) {
        left += vals[i]!;
        const n1 = i - s + 1;
        const n2 = n - n1;
        if (n1 < minSeg || n2 < minSeg) continue;
        const stat = (Math.abs(left / n1 - (total - left) / n2) * Math.sqrt((n1 * n2) / n)) / sigma;
        if (!best || stat > best.stat) best = { seg: si, i: i + 1, stat };
      }
    });
    if (!best) break;
    const found: { seg: number; i: number; stat: number } = best;
    if (found.stat < threshold) break;
    const [s, e] = segs[found.seg]!;
    segs.splice(found.seg, 1, [s, found.i], [found.i, e]);
    splits.push({ i: found.i, stat: found.stat });
  }
  segs.sort((x, y) => x[0] - y[0]);
  const segMedian = (s: number, e: number) => median(vals.slice(s, e));
  const result: ChangepointsResult = {
    metric,
    unit: unitOf(metric),
    method: "binary segmentation on daily values (threshold 5 standardised units, segments of at least 7 days)",
    changepoints: splits
      .sort((x, y) => x.i - y.i)
      .map(({ i, stat }) => {
        const seg = segs.findIndex(([s]) => s === i);
        const before = segMedian(segs[seg - 1]![0], i);
        const after = segMedian(i, segs[seg]![1]);
        // The mock's interval is the split day give or take 4 days, kept inside its neighbouring segments.
        const lo = Math.max(segs[seg - 1]![0] + 1, i - 4);
        const hi = Math.min(segs[seg]![1] - 1, i + 4);
        return {
          date: isoDate(days[i]!),
          probability: round(1 - Math.exp(-(stat - threshold + 1)), 3),
          before: round(before, 2),
          after: round(after, 2),
          delta: round(after - before, 2),
          interval: { from: isoDate(days[lo]!), to: isoDate(days[hi]!), level: 0.95 },
        };
      }),
    segments: segs.map(([s, e]) => ({ from: isoDate(days[s]!), to: isoDate(days[e - 1]!), median: round(segMedian(s, e), 2), days: e - s })),
  };
  const ev = c.ev;
  const strongest = [...result.changepoints].sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta))[0];
  const summary = strongest
    ? `${labelOf(metric)} shifted from ${show(ev, metric, strongest.before)} to ${show(ev, metric, strongest.after)} around ${strongest.date}.`
    : `${labelOf(metric)} showed no lasting shift in level over the window.`;
  return { result, summary, days: vals.length };
}

function decomposeChange(p: Record<string, unknown>, c: Ctx) {
  const metric = column(c, p, "metric", "sleep.asleep");
  const lastMonday = weekStartOf(c.last + 1) - 7;
  const win = (w: unknown, dflt: [number, number]): [number, number] => {
    if (w === undefined) return dflt;
    const o = w as { from?: unknown; to?: unknown };
    const a = parseDateOrThrow(o.from, "from");
    const b = parseDateOrThrow(o.to, "to");
    if (a > b) throw coreError("invalid_query", "A window's `from` is after its `to`.");
    return [a, b];
  };
  const [aa, ab] = win(p.after, [lastMonday, lastMonday + 6]);
  const [ba, bb] = win(p.before, [aa - 28, aa - 1]);
  const vals = (col: string, a: number, b: number) => {
    const out: number[] = [];
    for (let d = a; d <= b; d++) out.push(c.v(col, d));
    return finiteVals(out);
  };
  const mb = meanOf(vals(metric, ba, bb));
  const ma = meanOf(vals(metric, aa, ab));
  const total = ma - mb;
  let parts: DecomposeChangeResult["parts"];
  let maturity: DecomposeChangeResult["maturity"];
  if (metric === "sleep.asleep") {
    const d = (col: string) => meanOf(vals(col, aa, ab)) - meanOf(vals(col, ba, bb));
    const onset = -d("sleep.onset");
    const wake = d("sleep.wake");
    const awake = -d("sleep.awake");
    parts = [
      { factor: "sleep.onset", label: "Falling asleep later or earlier", contribution: round(onset, 1), share: 0 },
      { factor: "sleep.wake", label: "Waking later or earlier", contribution: round(wake, 1), share: 0 },
      { factor: "sleep.awake", label: "Time awake during the night", contribution: round(awake, 1), share: 0 },
    ];
    maturity = "calculated";
  } else {
    // weekday and weekend parts: exact arithmetic on the two groups
    const group = (a: number, b: number, weekend: boolean) => {
      const out: number[] = [];
      for (let d = a; d <= b; d++) if ((weekdayOf(d) >= 5) === weekend) out.push(c.v(metric, d));
      return finiteVals(out);
    };
    const na = vals(metric, aa, ab).length || 1;
    const contrib = (weekend: boolean) => {
      const ga = group(aa, ab, weekend);
      const gb = group(ba, bb, weekend);
      return (ga.length / na) * ((ga.length ? meanOf(ga) : 0) - (gb.length ? meanOf(gb) : 0));
    };
    parts = [
      { factor: "weekdays", label: "Monday to Friday", contribution: round(contrib(false), 3), share: 0 },
      { factor: "weekend", label: "Saturday and Sunday", contribution: round(contrib(true), 3), share: 0 },
    ];
    maturity = "exact_arithmetic";
  }
  const sumParts = parts.reduce((s, x) => s + x.contribution, 0);
  for (const x of parts) x.share = round(total !== 0 ? x.contribution / total : 0, 3);
  const result: DecomposeChangeResult = {
    metric,
    unit: unitOf(metric),
    before: { from: isoDate(ba), to: isoDate(bb), value: round(mb, 2), days: vals(metric, ba, bb).length },
    after: { from: isoDate(aa), to: isoDate(ab), value: round(ma, 2), days: vals(metric, aa, ab).length },
    total: round(total, 2),
    parts,
    residual: round(total - sumParts, 2),
    maturity,
  };
  const ev = c.ev;
  const lead = [...parts].sort((x, y) => Math.abs(y.contribution) - Math.abs(x.contribution))[0]!;
  const summary = `${labelOf(metric)} changed by ${showDelta(ev, metric, total)} between the two windows, and the largest part came from ${lowerLabel(lead.label)} (${showDelta(ev, metric, lead.contribution)}).`;
  return { result, summary, days: result.before.days + result.after.days };
}

// ───────────────────────────────────────────────────────────── scrutiny

function claimData(c: Ctx, claim: string, a: number, b: number, opts: { threshold?: number; minCov?: number; drinks?: number }) {
  const exposed: number[] = [];
  const other: number[] = [];
  const exposedDays: number[] = [];
  for (let d = a; d <= b; d++) {
    if (claim === "short_sleep_fog") {
      const sl = c.v("sleep.asleep", d);
      const fog = c.v("log.fog", d);
      if (!Number.isFinite(sl) || !Number.isFinite(fog)) continue;
      if (!(c.v("cov.sleep", d) >= (opts.minCov ?? 0.6))) continue;
      if (sl < (opts.threshold ?? SHORT_NIGHT_MIN)) {
        exposed.push(fog);
        exposedDays.push(d);
      } else other.push(fog);
    } else {
      const hrv = c.v("hrv.night", d);
      if (!Number.isFinite(hrv)) continue;
      if (!(c.v("cov.sleep", d) >= (opts.minCov ?? 0.6))) continue;
      if (c.v("log.alcohol", d - 1) >= (opts.drinks ?? 1)) {
        exposed.push(hrv);
        exposedDays.push(d);
      } else other.push(hrv);
    }
  }
  return { exposed, other, exposedDays };
}

function claimOf(p: Record<string, unknown>): "short_sleep_fog" | "alcohol_hrv" {
  const v = str(p, "claim", "short_sleep_fog");
  if (v !== "short_sleep_fog" && v !== "alcohol_hrv") throw coreError("invalid_query", "claim must be short_sleep_fog or alcohol_hrv.");
  return v;
}

function robustness(p: Record<string, unknown>, c: Ctx) {
  const claim = claimOf(p);
  const { b } = c.window(p);
  const specs: RobustnessResult["specifications"] = [];
  const firstChoices = claim === "short_sleep_fog" ? [360, 390, 420] : [1, 2];
  const covChoices = [0.6, 0];
  const windows = [120, 180, 365];
  let mainSign = 0;
  for (const w of windows) {
    for (const cov of covChoices) {
      for (const ch of firstChoices) {
        const a = Math.max(c.t.d0, b - w + 1);
        const { exposed, other } = claimData(c, claim, a, b, claim === "short_sleep_fog" ? { threshold: ch, minCov: cov } : { drinks: ch, minCov: cov });
        if (exposed.length < 3 || other.length < 3) continue;
        const est = meanOf(exposed) - meanOf(other);
        const se = Math.sqrt((sdOf(exposed) ** 2 || 0) / exposed.length + (sdOf(other) ** 2 || 0) / other.length);
        if (!mainSign) mainSign = Math.sign(est) || 1;
        const low = est - 1.96 * se;
        const high = est + 1.96 * se;
        specs.push({
          choices: {
            window: `${w} days`,
            coverage: cov > 0 ? "well-recorded nights only" : "all nights",
            [claim === "short_sleep_fog" ? "threshold" : "drinks"]: claim === "short_sleep_fog" ? formatDuration(ch) : `${ch} or more`,
          },
          estimate: round(est, 3),
          low: round(low, 3),
          high: round(high, 3),
          agrees: mainSign > 0 ? low > 0 : high < 0,
          n: exposed.length + other.length,
        });
      }
    }
  }
  const agree = specs.filter((s) => s.agrees).length;
  const reversed = specs.filter((s) => Math.sign(s.estimate) === -mainSign && (mainSign > 0 ? s.high < 0 : s.low > 0)).length;
  const agreeShare = specs.length ? round(agree / specs.length, 3) : 0;
  const verdict: RobustnessResult["verdict"] = reversed > specs.length / 2 ? "reversed" : agreeShare >= 0.8 ? "robust" : "fragile";
  const result: RobustnessResult = { claim, specifications: specs, agreeShare, verdict };
  const summary = `The ${claim === "short_sleep_fog" ? "short-sleep and fog" : "alcohol and HRV"} link held in ${agree} of ${specs.length} specifications, so it is ${verdict}.`;
  return { result, summary, days: b - Math.max(c.t.d0, b - 364) + 1 };
}

function counterexamples(p: Record<string, unknown>, c: Ctx) {
  const claim = claimOf(p);
  const k = int(p, "k", 3, 1, 20);
  const { a, b } = c.window(p);
  const { other, exposedDays } = claimData(c, claim, a, b, {});
  const ref = other.length ? median(other) : NaN;
  const col = claim === "short_sleep_fog" ? "log.fog" : "hrv.night";
  const driver = claim === "short_sleep_fog" ? "sleep.asleep" : "log.alcohol";
  const against = exposedDays.filter((d) => (claim === "short_sleep_fog" ? c.v(col, d) <= ref - 1 : c.v(col, d) >= ref));
  const ranked = [...against].sort((x, y) => c.v("cov.sleep", y) - c.v("cov.sleep", x) || (claim === "short_sleep_fog" ? c.v(col, x) - c.v(col, y) : c.v(col, y) - c.v(col, x)) || y - x);
  const ev = c.ev;
  const examples: CounterexamplesResult["examples"] = ranked.slice(0, k).map((d) => ({
    date: isoDate(d),
    coverage: round(c.v("cov.sleep", d), 3),
    values: { [driver]: nullable(claim === "short_sleep_fog" ? c.v(driver, d) : c.v(driver, d - 1)), [col]: nullable(c.v(col, d)) },
    why:
      claim === "short_sleep_fog"
        ? `A night of ${show(ev, "sleep.asleep", c.v("sleep.asleep", d))} asleep was followed by an afternoon fog of only ${show(ev, "log.fog", c.v("log.fog", d))}.`
        : `After an evening with alcohol, overnight HRV was ${show(ev, "hrv.night", c.v("hrv.night", d))}, at or above the usual level.`,
  }));
  const result: CounterexamplesResult = { claim, examples, against: against.length, of: exposedDays.length, influence: weekInfluence(c, claim, a, b) };
  const summary = `${against.length} of ${exposedDays.length} qualifying days went against the ${claim === "short_sleep_fog" ? "short-sleep and fog" : "alcohol and HRV"} link.`;
  return { result, summary, days: b - a + 1 };
}

/** Leave-one-week-out: the week whose removal moves the claim's difference of means most. */
function weekInfluence(c: Ctx, claim: "short_sleep_fog" | "alcohol_hrv", a: number, b: number): CounterexamplesResult["influence"] {
  const col = claim === "short_sleep_fog" ? "log.fog" : "hrv.night";
  const exposed = new Set(claimData(c, claim, a, b, {}).exposedDays);
  const diff = (skip: number | null) => {
    const keep = (d: number) => skip === null || weekStartOf(d) !== skip;
    const ex: number[] = [];
    const ot: number[] = [];
    for (let d = a; d <= b; d++) {
      const v = c.v(col, d);
      if (!Number.isFinite(v) || !keep(d)) continue;
      if (exposed.has(d)) ex.push(v);
      else if (claim === "alcohol_hrv" ? c.v("cov.sleep", d) >= 0.6 && !(c.v("log.alcohol", d - 1) >= 1) : c.v("sleep.asleep", d) >= SHORT_NIGHT_MIN && c.v("cov.sleep", d) >= 0.6) ot.push(v);
    }
    return ex.length && ot.length ? meanOf(ex) - meanOf(ot) : NaN;
  };
  const weeks: number[] = [];
  for (let w = weekStartOf(a); w <= b; w += 7) weeks.push(w);
  const all = diff(null);
  if (weeks.length < 3 || !Number.isFinite(all)) return null;
  let best: { week: number; without: number } | null = null;
  for (const w of weeks) {
    const without = diff(w);
    if (Number.isFinite(without) && (!best || Math.abs(without - all) > Math.abs(best.without - all))) best = { week: w, without };
  }
  if (!best) return null;
  const driven = Math.sign(best.without) !== Math.sign(all) || Math.abs(best.without) < Math.abs(all) / 2;
  return { week: isoDate(best.week), estimateAll: round(all, 3), estimateWithout: round(best.without, 3), driven };
}

// ───────────────────────────────────────────────────────────── search and cohorts

function patternSearch(p: Record<string, unknown>, c: Ctx) {
  const metric = column(c, p, "metric", "sleep.onset");
  const k = int(p, "k", 5, 1, 20);
  const lastMonday = weekStartOf(c.last + 1) - 7;
  let qa = lastMonday;
  let qb = lastMonday + 6;
  if (p.query !== undefined) {
    const q = p.query as { from?: unknown; to?: unknown };
    qa = parseDateOrThrow(q.from, "query.from");
    qb = parseDateOrThrow(q.to, "query.to");
    if (qa > qb || qb - qa > 60) throw coreError("invalid_query", "The query window must run forwards and be at most 61 days long.");
  }
  const len = qb - qa + 1;
  const { a, b } = c.window(p, 365);
  const all: number[] = [];
  for (let d = a; d <= b; d++) all.push(c.v(metric, d));
  const scale = robustScale(all);
  const qv = Array.from({ length: len }, (_, i) => c.v(metric, qa + i));
  const cands: { s: number; dist: number }[] = [];
  for (let s = a; s + len - 1 <= b; s++) {
    if (s + len - 1 >= qa && s <= qb) continue;
    let sum = 0;
    let n = 0;
    for (let i = 0; i < len; i++) {
      const d = (c.v(metric, s + i) - qv[i]!) / scale;
      if (Number.isFinite(d)) {
        sum += d * d;
        n++;
      }
    }
    if (n >= Math.ceil(len * 0.7)) cands.push({ s, dist: Math.sqrt(sum / n) });
  }
  cands.sort((x, y) => x.dist - y.dist || y.s - x.s);
  const picked: { s: number; dist: number }[] = [];
  for (const cnd of cands) {
    if (picked.length >= k) break;
    if (picked.some((q) => Math.abs(q.s - cnd.s) < len)) continue;
    picked.push(cnd);
  }
  const result: PatternSearchResult = {
    metric,
    query: { from: isoDate(qa), to: isoDate(qb), values: qv.map(nullable) },
    matches: picked.map(({ s, dist }) => ({ from: isoDate(s), to: isoDate(s + len - 1), distance: round(dist), values: Array.from({ length: len }, (_, i) => nullable(c.v(metric, s + i))) })),
  };
  const top = result.matches[0];
  const summary = top ? `The stretch most like ${isoDate(qa)} to ${isoDate(qb)} was ${top.from} to ${top.to}, out of ${picked.length} close matches.` : `No earlier stretch resembled ${isoDate(qa)} to ${isoDate(qb)}.`;
  return { result, summary, days: b - a + 1 };
}

function passes(c: Ctx, f: CohortFilter, d: number): boolean {
  const v = c.v(f.column, d);
  switch (f.op) {
    case "present":
      return Number.isFinite(v);
    case "missing":
      return !Number.isFinite(v);
    default: {
      if (!Number.isFinite(v)) return false;
      const x = f.value!;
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
  }
}

function cohortCount(p: Record<string, unknown>, c: Ctx) {
  const { a, b } = c.window(p);
  const rawWhere = p.where === undefined ? [] : p.where;
  if (!Array.isArray(rawWhere)) throw coreError("invalid_query", "where must be a list of filters.");
  const ops = ["<", "<=", ">", ">=", "==", "!=", "present", "missing"];
  const where: CohortFilter[] = rawWhere.map((w: unknown) => {
    const f = w as CohortFilter;
    if (!f || typeof f.column !== "string" || !ops.includes(f.op)) throw coreError("invalid_query", "Each filter needs a column and an operator.");
    c.col(f.column);
    if (f.op !== "present" && f.op !== "missing" && typeof f.value !== "number") throw coreError("invalid_query", `Filter on ${f.column} needs a numeric value.`);
    return { column: f.column, op: f.op, ...(f.value !== undefined ? { value: f.value } : {}) };
  });
  const weekdays = Array.isArray(p.weekdays) ? p.weekdays.map(Number) : null;
  const dates: IsoDate[] = [];
  const byWeekday = [0, 0, 0, 0, 0, 0, 0];
  for (let d = a; d <= b; d++) {
    const wd = weekdayOf(d);
    if (weekdays && !weekdays.includes(wd)) continue;
    if (!where.every((f) => passes(c, f, d))) continue;
    dates.push(isoDate(d));
    byWeekday[wd]!++;
  }
  const ofDays = b - a + 1;
  const result: CohortCountResult = { where, days: dates.length, ofDays, dates, byWeekday };
  return { result, summary: `${dates.length} of ${ofDays} days matched the filters.`, days: ofDays };
}

// ───────────────────────────────────────────────────────────── interactions, overlaps and explanations

/** Mean difference with a normal-approximation interval (days treated as independent: the mock is simpler than the engine). */
function meanDiff(xs: number[], ys: number[]): { estimate: number; low: number; high: number; level: number; p: number } | null {
  if (xs.length < 2 || ys.length < 2) return null;
  const est = meanOf(xs) - meanOf(ys);
  const se = Math.sqrt((sdOf(xs) ** 2) / xs.length + (sdOf(ys) ** 2) / ys.length);
  if (!Number.isFinite(se)) return null;
  const p = se > 0 ? 2 * (1 - normCdf(Math.abs(est / se))) : est === 0 ? 1 : 0;
  return { estimate: round(est), low: round(est - 1.96 * se), high: round(est + 1.96 * se), level: 0.95, p: round(p, 6) };
}

function subgroups(p: Record<string, unknown>, c: Ctx) {
  const exposure = str(p, "exposure", "alcohol");
  const outcome = column(c, p, "outcome", exposure === "short_sleep" ? "log.fog" : "hrv.night");
  const byRaw = p.by === undefined ? ["weekday", "workout.count"] : typeof p.by === "string" ? [p.by] : p.by;
  if (!Array.isArray(byRaw) || !byRaw.length || byRaw.length > 6 || byRaw.some((x) => typeof x !== "string")) throw coreError("invalid_query", "by must be a split or a list of 1 to 6 splits.");
  const by = byRaw as string[];
  for (const x of by) if (x !== "weekday") c.col(x);
  const { a, b } = c.window(p);
  const ex = exposureOf(c, exposure);
  const off = exposure === "alcohol" ? 1 : 0;
  const days: number[] = [];
  for (let d = a; d <= b; d++) if (Number.isFinite(c.v(outcome, d)) && ex.on(d) !== null) days.push(d);
  const exposed = days.filter((d) => ex.on(d));
  const other = days.filter((d) => !ex.on(d));
  const ys = (ds: number[]) => ds.map((d) => c.v(outcome, d));
  const weeks = (ds: number[]) => new Set(ds.map((d) => weekStartOf(d))).size;
  const all = meanDiff(ys(exposed), ys(other));
  if (!all) throw coreError("not_found", "Too few exposed or unexposed days to compare.");
  const splits = by.map((name) => {
    let groupOf: (d: number) => number;
    let labels: [string, string];
    let cut: number | null = null;
    if (name === "weekday") {
      groupOf = (d) => (weekdayOf(d) >= 5 ? 1 : 0);
      labels = ["Weekdays", "Weekend days"];
    } else {
      const med = median(finiteVals(days.map((d) => c.v(name, d - off))));
      cut = Number.isFinite(med) ? round(med) : null;
      groupOf = (d) => {
        const v = c.v(name, d - off);
        return Number.isFinite(v) && Number.isFinite(med) ? (v > med ? 1 : 0) : -1;
      };
      labels = [`Days with ${lowerLabel(labelOf(name))} at or below the median`, `Days with ${lowerLabel(labelOf(name))} above the median`];
    }
    const groups: SubgroupGroup[] = [0, 1].map((g) => {
      const e = exposed.filter((d) => groupOf(d) === g);
      const u = other.filter((d) => groupOf(d) === g);
      const md = meanDiff(ys(e), ys(u));
      return {
        label: labels[g]!,
        exposedDays: e.length,
        unexposedDays: u.length,
        weeks: weeks([...e, ...u]),
        exposedMean: e.length ? round(meanOf(ys(e))) : null,
        unexposedMean: u.length ? round(meanOf(ys(u))) : null,
        effect: md ? { ...md, q: md.p } : null,
        thin: e.length < 5 || u.length < 5 || weeks(e) < 3 || weeks(u) < 3,
      };
    });
    const [g0, g1] = groups as [SubgroupGroup, SubgroupGroup];
    let interaction: SubgroupsResult["splits"][number]["interaction"] = null;
    if (g0.effect && g1.effect && !g0.thin && !g1.thin) {
      const est = g1.effect.estimate - g0.effect.estimate;
      const se = Math.hypot((g1.effect.high - g1.effect.low) / 3.92, (g0.effect.high - g0.effect.low) / 3.92);
      const pv = se > 0 ? 2 * (1 - normCdf(Math.abs(est / se))) : 1;
      interaction = { estimate: round(est), low: round(est - 1.96 * se), high: round(est + 1.96 * se), level: 0.95, p: round(pv, 6), q: round(pv, 6), detected: false };
    }
    const note = g0.thin || g1.thin ? "One of the groups has too few days for a reliable estimate, so the two groups were not compared." : null;
    return { by: name, rule: name === "weekday" ? "weekday or weekend, by the outcome's date" : `${lowerLabel(labelOf(name))} above its median or not`, cut, groups, interaction, exploratory: false, note };
  });
  const tested = splits.filter((x) => x.interaction);
  const q = bh(tested.map((x) => x.interaction!.p));
  tested.forEach((x, i) => {
    x.interaction!.q = round(q[i]!, 6);
    x.interaction!.detected = q[i]! < 0.05;
    x.exploratory = x.interaction!.detected && tested.length > 1;
  });
  const effs = splits.flatMap((x) => x.groups.filter((g) => g.effect));
  const qe = bh(effs.map((g) => g.effect!.p));
  effs.forEach((g, i) => (g.effect!.q = round(qe[i]!, 6)));
  const result: SubgroupsResult = {
    exposure,
    exposureRule: ex.rule,
    outcome,
    unit: unitOf(outcome),
    overall: { ...all, exposedDays: exposed.length, unexposedDays: other.length, weeks: weeks(days) },
    splits,
    tested: tested.length,
    maturity: "association",
  };
  const found = tested.filter((x) => x.interaction!.detected).length;
  const summary = `After ${ex.rule}, ${lowerLabel(labelOf(outcome))} differed by ${showDelta(c.ev, outcome, all.estimate)} overall, and ${found ? `${found} of ${tested.length} splits showed it differing clearly between groups` : "no split showed it differing clearly between groups"}.`;
  return { result, summary: summary[0]!.toUpperCase() + summary.slice(1), days: days.length };
}

function overlapDays(p: Record<string, unknown>, c: Ctx) {
  const { a, b } = c.window(p);
  const dflt = [
    { label: "Short night", where: [{ column: "sleep.asleep", op: "<", value: SHORT_NIGHT_MIN }], lag: 0 },
    { label: "Workout", where: [{ column: "workout.count", op: ">", value: 0 }], lag: 0 },
    { label: "Alcohol the evening before", where: [{ column: "log.alcohol", op: ">", value: 0 }], lag: 1 },
  ];
  const raw = p.sets === undefined ? dflt.filter((x) => x.where.every((f) => c.t.cols[f.column])) : p.sets;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 6) throw coreError("invalid_query", "sets must be a list of 1 to 6 conditions.");
  const sets = raw.map((x: unknown, i: number) => {
    const o = x as { label?: unknown; where?: unknown; lag?: unknown };
    if (!o || !Array.isArray(o.where) || !o.where.length) throw coreError("invalid_query", `Condition ${i + 1} needs a where list.`);
    const where = (o.where as CohortFilter[]).map((f) => {
      if (!f || typeof f.column !== "string") throw coreError("invalid_query", "Each filter needs a column and an operator.");
      c.col(f.column);
      return { column: f.column, op: f.op, ...(f.value !== undefined ? { value: f.value } : {}) };
    });
    const lag = typeof o.lag === "number" ? o.lag : 0;
    return { label: typeof o.label === "string" && o.label ? o.label : where.map((f) => `${labelOf(f.column)} ${f.op} ${f.value ?? ""}`.trim()).join(" and "), where, lag };
  });
  const outcome = p.outcome === null ? null : typeof p.outcome === "string" ? (c.col(p.outcome), p.outcome) : c.t.cols["log.fog"] ? "log.fog" : null;
  const state = (k: number, d: number): number => {
    let unknown = false;
    for (const f of sets[k]!.where) {
      const v = c.v(f.column, d - sets[k]!.lag);
      if (f.op !== "present" && f.op !== "missing" && !Number.isFinite(v)) unknown = true;
      else if (!passes(c, f, d - sets[k]!.lag)) return 0;
    }
    return unknown ? -1 : 1;
  };
  const setDates: IsoDate[][] = sets.map(() => []);
  const byMask = new Map<number, number[]>();
  const undetermined: IsoDate[] = [];
  const weekdays = Array.isArray(p.weekdays) ? p.weekdays.map(Number) : null;
  let ofDays = 0;
  for (let d = a; d <= b; d++) {
    if (weekdays && !weekdays.includes(weekdayOf(d))) continue;
    ofDays++;
    let mask = 0;
    let open = false;
    sets.forEach((_, k) => {
      const st = state(k, d);
      if (st === 1) {
        mask |= 1 << k;
        setDates[k]!.push(isoDate(d));
      } else if (st < 0) open = true;
    });
    if (open) undetermined.push(isoDate(d));
    else byMask.set(mask, [...(byMask.get(mask) ?? []), d]);
  }
  const intersections: OverlapResult["intersections"] = [...byMask.entries()]
    .sort((x, y) => y[1].length - x[1].length || x[0] - y[0])
    .map(([mask, ds]) => {
      const members = sets.map((_, k) => k).filter((k) => mask & (1 << k));
      const vals = outcome ? finiteVals(ds.map((d) => c.v(outcome, d))) : [];
      const sd = sdOf(vals);
      const o = outcome
        ? { days: vals.length, mean: vals.length ? round(meanOf(vals)) : 0, median: vals.length ? round(median(vals)) : 0, interval: vals.length >= 5 && Number.isFinite(sd) ? { low: round(meanOf(vals) - (1.96 * sd) / Math.sqrt(vals.length)), high: round(meanOf(vals) + (1.96 * sd) / Math.sqrt(vals.length)), level: 0.95 } : null }
        : null;
      return { members, label: members.length ? members.map((k) => sets[k]!.label).join(" and ") : "None of these", days: ds.length, dates: ds.map(isoDate), outcome: o, thin: o ? o.days < 5 : ds.length < 5 };
    });
  const result: OverlapResult = { sets: sets.map((x, k) => ({ ...x, days: setDates[k]!.length, dates: setDates[k]! })), outcome, unit: outcome ? unitOf(outcome) : "none", ofDays, intersections, undetermined: { days: undetermined.length, dates: undetermined } };
  return { result, summary: `Of ${ofDays} days, ${sets.map((x, k) => `${lowerLabel(x.label)} held on ${setDates[k]!.length}`).join(", ")}, in ${intersections.length} combinations.`, days: ofDays };
}

function competingExplanations(p: Record<string, unknown>, c: Ctx) {
  const metric = column(c, p, "metric", "hr.resting");
  const dc = decomposeChange({ metric, ...(p.before !== undefined ? { before: p.before } : {}), ...(p.after !== undefined ? { after: p.after } : {}) }, c).result;
  const [ba, bb, aa, ab] = [dc.before.from, dc.before.to, dc.after.from, dc.after.to].map((x) => parseDateOrThrow(x, "window"));
  const ref = c.window({ to: dc.after.to }, 180);
  const rawC = p.candidates === undefined ? ["alcohol", "short_sleep", "workout.count", "steps"].filter((x) => (x === "alcohol" ? c.t.cols["log.alcohol"] : x === "short_sleep" ? c.t.cols["sleep.asleep"] : c.t.cols[x]) && x !== metric) : p.candidates;
  if (!Array.isArray(rawC) || rawC.some((x) => typeof x !== "string")) throw coreError("invalid_query", "candidates must be a list of names.");
  const value = (name: string, d: number): number => {
    if (name === "alcohol") return c.v("log.alcohol", d - 1) > 0 ? 1 : 0;
    if (name === "short_sleep") {
      const v = c.v("sleep.asleep", d);
      return Number.isFinite(v) ? (v < SHORT_NIGHT_MIN ? 1 : 0) : NaN;
    }
    return c.v(name, d);
  };
  for (const x of rawC as string[]) if (x !== "alcohol" && x !== "short_sleep") c.col(x);
  const mean = (name: string, a: number, b: number) => {
    const vals: number[] = [];
    for (let d = a; d <= b; d++) if (Number.isFinite(c.v(metric, d))) vals.push(name === metric ? c.v(metric, d) : value(name, d));
    return meanOf(finiteVals(vals));
  };
  const total = mean(metric, aa, ab) - mean(metric, ba, bb);
  const raws = (rawC as string[]).map((name) => {
    const xs: number[] = [];
    const ys: number[] = [];
    for (let d = ref.a; d <= ref.b; d++) {
      const x = value(name, d);
      const y = c.v(metric, d);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        xs.push(x);
        ys.push(y);
      }
    }
    const slope = xs.length > 2 ? ols(xs, ys) : { estimate: 0, low: 0, high: 0, level: 0.95 };
    const change = mean(name, aa, ab) - mean(name, ba, bb);
    const se = (slope.high - slope.low) / 3.92;
    const pv = se > 0 ? 2 * (1 - normCdf(Math.abs(slope.estimate / se))) : 1;
    return { name, xs, slope, change: Number.isFinite(change) ? change : 0, pv };
  });
  const q = bh(raws.map((r) => r.pv));
  const explanations: CompetingExplanation[] = raws.map((r, k) => {
    const kind = r.name === "alcohol" || r.name === "short_sleep" || r.name.startsWith("log.") ? "exposure" : "measure";
    const lo = r.slope.low * r.change;
    const hi = r.slope.high * r.change;
    const contribution = { estimate: round(r.slope.estimate * r.change), low: round(Math.min(lo, hi)), high: round(Math.max(lo, hi)), level: 0.95, p: round(r.pv, 6), q: round(q[k]!, 6) };
    const role = q[k]! < 0.05 && contribution.estimate !== 0 ? (contribution.estimate * total > 0 ? "accounts" : "offsets") : "unclear";
    return {
      id: `driver:${r.name}`,
      driver: r.name,
      label: r.name === "alcohol" ? "Alcohol the evening before" : r.name === "short_sleep" ? "Short night" : labelOf(r.name),
      rule: r.name,
      kind,
      before: round(mean(r.name, ba, bb)) || 0,
      after: round(mean(r.name, aa, ab)) || 0,
      change: round(r.change),
      days: r.xs.length,
      exposedDays: kind === "exposure" ? r.xs.filter((x) => x > 0).length : null,
      effect: { estimate: round(r.slope.estimate), low: round(r.slope.low), high: round(r.slope.high), level: 0.95 },
      contribution,
      share: round(total !== 0 ? contribution.estimate / total : 0),
      role,
      matched: null,
      summary: `${labelOf(r.name)} changed by ${fixed(r.change, 2)} between the windows.`,
    };
  });
  const totalR = Number.isFinite(total) ? round(total) : 0;
  const rest = round(totalR - explanations.reduce((s, e) => s + e.contribution.estimate, 0));
  const result: CompetingExplanationsResult = {
    metric,
    label: labelOf(metric),
    unit: unitOf(metric),
    before: { ...dc.before, value: Number.isFinite(dc.before.value) ? dc.before.value : 0 },
    after: { ...dc.after, value: Number.isFinite(dc.after.value) ? dc.after.value : 0 },
    total: totalR,
    reference: { from: isoDate(ref.a), to: isoDate(ref.b), days: ref.b - ref.a + 1, weeks: Math.ceil((ref.b - ref.a + 1) / 7) },
    explanations,
    weekdayMix: { estimate: 0, low: 0, high: 0, level: 0.95 },
    unexplained: { estimate: rest, low: rest, high: rest, level: 0.95 },
    decomposition: { total: dc.total, parts: dc.parts.map((x) => ({ id: `part:${x.factor}`, ...x })), residual: dc.residual, maturity: dc.maturity },
    skipped: [],
    maturity: "association",
  };
  const summary = `${labelOf(metric)} changed by ${showDelta(c.ev, metric, totalR)} between the two windows; ${explanations.filter((e) => e.role === "accounts").length} of ${explanations.length} candidates clearly account for part of it.`;
  return { result, summary, days: ba <= aa ? ab - ba + 1 : 0 };
}

// ───────────────────────────────────────────────────────────── forecasts and normals

function backtest(p: Record<string, unknown>, c: Ctx) {
  const target = column(c, p, "target", "sleep.onset");
  const horizonDays = int(p, "horizonDays", 1, 1, 14);
  const folds = int(p, "folds", 8, 1, 26);
  const testDays = folds * 7;
  const end = c.last;
  const start = end - testDays + 1;
  const history = (d: number, n: number) => {
    const out: number[] = [];
    for (let k = d - horizonDays - n + 1; k <= d - horizonDays; k++) out.push(c.v(target, k));
    return finiteVals(out);
  };
  const forecast = (d: number) => {
    const h = history(d, 28);
    if (h.length < 5) return null;
    const base = median(h);
    const sameWd: number[] = [];
    for (let k = d - 7; k >= d - 56; k -= 7) if (k <= d - horizonDays) sameWd.push(c.v(target, k));
    const wd = finiteVals(sameWd);
    const long = history(d, 56);
    const offset = wd.length >= 3 ? median(wd) - median(long) : 0;
    const spread = MAD_TO_SD * mad(h) || sdOf(h) || 1;
    const pred = base + offset;
    return { pred, base, low: pred - 1.2816 * spread, high: pred + 1.2816 * spread };
  };
  const points: BacktestResult["points"] = [];
  let ae = 0;
  let be = 0;
  let n = 0;
  let inside = 0;
  for (let d = start; d <= end; d++) {
    const f = forecast(d);
    if (!f) continue;
    const actual = c.v(target, d);
    if (Number.isFinite(actual)) {
      ae += Math.abs(actual - f.pred);
      be += Math.abs(actual - f.base);
      n++;
      if (actual >= f.low && actual <= f.high) inside++;
    }
    points.push({ date: isoDate(d), predicted: round(f.pred, 2), low: round(f.low, 2), high: round(f.high, 2), actual: nullable(actual) });
  }
  // the coming days, without actuals
  for (let d = end + 1; d <= end + horizonDays; d++) {
    const f = forecast(d);
    if (f) points.push({ date: isoDate(d), predicted: round(f.pred, 2), low: round(f.low, 2), high: round(f.high, 2), actual: null });
  }
  const mae = n ? ae / n : NaN;
  const baselineMae = n ? be / n : NaN;
  const result: BacktestResult = {
    target,
    unit: unitOf(target),
    model: "28-day median plus a same-weekday offset",
    baselineModel: "28-day median",
    horizonDays,
    folds,
    mae: round(mae, 2),
    baselineMae: round(baselineMae, 2),
    skill: round(baselineMae > 0 ? 1 - mae / baselineMae : 0, 3),
    coverage80: round(n ? inside / n : 0, 3),
    points,
    maturity: "forecast",
  };
  const ev = c.ev;
  const err = unitOf(target) === "min" || unitOf(target) === "clock" ? formatDuration(mae) : show(ev, target, mae);
  const summary = `Over ${n} held-out days the forecast of ${lowerLabel(labelOf(target))} was off by ${err} on average, a skill of ${fixed(result.skill, 2)} against the simple median.`;
  return { result, summary, days: n };
}

function baseline(p: Record<string, unknown>, c: Ctx, ev: Evidence) {
  const metric = column(c, p, "metric", "hr.resting");
  const days = p.days === undefined ? c.baselineDays : p.days;
  if (days !== 28 && days !== 60 && days !== 90) throw coreError("invalid_query", "days must be 28, 60 or 90.");
  const to = p.to !== undefined ? Math.min(parseDateOrThrow(p.to, "to"), c.last) : c.last;
  const from = Math.max(c.t.d0, to - days + 1);
  const vals: number[] = [];
  for (let d = from; d <= to; d++) {
    if (metric.startsWith("sleep.") || metric === "hrv.night") if (!(c.v("cov.sleep", d) >= 0.6)) continue;
    vals.push(c.v(metric, d));
  }
  const f = finiteVals(vals);
  if (!f.length) throw coreError("not_found", `No values of ${metric} in the window.`);
  const med = median(f);
  const spread = MAD_TO_SD * mad(f);
  const floor = ev.weekDef(metric)?.floor ?? 0;
  const threshold = Math.max(0.5 * spread, floor);
  const result: BaselineResult = {
    metric,
    unit: unitOf(metric),
    window: { from: isoDate(from), to: isoDate(to) },
    days: f.length,
    median: round(med, 2),
    spread: round(spread, 2),
    low: round(med - spread, 2),
    high: round(med + spread, 2),
    threshold: round(threshold, 2),
    rule: `A week counts as a meaningful change when its median moves at least max(0.5 × spread, ${floor}) from this median.`,
  };
  const summary = `Your usual ${lowerLabel(labelOf(metric))} over ${days} days is ${show(ev, metric, med)}, typically between ${show(ev, metric, med - spread)} and ${show(ev, metric, med + spread)}.`;
  return { result, summary, days: f.length };
}

function trend(p: Record<string, unknown>, c: Ctx) {
  const metric = column(c, p, "metric", "weight");
  const { a, b } = c.window(p);
  const xs: number[] = [];
  const ys: number[] = [];
  for (let d = a; d <= b; d++) {
    const v = c.v(metric, d);
    if (Number.isFinite(v)) {
      xs.push(d - a);
      ys.push(v);
    }
  }
  const n = xs.length;
  if (n < 4) throw coreError("not_found", `Too few values of ${metric} in the window for a trend.`);
  const slopes: number[] = [];
  let s = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const dy = ys[j]! - ys[i]!;
      slopes.push(dy / (xs[j]! - xs[i]!));
      s += Math.sign(dy);
    }
  }
  slopes.sort((u, v) => u - v);
  const N = slopes.length;
  const varS = (n * (n - 1) * (2 * n + 5)) / 18;
  const C = 1.96 * Math.sqrt(varS);
  const lo = slopes[Math.max(0, Math.floor((N - C) / 2))]!;
  const hi = slopes[Math.min(N - 1, Math.ceil((N + C) / 2))]!;
  const est = quantile(slopes, 0.5);
  const tau = s / N;
  const z = s === 0 ? 0 : (s - Math.sign(s)) / Math.sqrt(varS);
  const pv = 2 * (1 - normCdf(Math.abs(z)));
  const result: TrendResult = {
    metric,
    unit: unitOf(metric),
    from: isoDate(a),
    to: isoDate(b),
    days: n,
    slopePerWeek: { estimate: round(est * 7, 4), low: round(lo * 7, 4), high: round(hi * 7, 4), level: 0.95 },
    mannKendall: { tau: round(tau, 4), p: round(pv, 5) },
    method: "Theil–Sen slope with Sen's rank interval; Mann–Kendall test",
  };
  const dir = pv < 0.05 ? (est > 0 ? "rose" : "fell") : "showed no clear trend";
  const summary =
    pv < 0.05
      ? `${labelOf(metric)} ${dir} by about ${fixed(Math.abs(est * 7), 2)} a week over ${n} days with a value.`
      : `${labelOf(metric)} ${dir} over ${n} days with a value (slope ${fixed(est * 7, 2)} a week).`;
  return { result, summary, days: n };
}

// ───────────────────────────────────────────────────────────── relationship map (A10, A49)

/**
 * A simpler map of the same shape: Spearman at each lag in both orders (no weekday adjustment,
 * every pair taken as independent), Benjamini–Hochberg over the map, a matched difference of the
 * top against the bottom third without matching, and reproduction judged once on the last third
 * of the window against a one-sided 2.5% level.
 */
function relationshipMap(p: Record<string, unknown>, c: Ctx) {
  const metric = column(c, p, "metric", "sleep.deep");
  const maxLag = int(p, "maxLag", 7, 0, 14);
  const raw = p.variables;
  const pool = Array.isArray(raw) ? raw.map(String) : [...MAP_VARIABLES.filter((v) => c.t.cols[v]), ...Object.keys(c.t.cols).filter((v) => v.startsWith("log.")).sort()];
  for (const v of pool) c.col(v);
  const variables = pool.filter((v) => v !== metric && groupOf(v) !== groupOf(metric));
  const { a, b } = c.window(p, 365);
  const split = b - Math.floor((b - a + 1) / 3);
  interface T { key: string; variable: string; x: string; y: string; lag: number; rho: number; p: number; q: number; n: number; low: number; high: number }
  const tests: T[] = [];
  const corr = (x: string, y: string, lag: number, from: number, to: number) => {
    const { xs, ys } = pairsFor(c, x, y, from, to, lag);
    const rho = xs.length >= 10 ? spearman(xs, ys) : NaN;
    return { rho, n: xs.length, p: Number.isFinite(rho) ? corrP(rho, xs.length) : 1 };
  };
  for (const v of variables) {
    for (let lag = 0; lag <= maxLag; lag++) {
      for (const [x, y] of lag === 0 ? [[v, metric]] : [[v, metric], [metric, v]]) {
        const r = corr(x!, y!, lag, a, b);
        if (!Number.isFinite(r.rho)) continue;
        const z = Math.atanh(Math.max(-0.999999, Math.min(0.999999, r.rho)));
        const se = 1 / Math.sqrt(Math.max(1, r.n - 3));
        tests.push({ key: `${x}>${y}@${lag}`, variable: v, x: x!, y: y!, lag, rho: r.rho, p: r.p, q: 1, n: r.n, low: Math.tanh(z - 1.96 * se), high: Math.tanh(z + 1.96 * se) });
      }
    }
  }
  const q = bh(tests.map((t) => t.p));
  tests.forEach((t, i) => (t.q = q[i]!));
  const unit = unitOf(metric);
  const edges: RelationshipEdge[] = [];
  for (const t of tests.filter((u) => u.q <= 0.05)) {
    const { xs, ys, days } = pairsFor(c, t.x, t.y, a, b, t.lag);
    const sorted = [...xs].sort((u, v) => u - v);
    const lo = sorted[Math.floor(sorted.length / 3)]!;
    const hi = sorted[Math.floor((2 * sorted.length) / 3)]!;
    const top = ys.filter((_, i) => xs[i]! >= hi);
    const bottom = ys.filter((_, i) => xs[i]! <= lo);
    const est = meanOf(top) - meanOf(bottom);
    const se = Math.sqrt((sdOf(top) ** 2 || 0) / Math.max(1, top.length) + (sdOf(bottom) ** 2 || 0) / Math.max(1, bottom.length));
    const supports = Number.isFinite(est) && Math.sign(est) === Math.sign(t.rho) && Math.abs(est) > 1.96 * se;
    if (!supports) continue;
    const later = corr(t.x, t.y, t.lag, split + 1, b);
    const pOne = Number.isFinite(later.rho) && Math.sign(later.rho) === Math.sign(t.rho) ? later.p / 2 : 1 - later.p / 2;
    const replicated = pOne <= 0.025;
    const yUnit = unitOf(t.y);
    const tDays = days.filter((_, i) => xs[i]! >= hi);
    const bDays = days.filter((_, i) => xs[i]! <= lo);
    edges.push({
      key: t.key,
      variable: t.variable,
      x: t.x,
      y: t.y,
      lag: t.lag,
      rho: round(t.rho, 4),
      low: round(t.low, 4),
      high: round(t.high, 4),
      p: round(t.p, 8),
      q: round(t.q, 8),
      n: t.n,
      nEff: t.n,
      matched: {
        exposure: `${lowerLabel(labelOf(t.x))} in its top third`,
        comparison: "its bottom third",
        exposedDays: top.length,
        comparisonDays: bottom.length,
        matchedDays: Math.min(top.length, bottom.length),
        pairs: tDays.slice(0, Math.min(tDays.length, bDays.length)).map((d, i) => ({ treated: isoDate(d + t.lag), control: isoDate(bDays[i]! + t.lag), distance: 0, xTreated: round(c.v(t.x, d)), xControl: round(c.v(t.x, bDays[i]!)), yTreated: round(c.v(t.y, d + t.lag)), yControl: round(c.v(t.y, bDays[i]! + t.lag)) })),
        difference: { estimate: round(est), low: round(est - 1.96 * se), high: round(est + 1.96 * se), level: 0.95, unit: yUnit },
        against: 0,
        of: Math.min(top.length, bottom.length),
        supports,
        counterexample: null,
        influence: null,
      },
      status: replicated ? "replicated" : "exploratory",
      found: { from: isoDate(a), to: isoDate(split), weeks: Math.ceil((split - a + 1) / 7) },
      holdout: Number.isFinite(later.rho) ? { from: isoDate(split + 1), to: isoDate(b), weeks: Math.floor((b - split) / 7), days: later.n, rho: round(later.rho, 4), pOneSided: round(pOne, 8), level: 0.025, look: 1 } : null,
      promotion: replicated ? "Replicated: it went the same way again on the last third of the window." : "Exploratory: it has not yet gone the same way clearly on later weeks.",
      words: `${labelOf(t.x)} went with ${t.rho > 0 ? "more" : "less"} ${lowerLabel(labelOf(t.y))} ${t.lag === 0 ? "the same day" : `${t.lag} day${t.lag === 1 ? "" : "s"} later`} (Spearman ρ ${fixed(t.rho, 2)}), an association rather than a proven cause.`,
    });
  }
  const result: RelationshipMapResult = {
    metric,
    unit,
    window: { from: isoDate(a), to: isoDate(b) },
    maxLag,
    family: `map:${metric}`,
    tests: tests.length,
    fdr: 0.05,
    nodes: variables.map((v) => {
      const ts = tests.filter((t) => t.variable === v);
      const s = ts.length ? ts.reduce((u, w) => (w.p < u.p ? w : u)) : null;
      const e = edges.filter((x) => x.variable === v);
      return { variable: v, label: labelOf(v), group: groupOf(v), days: pairsFor(c, v, v, a, b).xs.length, strongest: s ? { x: s.x, y: s.y, lag: s.lag, rho: round(s.rho, 4), q: round(s.q, 8) } : null, edge: e.length ? (e.some((x) => x.status === "replicated") ? "replicated" : "exploratory") : "none" };
    }),
    skipped: [],
    edges,
    unsupported: [],
    replication: { fdr: 0.05, level: 0.025, minHoldoutWeeks: 4, rule: "The mock checks each link once, on the last third of the window." },
    maturity: "association",
  };
  const summary = edges.length
    ? `${labelOf(metric)} has ${edges.length} link${edges.length === 1 ? "" : "s"} that cleared the false-discovery threshold across ${tests.length} comparisons; these are associations, not proven causes.`
    : `None of the ${tests.length} comparisons with ${lowerLabel(labelOf(metric))} cleared the false-discovery threshold, so the map has no links.`;
  return { result, summary, days: b - a + 1 };
}
