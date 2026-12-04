/**
 * Competing explanations (A78, NOTES.md N31 to N33) on invented worlds with a known truth: in the
 * last two weeks resting heart rate rose because alcohol evenings and short nights became more
 * common (each with a planted effect), plus a level shift no candidate explains, while a decoy
 * tag also became more common with no effect at all.
 */
import { describe, expect, it } from "vitest";
import type { CompetingExplanationsResult } from "@/contracts/engine";
import type { CoreError } from "@/contracts/types";
import { runEngine } from "@/engine/run";
import { isoDate, parseIsoDate } from "@/util/tz";
import { createRng, draws, makeFrame, noise, START } from "./synthetic-frame";

const N = 196; // 28 weeks
const AFTER = 182; // a Monday: the last two weeks
const first = parseIsoDate(START);
const WINDOWS = {
  before: { from: isoDate(first + AFTER - 28), to: isoDate(first + AFTER - 1) },
  after: { from: isoDate(first + AFTER), to: isoDate(first + N - 1) },
};

interface Truth {
  alcohol: number; // bpm the morning after an alcohol evening
  short: number; // bpm after a night under 6 h
  shift: number; // bpm added to every day of the last two weeks, explained by nothing
  steps?: number; // bpm per 1,000 steps that day
}

function world(seed: number, t: Truth) {
  const rng = createRng(`explanations|${seed}`);
  const late = (i: number) => i >= AFTER;
  // alcohol on the evening of day i acts on day i + 1
  const alcohol = draws(rng, N, (i) => (late(i + 1) ? 0.55 : 0.12));
  const shortNight = draws(rng, N, (i) => (late(i) ? 0.55 : 0.12));
  const asleep = Float64Array.from(shortNight, (s) => (s ? Math.min(355, Math.round(320 + 20 * rng.normal())) : Math.max(365, Math.round(440 + 30 * rng.normal()))));
  const stretching = draws(rng, N, (i) => (late(i) ? 0.8 : 0.3));
  const steps = Float64Array.from({ length: N }, (_, i) => Math.round((late(i) ? 11000 : 9000) + 2500 * rng.normal()));
  const e = noise(rng, N, 1.2, 0.4, 0.8);
  const hr = Float64Array.from({ length: N }, (_, i) => {
    if (i === 0) return NaN;
    return 55 + 0.5 * Math.sin((2 * Math.PI * i) / 90) + t.alcohol * alcohol[i - 1] + t.short * shortNight[i] + (late(i) ? t.shift : 0) + ((t.steps ?? 0) * (steps[i] - 9000)) / 1000 + e[i];
  });
  const cols = { "hr.resting": hr, "log.alcohol": alcohol, "sleep.asleep": asleep, "cov.sleep": new Float64Array(N).fill(1), "log.stretching": stretching, steps };
  return { cols, frame: makeFrame(cols), alcohol, shortNight, stretching, steps, hr };
}

type World = ReturnType<typeof world>;

function run(w: World, params: Record<string, unknown> = {}): CompetingExplanationsResult {
  return runEngine(w.frame, "competing_explanations", { metric: "hr.resting", ...WINDOWS, candidates: ["alcohol", "short_sleep", "log.stretching"], ...params }).result;
}

/** What the planted truth says each candidate accounts for, on the days the method measures the change on. */
function truthOf(w: World, t: Truth) {
  const days = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, k) => a + k).filter((i) => Number.isFinite(w.hr[i]));
  const share = (xs: number[], f: (i: number) => number) => xs.reduce((s, i) => s + f(i), 0) / xs.length;
  const before = days(AFTER - 28, AFTER - 1);
  const after = days(AFTER, N - 1);
  const delta = (f: (i: number) => number) => share(after, f) - share(before, f);
  const total = delta((i) => w.hr[i]);
  const alcohol = t.alcohol * delta((i) => w.alcohol[i - 1]);
  const short = t.short * delta((i) => w.shortNight[i]);
  const steps = ((t.steps ?? 0) * delta((i) => w.steps[i])) / 1000;
  return { total, alcohol, short, steps, unexplained: total - alcohol - short - steps, dAlcohol: delta((i) => w.alcohol[i - 1]), dShort: delta((i) => w.shortNight[i]), dStretch: delta((i) => w.stretching[i]) };
}

const covers = (i: { low: number; high: number }, x: number) => i.low <= x && x <= i.high;

function errorOf(f: () => unknown): CoreError {
  try {
    f();
  } catch (e) {
    return e as CoreError;
  }
  throw new Error("expected an error");
}

describe("competing_explanations", () => {
  const PLANT: Truth = { alcohol: 3, short: 2, shift: 1 };

  it("shows both planted causes with what each explains, the decoy as unclear, and the rest as unexplained", () => {
    // one world; how often the intervals hold the truth across worlds is the calibration test below
    const w = world(12, PLANT);
    const r = run(w);
    const t = truthOf(w, PLANT);
    const by = (d: string) => r.explanations.find((e) => e.driver === d)!;
    const alc = by("alcohol");
    const sh = by("short_sleep");
    const st = by("log.stretching");
    expect(r.total).toBeCloseTo(t.total, 3);
    expect(alc.change).toBeCloseTo(t.dAlcohol, 3);
    expect(sh.change).toBeCloseTo(t.dShort, 3);
    expect(st.change).toBeCloseTo(t.dStretch, 3);
    expect(alc.role).toBe("accounts");
    expect(sh.role).toBe("accounts");
    expect(covers(alc.contribution, t.alcohol)).toBe(true);
    expect(covers(sh.contribution, t.short)).toBe(true);
    expect(covers(alc.effect, 3)).toBe(true);
    expect(covers(sh.effect, 2)).toBe(true);
    expect(st.role).toBe("unclear");
    expect(covers(st.contribution, 0)).toBe(true);
    expect(covers(r.unexplained, t.unexplained)).toBe(true);
    expect(r.unexplained.low).toBeGreaterThan(0);
    // the parts add up to the change exactly
    const sum = r.explanations.reduce((s, e) => s + e.contribution.estimate, 0) + r.weekdayMix.estimate + r.unexplained.estimate;
    expect(sum).toBeCloseTo(r.total, 9);
    for (const e of r.explanations) {
      expect(e.share).toBeCloseTo(e.contribution.estimate / r.total, 2);
      expect(e.contribution.q).toBeGreaterThanOrEqual(e.contribution.p);
      expect(e.id).toBe(`driver:${e.driver}`);
      expect(e.summary).toMatch(/^[A-Z].*\.$/);
    }
    // largest contribution first
    const sizes = r.explanations.map((e) => Math.abs(e.contribution.estimate));
    expect([...sizes].sort((a, b) => b - a)).toEqual(sizes);
    // matched days, the second view, agree on the direction of each cause
    expect(alc.matched!.pairs).toBeGreaterThan(0);
    expect(alc.matched!.effect.estimate).toBeGreaterThan(0);
    expect(sh.matched!.effect.estimate).toBeGreaterThan(0);
    expect(alc.matched!.contribution.estimate).toBeCloseTo(alc.matched!.effect.estimate * alc.change, 2);
    // where in the week, as decompose_change gives it
    expect(r.decomposition!.parts.every((p) => p.id === `part:${p.factor}`)).toBe(true);
    expect(r.decomposition!.total).toBeCloseTo(t.total, 2);
    expect(alc.summary).toMatch(/^Alcohol the evening before: \d+% of days before and \d+% after; on such days resting heart rate was \+\S+ bpm against other days of the same week \(95% interval .*\), so it accounts for \+\S+ bpm of the \+\S+ bpm change \(95% interval .*\)\.$/);
    const s = runEngine(w.frame, "competing_explanations", { metric: "hr.resting", ...WINDOWS, candidates: ["alcohol", "short_sleep", "log.stretching"] }).summary;
    expect(s).toMatch(/^Resting heart rate averaged \S+ bpm from .* \(\+\S+ bpm\); (alcohol the evening before|short night) accounts for .* and (alcohol the evening before|short night) accounts for .*, and \+\S+ bpm is not accounted for by the candidates \(95% interval .*\)\. These are associations, not proven causes\.$/);
  });

  it("does not credit a candidate with a level shift that came with it: effects are estimated within weeks", () => {
    // alcohol became common in the last two weeks, but it is the shift that raised heart rate
    const truth: Truth = { alcohol: 0, short: 0, shift: 2.5 };
    const w = world(2, truth);
    const r = run(w);
    const t = truthOf(w, truth);
    const alc = r.explanations.find((e) => e.driver === "alcohol")!;
    expect(alc.role).toBe("unclear");
    expect(covers(alc.contribution, 0)).toBe(true);
    expect(covers(r.unexplained, t.unexplained)).toBe(true);
    // a comparison of all alcohol days with all other days would credit alcohol with much of the shift
    let se = 0;
    let ne = 0;
    let so = 0;
    let no = 0;
    for (let i = 16; i < N; i++) if (w.alcohol[i - 1]) (se += w.hr[i]), ne++;
    else (so += w.hr[i]), no++;
    expect(se / ne - so / no).toBeGreaterThan(0.5);
    expect(Math.abs(alc.effect.estimate)).toBeLessThan(0.5);
  });

  it("is calibrated: the intervals hold the planted contributions and the unexplained rest about 95% of the time", () => {
    let alcohol = 0;
    let short = 0;
    let rest = 0;
    let found = 0;
    const SEEDS = 60;
    for (let seed = 100; seed < 100 + SEEDS; seed++) {
      const w = world(seed, PLANT);
      const r = run(w, { candidates: ["alcohol", "short_sleep"] });
      const t = truthOf(w, PLANT);
      const by = (d: string) => r.explanations.find((e) => e.driver === d)!;
      if (covers(by("alcohol").contribution, t.alcohol)) alcohol++;
      if (covers(by("short_sleep").contribution, t.short)) short++;
      if (covers(r.unexplained, t.unexplained)) rest++;
      if (by("alcohol").role === "accounts" && by("short_sleep").role === "accounts") found++;
    }
    expect(alcohol / SEEDS).toBeGreaterThanOrEqual(0.88);
    expect(short / SEEDS).toBeGreaterThanOrEqual(0.88);
    expect(rest / SEEDS).toBeGreaterThanOrEqual(0.88);
    expect(found / SEEDS).toBeGreaterThanOrEqual(0.9);
  });

  it("explains through a measure per unit, in words a person reads", () => {
    const truth: Truth = { alcohol: 0, short: 0, shift: 0, steps: -0.4 };
    const w = world(3, truth);
    const r = run(w, { candidates: ["steps"] });
    const t = truthOf(w, truth);
    const steps = r.explanations[0];
    expect(steps.kind).toBe("measure");
    expect(steps.exposedDays).toBeNull();
    expect(steps.matched).toBeNull();
    expect(covers(steps.effect, -0.0004)).toBe(true);
    expect(covers(steps.contribution, t.steps)).toBe(true);
    expect(steps.role).toBe(t.steps * t.total > 0 ? "accounts" : "offsets");
    expect(steps.summary).toMatch(/^Steps averaged [\d,]+ before and [\d,]+ after; each extra 1,000 steps went with −\S+ bpm in resting heart rate within a week \(95% interval .*\), so it /);
  });

  it("leaves out candidates it cannot judge, and says why", () => {
    const w = world(4, PLANT);
    const rare = new Float64Array(N).fill(NaN);
    for (let i = 0; i < N; i += 5) rare[i] = i % 10 ? 1 : 0; // logged on one day in five
    const weekly = Float64Array.from({ length: N }, (_, i) => Math.floor(i / 7) % 3); // changes only between weeks
    const frame = makeFrame({ ...w.cols, "log.rare": rare, weekly });
    const r = runEngine(frame, "competing_explanations", { metric: "hr.resting", ...WINDOWS, candidates: ["alcohol", "log.rare", "weekly"] }).result;
    expect(r.explanations.map((e) => e.driver)).toEqual(["alcohol"]);
    expect(r.skipped).toEqual([
      { driver: "log.rare", why: expect.stringMatching(/^It was known on only \d+ of the \d+ days with resting heart rate, too few to compare\.$/) },
      { driver: "weekly", why: "It never changed within a week here, so its effect cannot be told apart from other week-to-week changes." },
    ]);
  });

  it("uses its defaults, and rejects malformed parameters", () => {
    const w = world(5, PLANT);
    const d = runEngine(w.frame, "competing_explanations", { ...WINDOWS }).result;
    expect(d.metric).toBe("hr.resting");
    expect(d.explanations.map((e) => e.driver).sort()).toEqual(["alcohol", "short_sleep", "steps"]);
    expect(d.reference).toMatchObject({ from: isoDate(first + N - 180), to: isoDate(first + N - 1) });
    const cases: [Record<string, unknown>, string][] = [
      [{ candidates: ["hr.resting"] }, "invalid_query"],
      [{ candidates: ["nope"] }, "invalid_query"],
      [{ candidates: "alcohol" }, "invalid_query"],
      [{ candidates: Array.from({ length: 9 }, (_, i) => `c${i}`) }, "invalid_query"],
      [{ metric: "nope" }, "invalid_query"],
      [{ from: WINDOWS.after.to, to: WINDOWS.before.from }, "invalid_query"],
      [{ after: { from: WINDOWS.after.to, to: WINDOWS.after.from } }, "invalid_query"],
      [{ before: { from: "2020-01-01", to: "2020-01-31" } }, "not_found"],
      [{ colour: "red" }, "invalid_query"],
    ];
    for (const [params, code] of cases) expect(errorOf(() => run(w, params)).code, JSON.stringify(params)).toBe(code);
  });

  it("is deterministic", () => {
    const w = world(6, PLANT);
    expect(JSON.stringify(run(w))).toBe(JSON.stringify(run(w)));
  });
});
