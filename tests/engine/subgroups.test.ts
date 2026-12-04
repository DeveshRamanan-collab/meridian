/**
 * The interaction explorer (A46, NOTES.md N27 to N29) on invented worlds with a known truth:
 * alcohol the evening before lowers overnight HRV by an amount that depends on whether there was
 * a workout that day (planted), or by the same amount either way (null). Weekly levels, a slow
 * drift and day-to-day autocorrelation are in the noise, as in real data.
 */
import { describe, expect, it } from "vitest";
import type { CoreError } from "@/contracts/types";
import type { SubgroupsResult } from "@/contracts/engine";
import { runEngine } from "@/engine/run";
import { defaultCut } from "@/engine/methods/subgroups";
import { isoDate, parseIsoDate } from "@/util/tz";
import { createRng, draws, makeFrame, noise, START } from "./synthetic-frame";

const N = 182;
const FROM = isoDate(parseIsoDate(START) + 1);
const TO = isoDate(parseIsoDate(START) + N - 1);

interface World {
  frame: ReturnType<typeof makeFrame>;
  alcohol: Float64Array;
  workout: Float64Array;
  hrv: Float64Array;
}

/** Alcohol on the evening of day i lowers the HRV of the night ending on day i + 1 by `withWorkout` or `without`, by whether day i had a workout. */
function world(seed: number, withWorkout: number, without: number, o: { weekendAlcohol?: number } = {}): World {
  const rng = createRng(`subgroups-world|${seed}`);
  const weekend = o.weekendAlcohol ?? 0.45;
  // Friday and Saturday evenings (i % 7 of 4 and 5) drink more; a Friday-evening drink is a Saturday-morning night
  const alcohol = draws(rng, N, (i) => (i % 7 === 4 || i % 7 === 5 ? weekend : 0.18));
  const workout = draws(rng, N, () => 0.45);
  const e = noise(rng, N, 5, 0.4, 2.5);
  const hrv = Float64Array.from({ length: N }, (_, i) => {
    if (i === 0) return NaN;
    const effect = alcohol[i - 1] ? (workout[i - 1] ? withWorkout : without) : 0;
    return 45 + 3 * Math.sin((2 * Math.PI * i) / 120) + e[i] + effect;
  });
  const frame = makeFrame({ "hrv.night": hrv, "cov.sleep": new Float64Array(N).fill(1), "log.alcohol": alcohol, "workout.count": workout });
  return { frame, alcohol, workout, hrv };
}

function run(w: World, params: Record<string, unknown> = {}): SubgroupsResult {
  return runEngine(w.frame, "subgroups", { exposure: "alcohol", outcome: "hrv.night", from: FROM, to: TO, ...params }).result;
}

function errorOf(f: () => unknown): CoreError {
  try {
    f();
  } catch (e) {
    return e as CoreError;
  }
  throw new Error("expected an error");
}

const mean = (xs: number[]) => xs.reduce((s, v) => s + v, 0) / xs.length;
const r3 = (x: number) => Math.round(x * 1000) / 1000;

describe("subgroups", () => {
  it("finds a planted interaction, with each subgroup's counts and difference computed exactly", () => {
    const w = world(1, -10, 0);
    const r = run(w, { by: ["weekday", "workout.count"] });
    expect(r.tested).toBe(2);
    const split = r.splits.find((s) => s.by === "workout.count")!;
    expect(split.rule).toBe("with or without workouts, on the exposure's day, the day before the outcome");
    expect(split.groups.map((g) => g.label)).toEqual(["Days without workouts", "Days with workouts"]);
    // brute force: the exposure and the split are both read on the evening before the night
    for (const g of [0, 1]) {
      const exp: number[] = [];
      const other: number[] = [];
      for (let i = 1; i < N; i++) if (w.workout[i - 1] === g) (w.alcohol[i - 1] ? exp : other).push(w.hrv[i]);
      const grp = split.groups[g];
      expect(grp.exposedDays).toBe(exp.length);
      expect(grp.unexposedDays).toBe(other.length);
      expect(grp.exposedMean).toBe(r3(mean(exp)));
      expect(grp.effect!.estimate).toBeCloseTo(mean(exp) - mean(other), 2);
      expect(grp.thin).toBe(false);
      expect(grp.effect!.q).toBeGreaterThanOrEqual(grp.effect!.p);
    }
    const [rest, gym] = split.groups;
    expect(rest.effect!.low).toBeLessThan(0);
    expect(rest.effect!.high).toBeGreaterThan(0);
    expect(gym.effect!.high).toBeLessThan(0);
    const it_ = split.interaction!;
    expect(it_.estimate).toBeCloseTo(gym.effect!.estimate - rest.effect!.estimate, 2);
    expect(it_.low).toBeLessThan(-10);
    expect(it_.high).toBeGreaterThan(-10);
    expect(it_.high).toBeLessThan(0);
    expect(it_.detected).toBe(true);
    expect(split.exploratory).toBe(true); // found among two splits
    expect(r.splits.find((s) => s.by === "weekday")!.interaction!.detected).toBe(false);
    const s = runEngine(w.frame, "subgroups", { exposure: "alcohol", outcome: "hrv.night", from: FROM, to: TO, by: ["weekday", "workout.count"] }).summary;
    expect(s).toMatch(/^After an alcohol tag on the evening before, overnight HRV \(median\) differed by .* on days without workouts .* on days with workouts .* is clear, though with 2 splits tried it stays exploratory until later weeks repeat it, an association rather than a proven cause\.$/);
  });

  it("shows no interaction when the effect is the same in both subgroups", () => {
    const w = world(1, -6, -6);
    const r = run(w, { by: ["weekday", "workout.count"] });
    expect(r.tested).toBe(2);
    for (const s of r.splits) {
      expect(s.interaction!.detected).toBe(false);
      expect(s.exploratory).toBe(false);
    }
    expect(r.overall.high).toBeLessThan(0);
    const summary = runEngine(w.frame, "subgroups", { exposure: "alcohol", outcome: "hrv.night", from: FROM, to: TO, by: ["weekday", "workout.count"] }).summary;
    expect(summary).toMatch(/none of the 2 splits tested showed it differing clearly between groups\.$/);
  });

  it("is calibrated: about 5% false interactions in null worlds, honest intervals and high power in planted ones", () => {
    let falseAlarms = 0;
    const NULLS = 200;
    for (let seed = 0; seed < NULLS; seed++) if (run(world(1000 + seed, -6, -6), { by: "workout.count" }).splits[0].interaction!.detected) falseAlarms++;
    let covered = 0;
    let found = 0;
    const PLANTED = 100;
    for (let seed = 0; seed < PLANTED; seed++) {
      const it_ = run(world(5000 + seed, -10, 0), { by: "workout.count" }).splits[0].interaction!;
      if (it_.low <= -10 && -10 <= it_.high) covered++;
      if (it_.detected) found++;
    }
    expect(falseAlarms / NULLS).toBeLessThanOrEqual(0.09);
    expect(covered / PLANTED).toBeGreaterThanOrEqual(0.9);
    expect(found / PLANTED).toBeGreaterThanOrEqual(0.9);
  });

  it("controls false discoveries across splits: q is never below p, and equals it for a single split", () => {
    const w = world(3, -6, -6);
    const one = run(w, { by: "weekday" }).splits[0].interaction!;
    expect(one.q).toBe(one.p);
    const many = run(w, { by: ["weekday", "workout.count"] });
    for (const s of many.splits) if (s.interaction) expect(s.interaction.q).toBeGreaterThanOrEqual(s.interaction.p);
  });

  it("marks a thin subgroup with its counts and does not test its split", () => {
    // alcohol almost never on a Friday or Saturday evening, so almost never before a weekend night
    const w = world(4, -6, -6, { weekendAlcohol: 0.02 });
    const r = run(w, { by: "weekday" });
    const split = r.splits[0];
    const weekend = split.groups[1];
    expect(weekend.label).toBe("Weekend days");
    expect(weekend.exposedDays).toBeLessThan(5);
    expect(weekend.thin).toBe(true);
    expect(split.interaction).toBeNull();
    expect(split.note).toMatch(new RegExp(`^Weekend days had ${weekend.exposedDays} exposed days? and ${weekend.unexposedDays} other days, too few for a reliable estimate, so the two groups were not compared\\.$`));
    expect(r.tested).toBe(0);
    expect(runEngine(w.frame, "subgroups", { exposure: "alcohol", outcome: "hrv.night", from: FROM, to: TO, by: "weekday" }).summary).toMatch(/no split had enough days in both groups to compare\.$/);
  });

  it("splits a measure at its median or at a given cut, read on the exposure's day", () => {
    const w = world(5, -6, -6);
    const rng = createRng("steps");
    const steps = Float64Array.from({ length: N }, () => Math.round(9000 + 3000 * rng.normal()));
    const frame = makeFrame({ "hrv.night": w.hrv, "cov.sleep": new Float64Array(N).fill(1), "log.alcohol": w.alcohol, steps });
    const r = runEngine(frame, "subgroups", { exposure: "alcohol", outcome: "hrv.night", from: FROM, to: TO, by: "steps", cut: 8000 }).result;
    const split = r.splits[0];
    expect(split.cut).toBe(8000);
    expect(split.groups.map((g) => g.label)).toEqual(["Days with steps at or below 8,000", "Days with steps above 8,000"]);
    let high = 0;
    for (let i = 1; i < N; i++) if (steps[i - 1] > 8000) high++;
    expect(split.groups[1].exposedDays + split.groups[1].unexposedDays).toBe(high);
    const byMedian = runEngine(frame, "subgroups", { exposure: "alcohol", outcome: "hrv.night", from: FROM, to: TO, by: "steps" }).result.splits[0];
    expect(Math.abs(byMedian.groups[0].exposedDays + byMedian.groups[0].unexposedDays - (byMedian.groups[1].exposedDays + byMedian.groups[1].unexposedDays))).toBeLessThanOrEqual(2);
  });

  it("chooses cuts that leave neither group empty by construction", () => {
    expect(defaultCut([0, 0, 1, 2], true)).toBe(0);
    expect(defaultCut([1, 1, 1, 2], true)).toBe(1);
    expect(defaultCut([3, 5, 5, 5], false)).toBe(3); // median 5 has nothing above it
    expect(defaultCut([1, 2, 3, 4, 5], false)).toBe(3);
    expect(Number.isNaN(defaultCut([], false))).toBe(true);
  });

  it("rejects splits that are the outcome or the exposure, and malformed parameters", () => {
    const w = world(6, -6, -6);
    const cases: [Record<string, unknown>, string][] = [
      [{ by: "hrv.night" }, "invalid_query"],
      [{ by: "log.alcohol" }, "invalid_query"],
      [{ by: [] }, "invalid_query"],
      [{ by: ["weekday", 3] }, "invalid_query"],
      [{ by: "no.such.column" }, "invalid_query"],
      [{ by: "weekday", cut: 3 }, "invalid_query"],
      [{ by: ["workout.count", "weekday"], cut: 1 }, "invalid_query"],
      [{ by: "workout.count", cut: "1" }, "invalid_query"],
      [{ colour: "red" }, "invalid_query"],
      [{ from: "2020-01-01", to: "2020-02-01" }, "not_found"],
    ];
    for (const [params, code] of cases) {
      const e = errorOf(() => run(w, params));
      expect(e.code, `${JSON.stringify(params)}: ${e.message}`).toBe(code);
    }
    const none = makeFrame({ "hrv.night": w.hrv, "log.alcohol": new Float64Array(N) });
    expect(errorOf(() => runEngine(none, "subgroups", {})).code).toBe("not_found");
  });

  it("is deterministic, and the order of the parameters does not matter", () => {
    const w = world(7, -10, 0);
    const a = runEngine(w.frame, "subgroups", { exposure: "alcohol", outcome: "hrv.night", by: ["weekday", "workout.count"] });
    const b = runEngine(w.frame, "subgroups", { by: ["weekday", "workout.count"], outcome: "hrv.night", exposure: "alcohol" });
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });
});
