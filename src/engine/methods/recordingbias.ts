/**
 * recording_bias (PLAN.md 19.15, A86): was a rating (or a measure) recorded mostly on certain
 * kinds of day? A self-rating logged mostly on bad days makes its average, and every comparison
 * built on it, look worse than the days were (NOTES N16).
 *
 * The days from the first recorded value in the window to the window's end are eligible. Each
 * day's context is a handful of measures the watch records whether or not you rate (time asleep,
 * bedtime, steps, resting heart rate, overnight HRV, exercise, weekday or weekend). On the
 * recorded days the value is regressed on the context (ridge, standardised columns, missing
 * context filled with the column's mean), and the value is predicted for the unrecorded days.
 * The shift is the recorded days' mean minus the estimated mean over all compared days (recorded
 * values plus predicted ones): it is how much the choice of days moves the average, as far as the
 * context can tell. It splits exactly into one part per context column. Its 95% interval comes
 * from resampling whole weeks with the model refitted each time (widened for few weeks, N4).
 *
 * The verdict flags "mostly bad days" when the interval lies on the worse side of zero and the
 * shift is at least a fifth of the recorded values' spread. Only what the context shows can be
 * seen: ratings chosen for reasons no measure reflects leave no trace, and the words say so.
 */
import type { Interval, RecordingBiasResult } from "../../contracts/engine";
import { betterDirection } from "../../derive/catalog";
import { createRng, hash32, type Rng } from "../../util/random";
import { isoDate } from "../../util/tz";
import { checkParams, engineError, isWeekend, rd, SHORT_NIGHT_MIN, str, strList, type EngineData, type Params } from "../data";
import { duration, formatDelta, formatValue, lowerFirst, plural } from "../format";
import { blockReplicates, weekBlocks, widenedInterval } from "../stats/bootstrap";
import { fitRidge, predictRidge } from "../stats/regression";
import type { MethodDef } from "./common";

/** The derived context column "a night under 6 hours asleep" (1 or 0), added whenever time asleep is in the context. */
export const SHORT_NIGHT = "short_night";

/** Context the watch records whether or not you rate. */
export const DEFAULT_CONTEXT = ["sleep.asleep", "sleep.onset", "steps", "hr.resting", "hrv.night", "exercise.min"];
/** A context column must be recorded on at least this share of the eligible days to be used. */
const MIN_CONTEXT_SHARE = 0.5;
const RIDGE_LAMBDA = 2;
const B = 400;
/** A shift under this share of the recorded values' spread is not flagged, however certain. */
export const PRACTICAL_SHARE = 0.2;
const MIN_COMPARED = 21;
const MIN_RECORDED = 6;

/** Which way is worse for each rating the Log asks for. */
const RATING_WORSE: Record<string, "higher" | "lower"> = {
  fog: "higher",
  soreness: "higher",
  mood: "lower",
  energy: "lower",
  focus: "lower",
  alertness: "lower",
  "sleep-quality": "lower",
};

export function worseDirection(col: string): "higher" | "lower" | null {
  if (col.startsWith("log.")) return RATING_WORSE[col.slice(4)] ?? null;
  const better = betterDirection(col);
  return better === "higher" ? "lower" : better === "lower" ? "higher" : null;
}

/** "Afternoon fog (0–10)" → "Afternoon fog". */
export function stripScale(label: string): string {
  return label.replace(/\s*\([^)]*\)\s*$/, "");
}

const SHORT_WORDS: Record<string, string> = {
  "sleep.asleep": "time asleep",
  "sleep.onset": "bedtime",
  steps: "steps",
  "hr.resting": "resting heart rate",
  "hrv.night": "overnight HRV",
  "exercise.min": "exercise",
  weekend: "weekday or weekend",
  short_night: "short nights",
  weight: "weight",
  "log.fog": "afternoon fog",
};

/** A column as a few lower-case words. */
export function columnWords(d: EngineData, col: string): string {
  return SHORT_WORDS[col] ?? lowerFirst(stripScale(d.label(col)));
}

export function listWords(xs: string[]): string {
  return xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}

export interface RecordingAnalysis {
  column: string;
  worse: "higher" | "lower" | null;
  from: number;
  to: number;
  eligible: number;
  thin: number;
  /** Compared days (eligible with enough context), in order. */
  days: number[];
  recorded: boolean[];
  features: string[];
  context: RecordingBiasResult["context"];
  recordedMean: number;
  allDaysMean: number;
  shift: Interval;
  /** Each compared day's value as its context predicts it (recorded days: the fitted value). */
  predicted: number[];
  bands: RecordingBiasResult["bands"];
  spread: number;
  /** PRACTICAL_SHARE × spread: smaller shifts are too small to matter. */
  negligible: number;
  verdict: RecordingBiasResult["verdict"];
  flagged: boolean;
}

/** Means of each column over the given rows' finite values (NaN when none). */
function columnMeans(X: number[][], rows: number[], p: number): number[] {
  const s = new Array<number>(p).fill(0);
  const c = new Array<number>(p).fill(0);
  for (const i of rows) {
    const x = X[i]!;
    for (let j = 0; j < p; j++) {
      if (Number.isFinite(x[j])) {
        s[j] += x[j]!;
        c[j]++;
      }
    }
  }
  return s.map((v, j) => (c[j] ? v / c[j]! : NaN));
}

interface Fit {
  shift: number;
  recordedMean: number;
  allMean: number;
  predicted: number[];
  /** Per column: coefficient over scale (per unit of the column), and the imputed means on recorded and unrecorded rows. */
  perUnit: number[];
  meanL: number[];
  meanU: number[];
  share: number;
}

/** The shift on rows `items` (repeats allowed): ridge on the recorded rows, imputed means from `items`. */
function fitShift(X: number[][], y: number[], rec: boolean[], items: number[], p: number): Fit | null {
  const means = columnMeans(X, items, p);
  const fill = (i: number) => X[i]!.map((v, j) => (Number.isFinite(v) ? v : Number.isFinite(means[j]) ? means[j]! : 0));
  const L = items.filter((i) => rec[i]);
  const U = items.filter((i) => !rec[i]);
  if (L.length < 3) return null;
  const XL = L.map(fill);
  const yL = L.map((i) => y[i]!);
  const m = fitRidge(XL, yL, RIDGE_LAMBDA);
  const recordedMean = m.intercept;
  const predicted = items.map((i) => predictRidge(m, fill(i)));
  let su = 0;
  for (let k = 0; k < items.length; k++) if (!rec[items[k]!]) su += predicted[k]!;
  const n = items.length;
  const allMean = (L.length * recordedMean + su) / n;
  const perUnit = m.coef.map((c, j) => (m.scales[j] ? c / m.scales[j]! : 0));
  const meanOf = (rows: number[]) => {
    const out = new Array<number>(p).fill(0);
    for (const i of rows) {
      const x = fill(i);
      for (let j = 0; j < p; j++) out[j] += x[j]!;
    }
    return out.map((v) => (rows.length ? v / rows.length : 0));
  };
  return { shift: recordedMean - allMean, recordedMean, allMean, predicted, perUnit, meanL: meanOf(L), meanU: meanOf(U), share: U.length / n };
}

/**
 * The recording-bias analysis of `column` over [a, b], shared by recording_bias and
 * value_of_information. `context` null means the defaults that the frame has.
 */
export function analyseRecording(d: EngineData, column: string, context: string[] | null, a: number, b: number, rng: Rng, reps = B): RecordingAnalysis {
  const y = d.series(column);
  let first = -1;
  for (let day = a; day <= b; day++) {
    if (Number.isFinite(y(day))) {
      first = day;
      break;
    }
  }
  if (first < 0) throw engineError("not_found", `${stripScale(d.label(column))} has no values between ${isoDate(a)} and ${isoDate(b)}.`);
  const eligible = b - first + 1;
  const requested = (context ?? DEFAULT_CONTEXT.filter((c) => d.has(c))).filter((c) => c !== column && c !== "weekend");
  // keep context recorded on at least half the eligible days and not constant
  const candidates = requested.filter((c) => {
    const s = d.series(c);
    let n = 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (let day = first; day <= b; day++) {
      const v = s(day);
      if (Number.isFinite(v)) {
        n++;
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
    }
    return n >= MIN_CONTEXT_SHARE * eligible && hi > lo;
  });
  // fog and the like jump after short nights rather than rising in a straight line, so a short
  // night (under 6 hours, the engine's rule everywhere) is its own context column
  const asleep = candidates.includes("sleep.asleep") ? d.series("sleep.asleep") : null;
  const features = [...candidates, ...(asleep && !(globalThis as { __noShort?: boolean }).__noShort ? [SHORT_NIGHT] : []), "weekend"];
  const series = candidates.map((c) => d.series(c));
  const p = features.length;
  const days: number[] = [];
  const X: number[][] = [];
  const yv: number[] = [];
  const rec: boolean[] = [];
  let thin = 0;
  for (let day = first; day <= b; day++) {
    const x = series.map((s) => s(day));
    const present = x.filter(Number.isFinite).length;
    if (candidates.length && present < candidates.length / 2) {
      thin++;
      continue;
    }
    if (asleep) {
      const v = asleep(day);
      x.push(Number.isFinite(v) ? (v < SHORT_NIGHT_MIN ? 1 : 0) : NaN);
    }
    x.push(isWeekend(day) ? 1 : 0);
    days.push(day);
    X.push(x);
    const v = y(day);
    yv.push(v);
    rec.push(Number.isFinite(v));
  }
  const nRec = rec.filter(Boolean).length;
  if (days.length < MIN_COMPARED || nRec < MIN_RECORDED)
    throw engineError("not_found", `Only ${plural(days.length, "day")} from ${isoDate(first)} to ${isoDate(b)} have enough context, ${nRec} of them with ${columnWords(d, column)}; the check needs ${MIN_COMPARED} days and ${MIN_RECORDED} values.`);
  const all = days.map((_, i) => i);
  const fit = fitShift(X, yv, rec, all, p)!;
  // per column: the means on recorded and unrecorded days (finite values only) and the standardised difference
  const L = all.filter((i) => rec[i]);
  const U = all.filter((i) => !rec[i]);
  const mL = columnMeans(X, L, p);
  const mU = columnMeans(X, U, p);
  const ctx: RecordingBiasResult["context"] = features.map((col, j) => {
    const vals = (rows: number[]) => rows.map((i) => X[i]![j]!).filter(Number.isFinite);
    const sd = (v: number[]) => {
      if (v.length < 2) return NaN;
      const m = v.reduce((s, x) => s + x, 0) / v.length;
      return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1));
    };
    const vl = vals(L);
    const vu = vals(U);
    const pooled = Math.sqrt(((vl.length - 1) * (sd(vl) || 0) ** 2 + (vu.length - 1) * (sd(vu) || 0) ** 2) / Math.max(1, vl.length + vu.length - 2));
    const smd = pooled > 0 && Number.isFinite(mL[j]) && Number.isFinite(mU[j]) ? (mL[j]! - mU[j]!) / pooled : 0;
    return {
      column: col,
      recorded: Number.isFinite(mL[j]) ? rd(mL[j]!, 3) : null,
      unrecorded: Number.isFinite(mU[j]) ? rd(mU[j]!, 3) : null,
      smd: rd(smd, 3),
      contribution: rd(fit.share * fit.perUnit[j]! * (fit.meanL[j]! - fit.meanU[j]!), 4),
    };
  });
  // the interval: whole weeks resampled, the model refitted each time
  let shift: Interval;
  if (U.length === 0) shift = { estimate: 0, low: 0, high: 0, level: 0.95 };
  else {
    const blocks = weekBlocks(days);
    const reps_ = blockReplicates(blocks, (items) => fitShift(X, yv, rec, items, p)?.shift ?? NaN, reps, rng);
    const w = widenedInterval(fit.shift, reps_, blocks.length);
    if (blocks.length < 3 || reps_.length < reps / 2 || !Number.isFinite(w.low) || !Number.isFinite(w.high))
      throw engineError("not_found", `The days from ${isoDate(first)} to ${isoDate(b)} span too few weeks, or too few recorded values, to put an interval on the difference.`);
    shift = { estimate: fit.shift, low: w.low, high: w.high, level: 0.95 };
  }
  // three equal bands of days by the value the context predicts
  const order = all.slice().sort((i, j) => fit.predicted[i]! - fit.predicted[j]! || i - j);
  const bands: RecordingBiasResult["bands"] = [0, 1, 2].map((k) => {
    const idx = order.slice(Math.floor((k * order.length) / 3), Math.floor(((k + 1) * order.length) / 3));
    const r = idx.filter((i) => rec[i]).length;
    return { low: rd(fit.predicted[idx[0]!]!, 3), high: rd(fit.predicted[idx[idx.length - 1]!]!, 3), days: idx.length, recorded: r, rate: rd(r / Math.max(1, idx.length), 3) };
  });
  const yl = L.map((i) => yv[i]!);
  const ym = yl.reduce((s, v) => s + v, 0) / yl.length;
  const spread = Math.sqrt(yl.reduce((s, v) => s + (v - ym) ** 2, 0) / Math.max(1, yl.length - 1));
  const worse = worseDirection(column);
  const floor = PRACTICAL_SHARE * spread;
  let side: 1 | -1 | 0 = 0;
  if (Number.isFinite(shift.low) && shift.low > 0 && shift.estimate >= floor && floor > 0) side = 1;
  else if (Number.isFinite(shift.high) && shift.high < 0 && shift.estimate <= -floor && floor > 0) side = -1;
  let verdict: RecordingBiasResult["verdict"] = "no_clear_bias";
  if (side !== 0) {
    if (worse === null) verdict = side > 0 ? "mostly_high_days" : "mostly_low_days";
    else verdict = (side > 0) === (worse === "higher") ? "mostly_bad_days" : "mostly_good_days";
  }
  return {
    column,
    worse,
    from: first,
    to: b,
    eligible,
    thin,
    days,
    recorded: rec,
    features,
    context: ctx,
    recordedMean: fit.recordedMean,
    allDaysMean: fit.allMean,
    shift,
    predicted: fit.predicted,
    bands,
    spread,
    negligible: floor,
    verdict,
    flagged: verdict !== "no_clear_bias",
  };
}

/** The plain sentences of a recording-bias analysis. */
export function recordingWords(d: EngineData, r: RecordingAnalysis): string {
  const col = r.column;
  const unit = d.unit(col);
  const what = columnWords(d, col);
  const isRating = col.startsWith("log.");
  const verb = isRating ? "rated" : "recorded";
  const n = r.days.length;
  const nRec = r.recorded.filter(Boolean).length;
  const pct = Math.round((100 * nRec) / n);
  const measures = listWords(r.features.filter((f) => f !== "weekend" && f !== SHORT_NIGHT).map((f) => columnWords(d, f)));
  const judged = measures ? `Judging from your ${measures}` : "Judging from weekdays and weekends";
  const head = `You ${verb} ${what} on ${nRec} of ${plural(n, "day")} (${pct}%).`;
  if (nRec === n) return `${head} With every day ${verb}, the choice of days cannot have moved the average.`;
  const amt = (v: number) => formatValue(col, unit, v);
  // rounded as shown, so a difference of a few thousandths reads as +0.0, not +0.0018
  const delta = (v: number) => formatDelta(col, unit, rd(v, unit === "score" ? 1 : 2));
  const range = `95% interval ${delta(r.shift.low)} to ${delta(r.shift.high)}`;
  const limit = `This check sees only what your measures show; days ${verb} for reasons they do not reflect would not show here.`;
  // the context column that carries most of the shift
  const top = r.context.reduce((best, c) => (Math.abs(c.contribution) > Math.abs(best.contribution) ? c : best), r.context[0]!);
  const detail = (): string => {
    if (!top || top.recorded === null || top.unrecorded === null) return "";
    if (top.column === SHORT_NIGHT) return `short nights: ${Math.round(100 * top.recorded)}% of the days you ${verb} followed a night under ${duration(SHORT_NIGHT_MIN)} asleep, against ${Math.round(100 * top.unrecorded)}% of the others.`;
    if (top.column === "weekend") return `which days of the week you ${verb}.`;
    const tu = d.unit(top.column);
    return `${columnWords(d, top.column)}: ${formatValue(top.column, tu, top.recorded)} on average on the days you ${verb}, against ${formatValue(top.column, tu, top.unrecorded)} on the others.`;
  };
  if (!r.flagged) {
    if (r.shift.low > -r.negligible && r.shift.high < r.negligible) {
      return `${head} ${judged}, the days you ${verb} looked like the others: their average of ${amt(r.recordedMean)} is close to the ${amt(r.allDaysMean)} estimated for all ${n} days (difference ${delta(r.shift.estimate)}, ${range}). ${limit}`;
    }
    // no verdict, but the interval still reaches differences large enough to matter
    const hint = top && top.column !== "weekend" && Math.abs(top.smd) >= 0.5 && detail() ? ` The days you ${verb} differ most in ${detail()}` : "";
    return `${head} ${judged}, it is not yet clear whether the days you ${verb} were typical: their average of ${amt(r.recordedMean)} compares with ${amt(r.allDaysMean)} estimated for all ${n} days (difference ${delta(r.shift.estimate)}, ${range}), and the interval still includes differences large enough to matter.${hint} More days ${verb} will settle it. ${limit}`;
  }
  const kind = r.verdict === "mostly_bad_days" ? "mostly difficult ones" : r.verdict === "mostly_good_days" ? "mostly good ones" : r.verdict === "mostly_high_days" ? `mostly days with high ${what}` : `mostly days with low ${what}`;
  const look = r.verdict === "mostly_bad_days" ? ` so an average of your ${isRating ? "ratings" : "values"} makes those days look worse than they were.` : r.verdict === "mostly_good_days" ? ` so an average of your ${isRating ? "ratings" : "values"} makes those days look better than they were.` : ".";
  const why = detail() ? ` Most of the difference comes from ${detail()}` : "";
  return `${head} ${judged}, the days you ${verb} were ${kind}: their average of ${amt(r.recordedMean)} differs by ${delta(r.shift.estimate)} from the ${amt(r.allDaysMean)} estimated for all ${n} days (${range}),${look}${why} ${limit}`;
}

/**
 * A recording habit needs more days than most questions, so the default window reaches back a
 * year (like pattern_search), from the first value in it.
 */
export const RECORDING_WINDOW_DAYS = 365;

/**
 * The analysis exactly as `recording_bias` runs it for this column, context and window: the
 * random stream depends only on those, so value_of_information shows the same verdict and
 * interval as the check itself.
 */
export function recordingCheck(d: EngineData, column: string, context: string[] | null, window: Params): RecordingAnalysis {
  const [a, b] = d.window(window, RECORDING_WINDOW_DAYS);
  const rng = createRng(hash32(`recording_bias|${column}|${context ? context.join(",") : "default"}|${a}|${b}`));
  return analyseRecording(d, column, context, a, b, rng);
}

export const recordingBias: MethodDef<RecordingBiasResult> = {
  version: "recording-bias@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("recording_bias", raw, ["column", "context", "from", "to"]);
    step("Reading the day table");
    const column = d.need(str(p, "column", "log.fog"), "column");
    const context = p.context === undefined ? null : strList(p, "context", []);
    if (context) for (const c of context) if (c !== "weekend") d.need(c, "context");
    step("Comparing the days recorded with the days not recorded");
    const r = recordingCheck(d, column, context, p);
    step("Estimating the average over all days");
    const nRec = r.recorded.filter(Boolean).length;
    const result: RecordingBiasResult = {
      column,
      unit: d.unit(column),
      worse: r.worse,
      window: { from: isoDate(r.from), to: isoDate(r.to) },
      eligibleDays: r.eligible,
      thinDays: r.thin,
      recordedDays: nRec,
      unrecordedDays: r.days.length - nRec,
      coverage: rd(nRec / r.days.length, 3),
      context: r.context,
      recordedMean: rd(r.recordedMean, 3),
      allDaysMean: rd(r.allDaysMean, 3),
      shift: { estimate: rd(r.shift.estimate, 3), low: rd(r.shift.low, 3), high: rd(r.shift.high, 3), level: 0.95 },
      negligible: rd(r.negligible, 3),
      bands: r.bands,
      verdict: r.verdict,
      flagged: r.flagged,
      maturity: "association",
    };
    return { result, summary: recordingWords(d, r), days: r.days.length };
  },
};
