/**
 * The recording methods on invented day frames (synthetic data only): the recording-bias check
 * (A86, NOTES N16) and the value of information (A70, X12; NOTES N17 to N19).
 *
 * Each world has 180 days of sleep, bedtime, steps and resting heart rate, an afternoon fog
 * rating that jumps after nights under 6 hours, and a way of choosing which days get rated.
 * The tests check planted biases are flagged and absent ones are not, that the interval covers
 * the true shift, that the exact variances match brute force and simulation, and that the plans
 * and words come out as the decision rules say.
 */
import { describe, expect, it } from "vitest";
import type { RecordingBiasResult, ValueOfInformationResult } from "@/contracts/engine";
import type { CoreError } from "@/contracts/types";
import type { DayFrame } from "@/engine/frame";
import { analyseRecording } from "@/engine/methods/recordingbias";
import { DiffAccumulator, levelNoise, planWeekdays, residualPhi, TrendAccumulator } from "@/engine/methods/voi";
import { EngineData } from "@/engine/data";
import { runEngine } from "@/engine/run";
import { createRng, type Rng } from "@/util/random";
import { isoDate, parseIsoDate } from "@/util/tz";

type Chooser = (v: { fog: number; asleep: number; mood: number; day: number }, rng: Rng) => boolean;

interface WorldOptions {
  n?: number;
  /** Which days get a fog rating. */
  fog?: Chooser;
  /** Which days get a mood rating; mood is drawn on its own, or tied to short nights. */
  mood?: Chooser;
  moodTied?: boolean;
  /** Which days have a weigh-in (default Tuesdays and Saturdays). */
  weigh?: (day: number, rng: Rng) => boolean;
  /** Share of nights the watch missed. */
  missedNights?: number;
  /** How much higher fog is after a night under 6 hours (default 3.5 points). */
  fogJump?: number;
}

const D0 = parseIsoDate("2026-03-02"); // a Monday

/** An invented world: the frame, and every day's true fog and mood. */
function world(seed: string, o: WorldOptions = {}): { frame: DayFrame; fog: number[]; mood: number[] } {
  const n = o.n ?? 180;
  const rng = createRng(seed);
  const cols: Record<string, Float64Array> = {};
  for (const c of ["sleep.asleep", "sleep.onset", "steps", "hr.resting", "cov.sleep", "log.fog", "log.mood", "weight"]) cols[c] = new Float64Array(n).fill(NaN);
  const fogs: number[] = [];
  const moods: number[] = [];
  let e = 0;
  let level = 0;
  for (let i = 0; i < n; i++) {
    e = 0.3 * e + rng.normal() * 48;
    const asleep = 420 + e;
    const missed = rng.next() < (o.missedNights ?? 0);
    cols["cov.sleep"]![i] = missed ? 0 : 1;
    if (!missed) {
      cols["sleep.asleep"]![i] = asleep;
      cols["sleep.onset"]![i] = 1410 + rng.normal() * 30 - 0.3 * e;
    }
    cols["steps"]![i] = 8000 + rng.normal() * 2500;
    cols["hr.resting"]![i] = 55 + rng.normal() * 2;
    const fog = Math.max(0, Math.min(10, Math.round(2 + (asleep < 360 ? (o.fogJump ?? 3.5) : 0) + rng.normal() * 1.2)));
    // mood on its own (as the generator draws it), or as tied to short nights as fog is
    const mood = Math.max(1, Math.min(7, Math.round(o.moodTied ? 5 - (asleep < 360 ? 3 : 0) + 0.8 * rng.normal() : 4.3 + 1.4 * rng.normal())));
    fogs.push(fog);
    moods.push(mood);
    const v = { fog, asleep, mood, day: D0 + i };
    if ((o.fog ?? (() => true))(v, rng)) cols["log.fog"]![i] = fog;
    if (o.mood && o.mood(v, rng)) cols["log.mood"]![i] = mood;
    level = 0.97 * level + rng.normal() * 0.08;
    const wd = i % 7;
    if (o.weigh ? o.weigh(D0 + i, rng) : wd === 1 || wd === 5) cols["weight"]![i] = 78 + level + rng.normal() * 0.35;
  }
  const info: DayFrame["info"] = {
    "sleep.asleep": { label: "Time asleep", unit: "min", maturity: "device_estimate" },
    "sleep.onset": { label: "Fell asleep", unit: "clock", maturity: "device_estimate" },
    steps: { label: "Steps", unit: "count", maturity: "recorded_event" },
    "hr.resting": { label: "Resting heart rate", unit: "count/min", maturity: "device_estimate" },
    "cov.sleep": { label: "Sleep recorded", unit: "none", maturity: "calculated" },
    "log.fog": { label: "Afternoon fog (0–10)", unit: "score", maturity: "recorded_event" },
    "log.mood": { label: "Mood (0–10)", unit: "score", maturity: "recorded_event" },
    weight: { label: "Weight", unit: "kg", maturity: "recorded_event" },
  };
  if (!o.mood) {
    delete cols["log.mood"];
    delete info["log.mood"];
  }
  return { frame: { firstDay: D0, dates: Array.from({ length: n }, (_, i) => isoDate(D0 + i)), columns: cols, info }, fog: fogs, mood: moods };
}

/** Rated on 90% of bad days (fog 5 or more) and 15% of the others. */
const badDaysOnly: Chooser = ({ fog }, rng) => rng.next() < (fog >= 5 ? 0.9 : 0.15);
const atRandom =
  (p: number): Chooser =>
  (_v, rng) =>
    rng.next() < p;

const rb = (frame: DayFrame, params: Record<string, unknown> = {}) => runEngine(frame, "recording_bias", params) as { result: RecordingBiasResult; summary: string; days: number };
const voi = (frame: DayFrame, params: Record<string, unknown> = {}) => runEngine(frame, "value_of_information", params) as { result: ValueOfInformationResult; summary: string; days: number };

function errorOf(f: () => unknown): CoreError {
  try {
    f();
  } catch (e) {
    return e as CoreError;
  }
  throw new Error("expected an error");
}

/** The true shift of a world: the recorded days' mean minus the mean over every eligible day. */
function trueShift(col: Float64Array, truth: number[]): number {
  let first = 0;
  while (!Number.isFinite(col[first])) first++;
  const all = truth.slice(first);
  const rec = all.filter((_, i) => Number.isFinite(col[first + i]));
  return rec.reduce((s, v) => s + v, 0) / rec.length - all.reduce((s, v) => s + v, 0) / all.length;
}

describe("recording_bias", () => {
  it("flags fog rated mostly on bad days, and names short nights", () => {
    for (let s = 0; s < 10; s++) {
      const { frame } = world(`bad-${s}`, { fog: badDaysOnly });
      const { result: r, summary } = rb(frame);
      expect(r.verdict, `world ${s}`).toBe("mostly_bad_days");
      expect(r.flagged).toBe(true);
      expect(r.shift.low).toBeGreaterThan(0);
      // the days you rated followed shorter nights, and more of them were short
      const asleep = r.context.find((c) => c.column === "sleep.asleep")!;
      const short = r.context.find((c) => c.column === "short_night")!;
      expect(asleep.recorded!).toBeLessThan(asleep.unrecorded!);
      expect(short.recorded!).toBeGreaterThan(short.unrecorded!);
      // days whose context predicts worse fog were rated more often
      expect(r.bands[2]!.rate).toBeGreaterThan(r.bands[0]!.rate);
      expect(summary).toMatch(/^You rated afternoon fog on \d+ of \d+ days \(\d+%\)\. Judging from your time asleep, bedtime, steps and resting heart rate, the days you rated were mostly difficult ones: /);
      expect(summary).toContain("so an average of your ratings makes those days look worse than they were.");
      expect(summary).toContain("This check sees only what your measures show");
    }
  });

  it("stays quiet when the days rated were chosen at random", () => {
    let flagged = 0;
    for (let s = 0; s < 20; s++) {
      const { frame } = world(`random-${s}`, { fog: atRandom(s % 2 ? 0.5 : 0.25) });
      const { result: r, summary } = rb(frame);
      if (r.flagged) flagged++;
      else if (r.shift.low > -r.negligible && r.shift.high < r.negligible) expect(summary).toContain("the days you rated looked like the others");
      else expect(summary).toContain("it is not yet clear whether the days you rated were typical");
    }
    // a 95% interval and a practical floor: about one world in twenty or fewer
    expect(flagged).toBeLessThanOrEqual(1);
  });

  it("says it cannot yet tell when the interval still reaches differences that matter", () => {
    // eight weeks of bad-day ratings: a lean, but too few short nights to pin it down
    let unsettled = 0;
    for (let s = 0; s < 8; s++) {
      const { frame } = world(`short-${s}`, { fog: badDaysOnly });
      const { result: r, summary } = rb(frame, { from: "2026-07-06" });
      expect(r.negligible).toBeGreaterThan(0);
      if (r.flagged) continue;
      if (r.shift.low > -r.negligible && r.shift.high < r.negligible) expect(summary).toContain("the days you rated looked like the others");
      else {
        unsettled++;
        expect(summary).toContain("it is not yet clear whether the days you rated were typical: their average of ");
        expect(summary).toContain("and the interval still includes differences large enough to matter.");
        expect(summary).toContain("More days rated will settle it. This check sees only what your measures show");
        expect(summary).not.toContain("looked like the others");
      }
    }
    expect(unsettled).toBeGreaterThan(0);
  });

  it("covers the true shift when the rating follows the measures", () => {
    // which days are rated depends only on the night (more after short ones), so the measures can see all of it
    let covered = 0;
    let flagged = 0;
    const N = 24;
    for (let s = 0; s < N; s++) {
      const { frame, fog } = world(`ctx-${s}`, { fog: ({ asleep }, rng) => rng.next() < (asleep < 380 ? 0.85 : 0.25) });
      const r = rb(frame).result;
      const t = trueShift(frame.columns["log.fog"]!, fog);
      if (r.shift.low <= t && t <= r.shift.high) covered++;
      if (r.flagged) flagged++;
      expect(r.shift.estimate).toBeGreaterThan(0);
    }
    expect(covered / N).toBeGreaterThanOrEqual(0.85);
    expect(flagged).toBeGreaterThan(0);
  });

  it("adds up exactly: the recorded mean, the shift and its parts", () => {
    const { frame } = world("sums", { fog: badDaysOnly });
    const r = rb(frame).result;
    const col = frame.columns["log.fog"]!;
    const vals = Array.from(col).filter(Number.isFinite);
    expect(r.recordedDays).toBe(vals.length);
    expect(r.recordedMean).toBeCloseTo(vals.reduce((s, v) => s + v, 0) / vals.length, 3);
    expect(r.shift.estimate).toBeCloseTo(r.recordedMean - r.allDaysMean, 2);
    const parts = r.context.reduce((s, c) => s + c.contribution, 0);
    expect(parts).toBeCloseTo(r.shift.estimate, 2);
    expect(r.recordedDays + r.unrecordedDays + r.thinDays).toBe(r.eligibleDays);
    expect(r.coverage).toBeCloseTo(r.recordedDays / (r.recordedDays + r.unrecordedDays), 3);
    expect(r.bands.reduce((s, b) => s + b.days, 0)).toBe(r.recordedDays + r.unrecordedDays);
    expect(r.bands.reduce((s, b) => s + b.recorded, 0)).toBe(r.recordedDays);
  });

  it("says nothing moved when every day was rated", () => {
    const { frame } = world("every");
    const { result: r, summary } = rb(frame);
    expect(r).toMatchObject({ unrecordedDays: 0, coverage: 1, verdict: "no_clear_bias", flagged: false, shift: { estimate: 0, low: 0, high: 0 } });
    expect(summary).toBe("You rated afternoon fog on 180 of 180 days (100%). With every day rated, the choice of days cannot have moved the average.");
  });

  it("reads mood the other way round: low is bad", () => {
    // mood is low after short nights, and rated mostly when it is 3 or lower
    let bad = 0;
    for (let s = 0; s < 6; s++) {
      const { frame } = world(`mood-${s}`, { moodTied: true, mood: ({ mood }, rng) => rng.next() < (mood <= 3 ? 0.9 : 0.2) });
      const r = rb(frame, { column: "log.mood" }).result;
      expect(r.worse).toBe("lower");
      expect(r.shift.estimate).toBeLessThan(0);
      if (r.verdict === "mostly_bad_days") bad++;
      expect(r.verdict).not.toBe("mostly_good_days");
    }
    expect(bad).toBeGreaterThanOrEqual(4);
  });

  it("cannot see a bias on something no measure reflects, and says so", () => {
    // the generator's planted bias: mood drawn on its own, rated on 90% of bad days and 35% of good ones
    let flagged = 0;
    for (let s = 0; s < 10; s++) {
      const { frame, mood } = world(`hidden-${s}`, { mood: ({ mood }, rng) => rng.next() < (mood <= 3 ? 0.9 : 0.35) });
      const { result: r, summary } = rb(frame, { column: "log.mood" });
      // the bias is real (the rated days are worse) …
      expect(trueShift(frame.columns["log.mood"]!, mood)).toBeLessThan(-0.25);
      // … but invisible to the measures
      if (r.flagged) flagged++;
      expect(summary).toContain("days rated for reasons they do not reflect would not show here");
    }
    expect(flagged).toBeLessThanOrEqual(1);
  });

  it("has no worse direction for weight", () => {
    const { frame } = world("weight");
    const r = rb(frame, { column: "weight" }).result;
    expect(r.worse).toBeNull();
    expect(["no_clear_bias", "mostly_high_days", "mostly_low_days"]).toContain(r.verdict);
  });

  it("leaves out thin days and thin context, and rejects bad parameters", () => {
    const { frame } = world("thin", { fog: atRandom(0.5), missedNights: 0.6 });
    const r = rb(frame).result;
    // sleep is missing on most nights, so it is not used as context
    expect(r.context.map((c) => c.column)).toEqual(["steps", "hr.resting", "weekend"]);
    expect(errorOf(() => rb(frame, { column: "no.such" })).code).toBe("invalid_query");
    expect(errorOf(() => rb(frame, { context: ["no.such"] })).code).toBe("invalid_query");
    expect(errorOf(() => rb(frame, { colour: "red" })).code).toBe("invalid_query");
    expect(errorOf(() => rb(frame, { from: "2026-03-02", to: "2026-03-09" })).code).toBe("not_found");
  });

  it("is the same analysis inside value_of_information", () => {
    const { frame } = world("shared", { fog: badDaysOnly });
    const a = analyseRecording(new EngineData(frame), "log.fog", null, D0, D0 + 179, createRng(1), 200);
    const v = voi(frame).result;
    expect(v.recordingBias!.verdict).toBe(a.verdict);
    expect(v.recordingBias!.shift).toBeCloseTo(a.shift.estimate, 3);
    // the same window, random stream and replicates: the very interval the check itself shows
    for (const params of [{}, { from: "2026-04-06", to: "2026-08-02" }]) {
      const r = rb(frame, params).result;
      const b = voi(frame, params).result.recordingBias!;
      expect(b).toEqual({ verdict: r.verdict, shift: r.shift.estimate, low: r.shift.low, high: r.shift.high });
    }
  });
});

describe("value_of_information: the exact variances", () => {
  /** Brute force: c'Σc for the contrast mean₁ − mean₀ with Σ = φ^|t−s|. */
  function bruteDiff(days: number[], groups: number[], phi: number): number {
    const n1 = groups.filter((g) => g === 1).length;
    const n0 = groups.filter((g) => g === 0).length;
    const c = groups.map((g) => (g === 1 ? 1 / n1 : -1 / n0));
    let v = 0;
    for (let i = 0; i < days.length; i++) for (let j = 0; j < days.length; j++) v += c[i]! * c[j]! * phi ** Math.abs(days[i]! - days[j]!);
    return v;
  }

  it("the running sums give the same variance as the full double sum", () => {
    const rng = createRng("acc");
    for (const phi of [0, 0.3, 0.7, 0.9]) {
      const acc = new DiffAccumulator(phi);
      const days: number[] = [];
      const groups: number[] = [];
      for (let t = 0; t < 120; t++) {
        const g = rng.next() < 0.4 ? -1 : rng.next() < 0.3 ? 1 : 0;
        acc.day(g);
        if (g >= 0) {
          days.push(t);
          groups.push(g);
        }
        if (t % 17 === 16 && acc.n1 >= 2 && acc.n0 >= 2) expect(acc.variance()).toBeCloseTo(bruteDiff(days, groups, phi), 10);
      }
      const clone = acc.clone();
      clone.day(1);
      expect(acc.n1).toBe(clone.n1 - 1);
    }
  });

  it("matches the spread of the difference in simulated AR(1) data", () => {
    const phi = 0.6;
    const rng = createRng("sim");
    const groups = Array.from({ length: 90 }, () => (rng.next() < 0.3 ? -1 : rng.next() < 0.25 ? 1 : 0));
    const acc = new DiffAccumulator(phi);
    for (const g of groups) acc.day(g);
    const diffs: number[] = [];
    for (let s = 0; s < 3000; s++) {
      let e = rng.normal();
      let s1 = 0;
      let s0 = 0;
      for (let t = 0; t < groups.length; t++) {
        if (t > 0) e = phi * e + Math.sqrt(1 - phi * phi) * rng.normal();
        if (groups[t] === 1) s1 += e;
        else if (groups[t] === 0) s0 += e;
      }
      diffs.push(s1 / acc.n1 - s0 / acc.n0);
    }
    const m = diffs.reduce((a, b) => a + b, 0) / diffs.length;
    const v = diffs.reduce((a, b) => a + (b - m) ** 2, 0) / (diffs.length - 1);
    expect(v / acc.variance()).toBeGreaterThan(0.92);
    expect(v / acc.variance()).toBeLessThan(1.08);
  });

  it("the trend's variance is H² over the spread of the days", () => {
    const t = new TrendAccumulator(28);
    for (let d = 0; d < 28; d++) t.add(d);
    expect(t.variance()).toBeCloseTo((28 * 28) / ((28 * (28 * 28 - 1)) / 12), 12);
    const few = new TrendAccumulator(28);
    few.add(3);
    few.add(9);
    expect(few.variance()).toBe(Infinity);
  });

  it("spreads k days through the week, and reads the noise", () => {
    expect(planWeekdays(1)).toEqual([3]);
    expect(planWeekdays(2)).toEqual([1, 5]);
    expect(planWeekdays(3)).toEqual([1, 3, 5]);
    expect(planWeekdays(7)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    for (let k = 1; k <= 7; k++) expect(new Set(planWeekdays(k)).size).toBe(k);
    // AR(1) residuals with φ = 0.5 come back near 0.5; white noise near 0, never below
    const rng = createRng("phi");
    const ar = new Map<number, number>();
    const wn = new Map<number, number>();
    let e = 0;
    for (let d = 0; d < 400; d++) {
      e = 0.5 * e + rng.normal();
      ar.set(d, e);
      wn.set(d, rng.normal());
    }
    expect(residualPhi(ar)).toBeGreaterThan(0.4);
    expect(residualPhi(ar)).toBeLessThan(0.6);
    expect(residualPhi(wn)).toBeLessThan(0.12);
    expect(residualPhi(new Map([[1, 1]]))).toBe(0);
    // a level that drifts slowly under white noise of 0.35: the pairs a day or two apart see the 0.35
    const lv = new Map<number, number>();
    let level = 0;
    for (let d = 0; d < 300; d++) {
      level += 0.02 * rng.normal();
      if (d % 7 === 1 || d % 7 === 2 || d % 7 === 5) lv.set(d, level + 0.35 * rng.normal());
    }
    expect(levelNoise(lv)).toBeGreaterThan(0.3);
    expect(levelNoise(lv)).toBeLessThan(0.42);
  });
});

describe("value_of_information", () => {
  it("in the fog scenario, suggests ordinary-day ratings", () => {
    const { frame } = world("fog-scenario", { fog: badDaysOnly });
    const { result: r, summary } = voi(frame);
    expect(r).toMatchObject({ outcome: "log.fog", driver: "short_sleep", estimand: "difference", meaningful: 1.5, target: 0.75, horizonDays: 28 });
    expect(r.recordingBias!.verdict).toBe("mostly_bad_days");
    // rated far more often after short nights
    expect(r.recording.exposed!).toBeGreaterThan(2 * r.recording.other!);
    // more of the same is not recommended; a plan with its days fixed in advance is
    expect(r.best).not.toBe("as_now");
    expect(r.best).toMatch(/^days_/);
    const best = r.plans.find((p) => p.id === r.best)!;
    expect(best.removesBias).toBe(true);
    expect(r.measureNext.question).toBe("Is afternoon fog different after nights under 6 h asleep than after longer nights?");
    expect(r.measureNext.smallestInput).toMatch(/^A ten-second rating of afternoon fog at 3 pm .* for the next 4 weeks, .*ordinary days are rated as well as difficult ones\.$|^A ten-second rating of afternoon fog at 3 pm every day for the next 4 weeks, on ordinary days as well as difficult ones\.$/);
    expect(r.lines.join(" ")).toContain("Judging from your other measures, the days you rated were mostly difficult ones");
    expect(summary.startsWith(`${r.question} `)).toBe(true);
  });

  it("keeps quiet about bias, and weighs entries, when the days rated were random", () => {
    // a jump the size of the meaningful difference, so the question is still open
    const { frame } = world("sparse", { fog: atRandom(0.25), fogJump: 1.5 });
    const r = voi(frame).result;
    expect(r.recordingBias!.verdict).toBe("no_clear_bias");
    expect(r.now!.answered).toBe(false);
    expect(r.now!.low).toBeLessThan(r.meaningful);
    expect(r.now!.high).toBeGreaterThan(r.meaningful);
    expect(r.best).not.toBeNull();
    const ladder = r.plans.filter((p) => p.id.startsWith("days_"));
    expect(ladder.map((p) => p.entriesPerWeek)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    ladder.forEach((p, i) => expect(p.coverage).toBeCloseTo((i + 1) / 7, 2));
    // each extra entry a week narrows the interval, by less each time
    for (let i = 1; i < ladder.length; i++) {
      expect(ladder[i]!.halfWidth!).toBeLessThan(ladder[i - 1]!.halfWidth!);
      expect(ladder[i]!.marginal!.coverage).toBeCloseTo(1 / 7, 2);
      expect(ladder[i]!.marginal!.halfWidth!).toBeLessThan(0);
    }
    expect(Math.abs(ladder[6]!.marginal!.halfWidth!)).toBeLessThan(Math.abs(ladder[1]!.marginal!.halfWidth!));
    // as now: about a quarter of days
    const asNow = r.plans[0]!;
    expect(asNow.id).toBe("as_now");
    expect(asNow.entriesPerWeek).toBeGreaterThan(1.2);
    expect(asNow.entriesPerWeek).toBeLessThan(2.4);
    // the recommendation is the fewest entries a week that answers by the horizon, or as now
    const answers = (p: (typeof r.plans)[number]) => p.halfWidth !== null && p.halfWidth <= r.target;
    if (r.best === "as_now") expect(answers(asNow)).toBe(true);
    else {
      const best = r.plans.find((p) => p.id === r.best)!;
      const cheaper = r.plans.filter((p) => p.id !== "as_now" && answers(p) && p.entriesPerWeek < best.entriesPerWeek);
      if (answers(best)) expect(cheaper).toEqual([]);
    }
  });

  it("needs nothing more when the interval, wide as it is, already lies beyond the meaningful difference", () => {
    const { frame } = world("sparse", { fog: atRandom(0.25) });
    const r = voi(frame).result;
    expect(r.recordingBias!.verdict).toBe("no_clear_bias");
    // too wide for the precision target, but wholly above +1.5 points
    expect(r.now!.halfWidth).toBeGreaterThan(r.target);
    expect(r.now!.low).toBeGreaterThanOrEqual(r.meaningful);
    expect(r.now!.answered).toBe(true);
    expect(r.best).toBeNull();
    expect(r.lines[1]).toMatch(/^Over the last \d+ days, afternoon fog was [\d.]+ points higher after nights under 6 h asleep than after longer nights \(95% interval \+[\d.]+ to \+[\d.]+, from \d+ days\)\. That already shows a difference of more than 1\.5 points\.$/);
    expect(r.measureNext.smallestInput).toBe("Nothing more is needed: your records already answer this.");
    expect(r.measureNext.why).toBe("The 95% interval already lies wholly above +1.5, so afternoon fog is more than 1.5 points higher after nights under 6 h asleep.");
    // and with no meaningful jump at all, a narrow-enough interval rules one out
    const flat = voi(world("flat", { fogJump: 0, n: 360 }).frame).result;
    expect(flat.now!.answered).toBe(true);
    expect(flat.lines[1]).toMatch(/That is precise enough to tell a 1\.5-point difference\.$/);
  });

  it("needs nothing more when every day is rated and the interval is already narrow", () => {
    const { frame } = world("complete", { n: 360 });
    const r = voi(frame).result;
    expect(r.now!.answered).toBe(true);
    expect(r.best).toBeNull();
    expect(r.measureNext.smallestInput).toBe("Nothing more is needed: your records already answer this precisely.");
  });

  it("its current interval is the exact one for the observed days", () => {
    const { frame } = world("now", { fog: atRandom(0.6) });
    const r = voi(frame).result;
    const d = new EngineData(frame);
    const fog = d.series("log.fog");
    const asleep = d.series("sleep.asleep");
    const g: number[] = [];
    let first = D0;
    while (!Number.isFinite(fog(first))) first++;
    const acc = new DiffAccumulator(r.noise.phi);
    const vals: Record<number, number[]> = { 0: [], 1: [] };
    for (let day = first; day <= D0 + 179; day++) {
      const s = asleep(day);
      const known = Number.isFinite(s) && Number.isFinite(fog(day));
      const grp = known ? (s < 360 ? 1 : 0) : -1;
      acc.day(grp);
      g.push(grp);
      if (grp >= 0) vals[grp]!.push(fog(day));
    }
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(r.now!.estimate).toBeCloseTo(mean(vals[1]!) - mean(vals[0]!), 3);
    expect(r.now!.halfWidth).toBeCloseTo(1.959963984540054 * r.noise.sd * Math.sqrt(acc.variance()), 2);
    expect(r.now!.n).toBe(vals[0]!.length + vals[1]!.length);
  });

  it("offers recording the driver when the watch misses nights", () => {
    const { frame } = world("missed", { fog: atRandom(0.7), missedNights: 0.3 });
    const r = voi(frame).result;
    const p = r.plans.find((x) => x.id === "record_driver")!;
    expect(p.label).toBe("Wear your watch to bed every night, so every night's sleep is recorded");
    // the same ratings with every night known cover more days
    expect(p.coverage).toBeGreaterThan(r.plans[0]!.coverage + 0.1);
    expect(voi(world("all-nights", { fog: atRandom(0.7) }).frame).result.plans.some((x) => x.id === "record_driver")).toBe(false);
  });

  it("plans weigh-ins for a trend, with the coverage each one adds (X12)", () => {
    const { frame } = world("weigh");
    const { result: r, summary } = voi(frame, { outcome: "weight", driver: "none" });
    expect(r).toMatchObject({ estimand: "trend", driverRule: "none", meaningful: 0.8, target: 0.4, question: "Is weight changing over the next 4 weeks?" });
    const asNow = r.plans[0]!;
    expect(asNow.entriesPerWeek).toBeCloseTo(2, 1);
    expect(asNow.coverage).toBeCloseTo(2 / 7, 2);
    // every day: the exact half-width for 28 evenly spaced days
    const daily = r.plans.find((p) => p.id === "days_7")!;
    expect(daily.halfWidth!).toBeCloseTo(1.959963984540054 * r.noise.sd * Math.sqrt((28 * 28) / 1827), 2);
    expect(daily.daysToAnswer).toBeNull();
    const best = r.plans.find((p) => p.id === r.best)!;
    expect(best.coverage).toBeGreaterThan(asNow.coverage);
    expect(best.halfWidth!).toBeLessThan(asNow.halfWidth!);
    expect(r.measureNext.smallestInput).toMatch(/^Weigh yourself in the morning (every day|on \d set days a week \(.*\), chosen in advance whatever the day is like) for the next 4 weeks\.$/);
    expect(r.lines.join(" ")).toMatch(/Each extra weigh-in a week covers one more day in seven: going from about 2 to \d a week takes the share of days covered from 29% to \d+% and the 95% interval from about ±[\d.]+ kg to ±[\d.]+ kg\./);
    expect(summary.startsWith("Is weight changing over the next 4 weeks? ")).toBe(true);
  });

  it("answers the same call the same way, and rejects bad parameters", () => {
    const { frame } = world("det", { fog: atRandom(0.5) });
    expect(JSON.stringify(voi(frame))).toBe(JSON.stringify(voi(frame)));
    expect(errorOf(() => voi(frame, { horizonDays: 3 })).code).toBe("invalid_query");
    expect(errorOf(() => voi(frame, { meaningful: 0 })).code).toBe("invalid_query");
    expect(errorOf(() => voi(frame, { meaningful: "big" })).code).toBe("invalid_query");
    expect(errorOf(() => voi(frame, { driver: "log.fog" })).code).toBe("invalid_query");
    expect(errorOf(() => voi(frame, { outcome: "no.such" })).code).toBe("invalid_query");
    expect(errorOf(() => voi(frame, { driver: "alcohol" })).code).toBe("not_found");
    expect(errorOf(() => voi(frame, { from: "2026-03-02", to: "2026-03-08" })).code).toBe("not_found");
    // a longer horizon narrows every fixed plan
    const long = voi(frame, { horizonDays: 56 }).result;
    const short = voi(frame).result;
    for (const id of ["days_3", "days_7"]) expect(long.plans.find((p) => p.id === id)!.halfWidth!).toBeLessThan(short.plans.find((p) => p.id === id)!.halfWidth!);
  });
});
