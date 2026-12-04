/**
 * value_of_information (PLAN.md 22.6, A70; X12): for an open question, which extra input would
 * most narrow its uncertainty, and by how much (NOTES N17, N18).
 *
 * Two kinds of question. With a driver ("short_sleep", "alcohol", a tag or a column), the
 * question is the difference in the outcome between exposed days and other days, with the
 * exposure rules of matched_days (N6). With driver "none" (X12), it is the outcome's change
 * across the coming `horizonDays`, the slope a sparse or irregular record makes unstable (A34).
 *
 * The outcome's day-to-day noise is an AR(1) around the group means (the difference) or white
 * noise around a smooth level (the trend, from values at most three days apart). For any set of
 * observation days the variance of the estimate is then exact, and it is accumulated day by day
 * in O(1) per day (the AR(1) kernel φ^|t−s| factorises), so every week of every simulated future
 * is evaluated. The future is drawn from your own past: each coming week copies a random past
 * week (which days were exposed, and which you recorded), so the plans are compared on the
 * same simulated weeks. Plans: as you record now, k set days a week chosen in advance (k = 1 to
 * 7), and, when the driver is often unknown, the driver recorded every day.
 *
 * A plan answers the question when its 95% interval is no wider than the meaningful difference m
 * (half-width m/2): such an interval either excludes zero or lies within ±m, whatever the estimate
 * turns out to be. The interval you have now also answers it when it already lies wholly beyond
 * ±m or wholly inside ±m. The recommendation is the plan with the fewest entries a week that
 * answers the question by the horizon. When the
 * recording-bias check (A86) finds the outcome recorded mostly on bad (or good) days, more of the
 * same cannot settle the question however precise it gets, so only plans whose days are fixed in
 * advance are recommended, and they are projected from their own new entries alone.
 */
import type { RecordingBiasResult, ValueOfInformationResult, VoiPlan, VoiPlanId } from "../../contracts/engine";
import type { CanonicalUnit } from "../../contracts/types";
import { createRng, hash32 } from "../../util/random";
import { weekdayOf, weekStartOf } from "../../util/tz";
import { CHANGE_FLOORS, checkParams, engineError, int, isNightly, isCoreError, rd, SHORT_NIGHT_MIN, stableJson, str, type EngineData } from "../data";
import { duration, formatAmount, formatDelta, plural, upperFirst } from "../format";
import { robustSummary } from "../stats/robust";
import type { MethodDef } from "./common";
import { exposureFor } from "./exposure";
import { columnWords, listWords, recordingCheck } from "./recordingbias";

const Z = 1.959963984540054;
/** The longest future simulated (12 weeks): days to answer are looked for up to here. */
export const HMAX = 84;
const SIMS = 200;
const MIN_ELIGIBLE = 14;
const MIN_RECORDED = 6;
/** Below this share of eligible days with the driver known, recording the driver is offered as a plan. */
const DRIVER_KNOWN = 0.9;
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** k days of the week spread evenly (0 Monday … 6 Sunday): 1 → Thursday, 3 → Tuesday, Thursday, Saturday, 7 → every day. */
export function planWeekdays(k: number): number[] {
  return Array.from({ length: k }, (_, i) => Math.floor(((i + 0.5) * 7) / k));
}

/**
 * The exact variance (over σ²) of a difference in means under AR(1) noise, built up one day at a
 * time: s11, s00 and s10 are Σ φ^|t−s| over ordered pairs within and between the two groups, and
 * a1, a0 carry each group's past observations decayed to the current day.
 */
export class DiffAccumulator {
  s11 = 0;
  s00 = 0;
  s10 = 0;
  n1 = 0;
  n0 = 0;
  a1 = 0;
  a0 = 0;
  constructor(readonly phi: number) {}

  clone(): DiffAccumulator {
    return Object.assign(new DiffAccumulator(this.phi), this);
  }

  /** One day: an observation in group 1 or 0, or none (−1); then the day passes. */
  day(g: number): void {
    if (g === 1) {
      this.s11 += 1 + 2 * this.a1;
      this.s10 += this.a0;
      this.n1++;
      this.a1 += 1;
    } else if (g === 0) {
      this.s00 += 1 + 2 * this.a0;
      this.s10 += this.a1;
      this.n0++;
      this.a0 += 1;
    }
    this.a1 *= this.phi;
    this.a0 *= this.phi;
  }

  /** Var(mean₁ − mean₀) / σ², Infinity with fewer than two observations in a group. */
  variance(): number {
    const { n1, n0 } = this;
    if (n1 < 2 || n0 < 2) return Infinity;
    return Math.max(0, this.s11 / (n1 * n1) + this.s00 / (n0 * n0) - (2 * this.s10) / (n1 * n0));
  }
}

/** Var(slope × H) / σ² for white noise at relative times t, Infinity with fewer than three. */
export class TrendAccumulator {
  n = 0;
  st = 0;
  stt = 0;
  constructor(readonly horizon: number) {}

  add(t: number): void {
    this.n++;
    this.st += t;
    this.stt += t * t;
  }

  variance(): number {
    if (this.n < 3) return Infinity;
    const sxx = this.stt - (this.st * this.st) / this.n;
    return sxx > 1e-9 ? (this.horizon * this.horizon) / sxx : Infinity;
  }
}

/** The lag-1 autocorrelation of residuals by day, from pairs one day apart (or two, square-rooted), clamped to [0, 0.9]. */
export function residualPhi(res: Map<number, number>): number {
  const at = (gap: number) => {
    let num = 0;
    let da = 0;
    let db = 0;
    let n = 0;
    for (const [day, r] of res) {
      const s = res.get(day + gap);
      if (s === undefined) continue;
      num += r * s;
      da += r * r;
      db += s * s;
      n++;
    }
    return n >= 8 && da > 0 && db > 0 ? num / Math.sqrt(da * db) : NaN;
  };
  const r1 = at(1);
  if (Number.isFinite(r1)) return Math.max(0, Math.min(0.9, r1));
  const r2 = at(2);
  if (Number.isFinite(r2)) return Math.max(0, Math.min(0.9, Math.sqrt(Math.max(0, r2))));
  return 0;
}

/** White noise around a smooth level, from pairs of values at most three days apart: σ² ≈ mean of (difference²) / 2, gross outliers left out. */
export function levelNoise(values: Map<number, number>): number {
  const sq: number[] = [];
  const days = [...values.keys()].sort((x, y) => x - y);
  for (let i = 1; i < days.length; i++) if (days[i]! - days[i - 1]! <= 3) sq.push((values.get(days[i]!)! - values.get(days[i - 1]!)!) ** 2);
  if (sq.length < 5) return NaN;
  const sorted = sq.slice().sort((x, y) => x - y);
  const med = sorted[Math.floor(sorted.length / 2)]!;
  const kept = med > 0 ? sq.filter((v) => v <= 25 * med) : sq;
  return Math.sqrt(kept.reduce((s, v) => s + v, 0) / kept.length / 2);
}

interface Cell {
  /** 1 exposed, 0 not, −1 unknown (always −1 for a trend). */
  state: number;
  rec: boolean;
}

interface PlanSpec {
  id: VoiPlanId;
  weekdays: number[];
  removesBias: boolean;
  /** Projected from new entries alone (a fresh start), instead of adding to the past. */
  fresh: boolean;
  recorded(cell: Cell, weekday: number): boolean;
  /** Unknown driver states drawn as known (the driver recorded every day). */
  fill: boolean;
}

interface Words {
  o: string;
  kind: "rating" | "weight" | "other";
  when: string;
  noun: string;
  /** "rated afternoon fog", "weighed in". */
  past: string;
  /** "rating afternoon fog", "weighing in". */
  ing: string;
  /** "rated", "weighed in", "recorded": the days you … */
  did: string;
}

function outcomeWords(d: EngineData, outcome: string): Words {
  const o = columnWords(d, outcome);
  if (outcome.startsWith("log.") && d.unit(outcome) === "score") return { o, kind: "rating", when: outcome === "log.fog" ? " at 3 pm" : "", noun: "rating", past: `rated ${o}`, ing: `rating ${o}`, did: "rated" };
  if (outcome === "weight") return { o, kind: "weight", when: " each morning", noun: "weigh-in", past: "weighed yourself", ing: "weighing yourself", did: "weighed yourself" };
  return { o, kind: "other", when: "", noun: "recording", past: `recorded ${o}`, ing: `recording ${o}`, did: "recorded" };
}

/** How the exposed and other days are named, and how the driver would be recorded every day. */
function driverWords(d: EngineData, driver: string, outcome: string): { exposed: string; other: string; record: string } {
  const watch = "Wear your watch to bed every night, so every night's sleep is recorded";
  if (driver === "short_sleep") return { exposed: `after nights under ${duration(SHORT_NIGHT_MIN)} asleep`, other: "after longer nights", record: watch };
  if (driver === "alcohol") return { exposed: "after evenings with alcohol", other: "after evenings without", record: "Open the log every evening, even with nothing to tag, so evenings without alcohol are known" };
  const w = columnWords(d, driver);
  const lag = isNightly(outcome) && !isNightly(driver) ? " the day before" : "";
  if (driver.startsWith("log.") && d.unit(driver) === "count")
    return { exposed: `when ${w} was logged${lag}`, other: "otherwise", record: `Open the log every day, even with nothing to tag, so days without ${w} are known` };
  return { exposed: `when ${w} was above its median${lag}`, other: "when it was not", record: isNightly(driver) ? watch : `Keep ${w} recorded every day` };
}

const weeksWords = (days: number) => (days % 7 === 0 ? (days === 7 ? "week" : `${days / 7} weeks`) : `${days} days`);
const pct = (x: number) => `${Math.round(100 * x)}%`;

function sizeWords(col: string, unit: CanonicalUnit, m: number, trend: boolean): string {
  const what = trend ? "change" : "difference";
  if (unit === "score") return `a ${formatAmount(col, unit, m)}-point ${what}`;
  return `a ${what} of ${formatAmount(col, unit, m)}`;
}

function median(xs: number[]): number {
  const s = xs.slice().sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)]! : NaN;
}

export const valueOfInformation: MethodDef<ValueOfInformationResult> = {
  version: "value-of-information@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("value_of_information", raw, ["outcome", "driver", "horizonDays", "meaningful", "from", "to"]);
    step("Reading the day table");
    const outcome = d.need(str(p, "outcome", "log.fog"), "outcome");
    const driver = str(p, "driver", "short_sleep");
    if (driver === outcome) throw engineError("invalid_query", "The driver must be something other than the outcome itself.");
    const H = int(p, "horizonDays", 28, 7, HMAX);
    if (p.meaningful !== undefined && !(typeof p.meaningful === "number" && Number.isFinite(p.meaningful) && p.meaningful > 0))
      throw engineError("invalid_query", "Parameter meaningful must be a number above 0, in the outcome's unit.");
    const trend = driver === "none";
    const [a, b] = d.window(p);
    const unit = d.unit(outcome);
    const y = d.series(outcome);
    let first = -1;
    for (let day = a; day <= b && first < 0; day++) if (Number.isFinite(y(day))) first = day;
    if (first < 0) throw engineError("not_found", `${upperFirst(columnWords(d, outcome))} has no values in the window, so there is nothing to project from.`);
    const eligible = b - first + 1;
    if (eligible < MIN_ELIGIBLE) throw engineError("not_found", `${upperFirst(columnWords(d, outcome))} was first recorded ${eligible} days before the end of the window; projecting needs at least ${MIN_ELIGIBLE} days.`);
    const expo = trend ? null : exposureFor(d, driver, outcome, [first, b]);
    const state = (day: number) => {
      if (!expo) return -1;
      const s = expo.at(day);
      return s === null ? -1 : s ? 1 : 0;
    };
    const values = new Map<number, number>();
    for (let day = first; day <= b; day++) if (Number.isFinite(y(day))) values.set(day, y(day));
    if (values.size < MIN_RECORDED) throw engineError("not_found", `Only ${values.size} values of ${columnWords(d, outcome)} since ${first}; projecting needs ${MIN_RECORDED}.`);
    const spread = robustSummary([...values.values()]).spread;
    const m = typeof p.meaningful === "number" ? p.meaningful : (CHANGE_FLOORS[outcome] ?? (outcome.startsWith("log.") && unit === "score" ? 1.5 : 0.5 * (spread > 0 ? spread : 1)));
    const target = m / 2;
    /**
     * How an interval already settles the question: narrow enough ("precise"), wholly beyond +m or
     * −m ("above", "below"), or wholly inside ±m ("within"); null when it does not.
     */
    const settles = (low: number, high: number, hw: number): "precise" | "above" | "below" | "within" | null =>
      hw <= target ? "precise" : low >= m ? "above" : high <= -m ? "below" : low > -m && high < m ? "within" : null;
    const w = outcomeWords(d, outcome);
    const dw = trend ? null : driverWords(d, driver, outcome);

    step("Fitting the day-to-day noise");
    // groups, the current estimate and the noise
    let sd = NaN;
    let phi = 0;
    let now: ValueOfInformationResult["now"] = null;
    let known = 0;
    let exposedDays = 0;
    const recIn = { 1: 0, 0: 0 } as Record<number, number>;
    const hist = new DiffAccumulator(0);
    if (!trend) {
      const sums = { 1: 0, 0: 0 } as Record<number, number>;
      const ns = { 1: 0, 0: 0 } as Record<number, number>;
      for (let day = first; day <= b; day++) {
        const s = state(day);
        if (s < 0) continue;
        known++;
        if (s === 1) exposedDays++;
        if (values.has(day)) {
          sums[s] += values.get(day)!;
          ns[s]++;
          recIn[s]++;
        }
      }
      const mean = (g: number) => (ns[g] ? sums[g]! / ns[g]! : NaN);
      const res = new Map<number, number>();
      for (let day = first; day <= b; day++) {
        const s = state(day);
        if (s >= 0 && values.has(day) && ns[s]! >= 1) res.set(day, values.get(day)! - mean(s));
      }
      let ss = 0;
      for (const r of res.values()) ss += r * r;
      sd = res.size > 2 ? Math.sqrt(ss / (res.size - 2)) : NaN;
      if (!(sd > 0)) sd = spread > 0 ? spread : 1;
      phi = residualPhi(res);
      const acc = new DiffAccumulator(phi);
      for (let day = first; day <= b; day++) {
        const s = state(day);
        acc.day(s >= 0 && values.has(day) ? s : -1);
      }
      Object.assign(hist, acc);
      const v = acc.variance();
      if (Number.isFinite(v) && ns[1]! >= 2 && ns[0]! >= 2) {
        const est = mean(1) - mean(0);
        const hw = Z * sd * Math.sqrt(v);
        now = { estimate: rd(est, 3), low: rd(est - hw, 3), high: rd(est + hw, 3), halfWidth: rd(hw, 3), n: ns[1]! + ns[0]!, answered: false };
      }
    } else {
      sd = levelNoise(values);
      if (!(sd > 0)) sd = spread > 0 ? spread : 1;
      // the change across the last H days of the window
      const t: number[] = [];
      const v: number[] = [];
      for (let day = Math.max(first, b - H + 1); day <= b; day++) if (values.has(day)) (t.push(day - (b - H + 1)), v.push(values.get(day)!));
      const acc = new TrendAccumulator(H);
      for (const x of t) acc.add(x);
      const varr = acc.variance();
      if (Number.isFinite(varr)) {
        const tm = t.reduce((s, x) => s + x, 0) / t.length;
        const vm = v.reduce((s, x) => s + x, 0) / v.length;
        let sxy = 0;
        let sxx = 0;
        for (let i = 0; i < t.length; i++) {
          sxy += (t[i]! - tm) * (v[i]! - vm);
          sxx += (t[i]! - tm) ** 2;
        }
        const est = (sxy / sxx) * H;
        const hw = Z * sd * Math.sqrt(varr);
        now = { estimate: rd(est, 3), low: rd(est - hw, 3), high: rd(est + hw, 3), halfWidth: rd(hw, 3), n: t.length, answered: false };
      }
    }
    // judged on the numbers as reported, so the words and the flag agree with what is shown
    const settled = now ? settles(now.low, now.high, now.halfWidth) : null;
    if (now) now.answered = settled !== null;
    const recording: ValueOfInformationResult["recording"] = {
      overall: rd(values.size / eligible, 3),
      exposed: !trend && exposedDays > 0 ? rd(recIn[1]! / exposedDays, 3) : null,
      other: !trend && known - exposedDays > 0 ? rd(recIn[0]! / (known - exposedDays), 3) : null,
    };

    step("Checking whether the outcome was recorded mostly on certain days");
    let bias: ValueOfInformationResult["recordingBias"] = null;
    let biasVerdict: RecordingBiasResult["verdict"] = "no_clear_bias";
    try {
      // the same check, window and random stream as recording_bias on the outcome (a year by default)
      const r = recordingCheck(d, outcome, null, p);
      biasVerdict = r.verdict;
      bias = { verdict: r.verdict, shift: rd(r.shift.estimate, 3), low: rd(r.shift.low, 3), high: rd(r.shift.high, 3) };
    } catch (e) {
      if (!isCoreError(e)) throw e;
    }
    const flagged = biasVerdict !== "no_clear_bias";

    step("Simulating the coming weeks under each plan");
    // past weeks to draw the future from: each Monday-to-Sunday week inside the eligible days
    const chunks: Cell[][] = [];
    for (let wk = weekStartOf(first) < first ? weekStartOf(first) + 7 : first; wk + 6 <= b; wk += 7) chunks.push(Array.from({ length: 7 }, (_, i) => ({ state: state(wk + i), rec: values.has(wk + i) })));
    if (!chunks.length) throw engineError("not_found", "There is no whole week of history to project from.");
    const exposedShare = known ? exposedDays / known : 0.5;
    const specs: PlanSpec[] = [{ id: "as_now", weekdays: [], removesBias: false, fresh: false, recorded: (c) => c.rec, fill: false }];
    for (let k = 1; k <= 7; k++) {
      const set = new Set(planWeekdays(k));
      specs.push({ id: `days_${k}` as VoiPlanId, weekdays: [...set], removesBias: true, fresh: flagged, recorded: (_c, wd) => set.has(wd), fill: false });
    }
    if (!trend && known / eligible < DRIVER_KNOWN) specs.push({ id: "record_driver", weekdays: [], removesBias: false, fresh: false, recorded: (c) => c.rec, fill: true });
    const span = trend ? H : HMAX;
    // hw[plan][sim][day−1]: the 95% half-width after `day` coming days
    const hw = specs.map(() => Array.from({ length: SIMS }, () => new Float64Array(span)));
    const entries = specs.map(() => 0);
    const usable = specs.map(() => 0);
    const seed = `voi|${stableJson(p)}|${outcome}|${driver}|${a}|${b}`;
    for (let s = 0; s < SIMS; s++) {
      const rng = createRng(hash32(`${seed}|${s}`));
      const cells: Cell[] = [];
      const draws: number[] = [];
      let chunk: Cell[] = chunks[0]!;
      let wk = NaN;
      for (let f = 1; f <= span; f++) {
        const day = b + f;
        if (weekStartOf(day) !== wk) {
          wk = weekStartOf(day);
          chunk = chunks[rng.int(chunks.length)]!;
        }
        cells.push(chunk[weekdayOf(day)]!);
        draws.push(rng.next());
      }
      specs.forEach((spec, k) => {
        const out = hw[k]![s]!;
        if (trend) {
          const acc = new TrendAccumulator(H);
          for (let f = 1; f <= span; f++) {
            const r = spec.recorded(cells[f - 1]!, weekdayOf(b + f));
            if (r) acc.add(f - 1);
            if (r) (entries[k]++, usable[k]++);
            out[f - 1] = Z * sd * Math.sqrt(acc.variance());
          }
          return;
        }
        const acc = spec.fresh ? new DiffAccumulator(phi) : hist.clone();
        for (let f = 1; f <= span; f++) {
          const c = cells[f - 1]!;
          const r = spec.recorded(c, weekdayOf(b + f));
          const st = c.state >= 0 ? c.state : spec.fill ? (draws[f - 1]! < exposedShare ? 1 : 0) : -1;
          acc.day(r && st >= 0 ? st : -1);
          if (f <= H) {
            if (r) entries[k]++;
            if (r && st >= 0) usable[k]++;
          }
          out[f - 1] = Z * sd * Math.sqrt(acc.variance());
        }
      });
    }

    step("Comparing the plans");
    const medianAt = (k: number, day: number) => median(hw[k]!.map((row) => row[day - 1]!));
    const plans: VoiPlan[] = specs.map((spec, k) => {
      const atH = medianAt(k, H);
      let daysToAnswer: number | null = null;
      if (!trend) for (let wks = 1; wks * 7 <= HMAX && daysToAnswer === null; wks++) if (medianAt(k, wks * 7) <= target) daysToAnswer = wks * 7;
      return {
        id: spec.id,
        label: "",
        weekdays: spec.weekdays,
        entriesPerWeek: rd((entries[k]! / SIMS / H) * 7, 2),
        coverage: rd(usable[k]! / SIMS / H, 3),
        halfWidth: Number.isFinite(atH) ? rd(atH, 3) : null,
        chance: rd(hw[k]!.filter((row) => row[H - 1]! <= target).length / SIMS, 3),
        daysToAnswer,
        removesBias: spec.removesBias,
        marginal: null,
      };
    });
    for (let k = 2; k <= 7; k++) {
      const cur = plans[k]!;
      const prev = plans[k - 1]!;
      cur.marginal = { coverage: rd(cur.coverage - prev.coverage, 3), halfWidth: cur.halfWidth !== null && prev.halfWidth !== null ? rd(cur.halfWidth - prev.halfWidth, 3) : null };
    }

    // the recommendation
    const asNow = plans[0]!;
    const answersAtH = (pl: VoiPlan) => pl.halfWidth !== null && pl.halfWidth <= target;
    let best: VoiPlan | null = null;
    if (!(now?.answered && !flagged && !trend)) {
      const candidates = plans.filter((pl) => pl.id !== "as_now" && (!flagged || pl.removesBias));
      if (!flagged && answersAtH(asNow)) best = asNow;
      else {
        const answering = candidates.filter(answersAtH).sort((x, y) => x.entriesPerWeek - y.entriesPerWeek || x.halfWidth! - y.halfWidth!);
        best =
          answering[0] ??
          candidates
            .filter((pl) => pl.halfWidth !== null)
            .sort((x, y) => x.halfWidth! - y.halfWidth! || x.entriesPerWeek - y.entriesPerWeek)[0] ??
          null;
      }
    }

    // words
    const amount = (v: number) => `${formatAmount(outcome, unit, v)}${unit === "score" ? (Math.abs(v) === 1 ? " point" : " points") : ""}`;
    const pm = (v: number | null) => (v === null ? "an unknown amount" : `±${formatAmount(outcome, unit, v)}`);
    const period = weeksWords(H);
    const dayPhrase = (pl: VoiPlan) => {
      const k = pl.weekdays.length;
      return k === 7 ? "every day" : `on ${k} set ${k === 1 ? "day" : "days"} a week (${listWords(pl.weekdays.map((i) => WEEKDAYS[i]!))})`;
    };
    const ordinary = w.kind === "rating" ? ", on ordinary days as well as difficult ones" : "";
    const tail = (pl: VoiPlan) => (pl.weekdays.length === 7 ? ordinary : `, chosen in advance whatever the day is like${w.kind === "rating" ? ", so ordinary days are rated as well as difficult ones" : ""}`);
    const act = w.kind === "rating" ? `Rate ${w.o}${w.when}` : w.kind === "weight" ? "Weigh yourself in the morning" : `Record ${w.o}`;
    for (const pl of plans) {
      if (pl.id === "as_now") pl.label = `Keep ${w.ing} as you do now`;
      else if (pl.id === "record_driver") pl.label = dw!.record;
      else pl.label = `${act} ${dayPhrase(pl)}${tail(pl)}`;
    }
    const inputFor = (pl: VoiPlan): string => {
      if (pl.id === "as_now") return `Keep ${w.ing} as you do now for the next ${period}`;
      if (pl.id === "record_driver") return `${pl.label}, for the next ${period}`;
      if (w.kind === "rating") return `A ten-second rating of ${w.o}${w.when} ${dayPhrase(pl)} for the next ${period}${tail(pl)}`;
      return `${act} ${dayPhrase(pl)} for the next ${period}${tail(pl)}`;
    };
    const question = trend ? `Is ${w.o} changing over the next ${period}?` : `Is ${w.o} different ${dw!.exposed} than ${dw!.other}?`;
    const size = sizeWords(outcome, unit, m, trend);
    const lines: string[] = [question];
    if (now) {
      const range = `95% interval ${formatDelta(outcome, unit, now.low)} to ${formatDelta(outcome, unit, now.high)}`;
      const head = trend
        ? `Over the last ${period}, ${w.o} changed by ${formatDelta(outcome, unit, now.estimate)} (${range}, from ${plural(now.n, w.noun)}).`
        : `Over the last ${eligible} days, ${w.o} was ${amount(Math.abs(now.estimate))} ${now.estimate >= 0 ? "higher" : "lower"} ${dw!.exposed} than ${dw!.other} (${range}, from ${now.n} days).`;
      const what = trend ? "change" : "difference";
      const typical = flagged ? " if the days behind it were typical ones" : "";
      const verdict =
        settled === "precise"
          ? `${flagged ? "That would be" : "That is"} precise enough to tell ${size}${typical}.`
          : settled === "above" || settled === "below"
            ? `${flagged ? "That would show" : "That already shows"} a ${what} of more than ${amount(m)}${typical}.`
            : settled === "within"
              ? `${flagged ? "That would rule" : "That already rules"} out a ${what} of ${amount(m)} or more${typical}.`
              : `That is too wide to tell ${size}: the interval would need to be within ${pm(target)}.`;
      lines.push(`${head} ${verdict}`);
    } else lines.push(`There are too few values ${trend ? `in the last ${period}` : `in each group`} to say anything yet; to tell ${size}, the 95% interval would need to be within ${pm(target)}.`);
    if (trend) lines.push(`You ${w.past} on about ${formatAmount("count", "count", Math.round(10 * recording.overall * 7) / 10)} days a week (${pct(recording.overall)} of days).`);
    else if (recording.exposed !== null && recording.other !== null) lines.push(`You ${w.past} on ${pct(recording.exposed)} of days ${dw!.exposed} and on ${pct(recording.other)} of days ${dw!.other}.`);
    if (flagged && bias) {
      const kind = biasVerdict === "mostly_bad_days" ? "difficult ones" : biasVerdict === "mostly_good_days" ? "good ones" : biasVerdict === "mostly_high_days" ? `days with high ${w.o}` : `days with low ${w.o}`;
      lines.push(
        `Judging from your other measures, the days you ${w.did} were mostly ${kind}, so more of the same would keep describing that kind of day however precise it got. The plans that fix the days in advance are judged on their own new entries alone.`,
      );
    }
    const asNowHw = asNow.halfWidth;
    let advice: string;
    let why: string;
    let rec: string;
    if (!best) {
      advice = `Nothing more is needed: your records already answer this${settled === "precise" ? " precisely" : ""}.`;
      why =
        settled === "above" || settled === "below"
          ? `The 95% interval already lies wholly ${settled === "above" ? "above" : "below"} ${formatDelta(outcome, unit, settled === "above" ? m : -m)}, so ${w.o} is more than ${amount(m)} ${settled === "above" ? "higher" : "lower"} ${dw!.exposed}.`
          : settled === "within"
            ? `The 95% interval already lies within ${pm(m)}, so any difference is smaller than ${amount(m)}.`
            : `The 95% interval is already within ${pm(target)}, narrow enough to tell ${size}.`;
      rec = advice;
    } else if (best.id === "as_now") {
      advice = inputFor(best);
      why = `If you keep ${w.ing} as you do, the 95% interval should be about ${pm(asNowHw)} after ${period}, narrow enough to tell ${size}.`;
      rec = `Nothing extra is needed: ${why.charAt(0).toLowerCase()}${why.slice(1)}`;
    } else {
      advice = inputFor(best);
      const compare = flagged ? ` Continuing as now would give about ${pm(asNowHw)}, still on the same kind of day.` : ` Continuing as now would give about ${pm(asNowHw)}.`;
      if (answersAtH(best)) {
        why = `This would narrow the 95% interval to about ${pm(best.halfWidth)} within ${period}, enough to tell ${size}.${compare}`;
        rec = `The smallest input that would answer it: ${advice.charAt(0).toLowerCase()}${advice.slice(1)}. ${why}`;
      } else {
        const longer = trend ? "" : best.daysToAnswer !== null ? `, and would answer it in about ${weeksWords(best.daysToAnswer)}` : ", and would take more than 12 weeks";
        why = `No plan answers it within ${period}; this one comes closest, with a 95% interval of about ${pm(best.halfWidth)} by then${longer}.${compare}`;
        rec = `The input that comes closest: ${advice.charAt(0).toLowerCase()}${advice.slice(1)}. ${why}`;
      }
    }
    lines.push(best && best.id !== "as_now" && answersAtH(best) ? `${rec} In ${pct(best.chance)} of simulated futures the interval got within ${pm(target)} by then.` : rec);
    // what each extra entry a week adds (X12)
    if (best && best.id.startsWith("days_")) {
      const k = best.weekdays.length;
      const from = formatAmount("count", "count", Math.round(10 * asNow.entriesPerWeek) / 10);
      // with a lean in the past days, the plans start afresh, so their interval is not comparable with continuing as now
      const narrows = flagged ? "" : ` and the 95% interval from about ${pm(asNowHw)} to ${pm(best.halfWidth)}`;
      lines.push(`Each extra ${w.noun} a week covers one more day in seven: going from about ${from} to ${k} a week takes the share of days covered from ${pct(asNow.coverage)} to ${pct(best.coverage)}${narrows}.`);
    }
    const result: ValueOfInformationResult = {
      outcome,
      unit,
      driver,
      driverRule: expo ? expo.rule : "none",
      estimand: trend ? "trend" : "difference",
      question,
      meaningful: rd(m, 3),
      target: rd(target, 3),
      horizonDays: H,
      now,
      recording,
      noise: { sd: rd(sd, 3), phi: rd(phi, 3) },
      recordingBias: bias,
      plans,
      best: best ? best.id : null,
      measureNext: { question, smallestInput: advice.endsWith(".") ? advice : `${advice}.`, why },
      lines,
    };
    const summary = `${question} ${rec}`;
    return { result, summary, days: values.size };
  },
};
