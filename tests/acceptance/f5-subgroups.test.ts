/**
 * F5 acceptance tests for the interaction explorer (A46), the overlap diagram (A95) and competing
 * explanations (A78), run against the real core through its contract on the "patterns" synthetic
 * export, with an invented log entered the way a person would enter it, over the last 26 weeks:
 *
 * - a "late coffee" tag on some afternoons (30% of days, then 70% in the last three weeks), a
 *   "late screen" tag (20%, then 70%) and a "stretching" tag (30%, then 80%);
 * - an evening focus rating that late coffee raises by 2 on weekdays and not at weekends (a
 *   planted interaction), an energy rating that late coffee raises by 1 on every day (no
 *   interaction), and a calm rating that late screens lower by 1.5 and late coffee by 1, with
 *   stretching doing nothing (a planted two-cause change, as both causes became more common).
 *
 * The tests are those of FEATURES.md: a planted interaction is detected and the null shows none;
 * an intersection of the overlap diagram holds exactly its dates; a planted two-cause change shows
 * both causes with what each explains. The screens (Lab, the evidence drawer) are the interface
 * thread's to check.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { CohortCountResult, CompetingExplanationsResult, MeridianCore, OverlapResult, SubgroupsResult } from "@/contracts";
import { WELL_RECORDED } from "@/engine/data";
import { MemoryFs } from "@/store/fs";
import { createRng } from "@/util/random";
import { dayStartUtc, isoDate, localDayOf, parseIsoDate, weekdayOf } from "@/util/tz";
import { openMeridian } from "@/workers/core/meridian";
import { generate } from "../../tools/generate/index";

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

const ZONE = "Australia/Sydney";
const DAYS = 182;
const AFTER_DAYS = 21;

interface Planted {
  days: number[];
  coffee: Map<number, boolean>;
  screen: Map<number, boolean>;
  stretching: Map<number, boolean>;
  focus: Map<number, number>;
  energy: Map<number, number>;
  calm: Map<number, number>;
}

let core: MeridianCore;
let planted: Planted;
let first: number;
let last: number;
const range = () => ({ from: isoDate(first), to: isoDate(last) });
const before = () => ({ from: isoDate(last - AFTER_DAYS - 27), to: isoDate(last - AFTER_DAYS) });
const after = () => ({ from: isoDate(last - AFTER_DAYS + 1), to: isoDate(last) });

beforeAll(async () => {
  const g = generate("patterns", 0, { format: "zip", seed: 7 });
  core = await openMeridian({ fs: new MemoryFs(), now: () => g.truth.snapshot.exportDate + 3600, zone: ZONE });
  const r = await core.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(g.bytes)]), name: "export.zip" }).done;
  expect(r.outcome).toBe("published");
  for (const l of g.truth.logs) await core.logs.add({ kind: l.kind, key: l.name, value: l.value, lane: "app", refersTo: { start: l.time, end: l.time } });
  last = localDayOf(ZONE, g.truth.snapshot.exportDate) - 1; // the last complete day
  first = last - DAYS + 1;
  // One fixed invented world. Over the first eight seeds of this planting, five pass every check
  // below and the three misses are of the kinds the method's own rates predict: a false interaction
  // in the null (about 5% by design), an interval missing the true contribution (about 5% per
  // interval) and a cause not clearly detected (power below 100%). tests/engine/subgroups.test.ts
  // and tests/engine/explanations.test.ts measure those rates over hundreds of worlds.
  const rng = createRng("f5-subgroups acceptance|1");
  planted = { days: [], coffee: new Map(), screen: new Map(), stretching: new Map(), focus: new Map(), energy: new Map(), calm: new Map() };
  const rating = (x: number) => Math.max(0, Math.min(10, Math.round(x)));
  for (let day = first; day <= last; day++) {
    const late = day > last - AFTER_DAYS;
    const coffee = rng.next() < (late ? 0.7 : 0.3);
    const screen = rng.next() < (late ? 0.7 : 0.2);
    const stretching = rng.next() < (late ? 0.8 : 0.3);
    const weekend = weekdayOf(day) >= 5;
    const focus = rating(6 + rng.normal() + (coffee && !weekend ? 2 : 0));
    const energy = rating(6 + rng.normal() + (coffee ? 1 : 0));
    const calm = rating(6 + 0.8 * rng.normal() - (screen ? 1.5 : 0) - (coffee ? 1 : 0));
    planted.days.push(day);
    planted.coffee.set(day, coffee);
    planted.screen.set(day, screen);
    planted.stretching.set(day, stretching);
    planted.focus.set(day, focus);
    planted.energy.set(day, energy);
    planted.calm.set(day, calm);
    const at = (h: number) => ({ start: dayStartUtc(ZONE, day) + h * 3600, end: dayStartUtc(ZONE, day) + h * 3600 + 60 });
    if (coffee) await core.logs.add({ kind: "tag", key: "late-coffee", value: null, lane: "app", refersTo: at(15) });
    if (screen) await core.logs.add({ kind: "tag", key: "late-screen", value: null, lane: "app", refersTo: at(15.5) });
    if (stretching) await core.logs.add({ kind: "tag", key: "stretching", value: null, lane: "app", refersTo: at(16) });
    await core.logs.add({ kind: "rating", key: "focus", value: focus, lane: "app", refersTo: at(19) });
    await core.logs.add({ kind: "rating", key: "energy", value: energy, lane: "app", refersTo: at(19) });
    await core.logs.add({ kind: "rating", key: "calm", value: calm, lane: "app", refersTo: at(19) });
  }
});

const mean = (xs: number[]) => xs.reduce((s, v) => s + v, 0) / xs.length;
const covers = (i: { low: number; high: number }, x: number) => i.low <= x && x <= i.high;

describe("F5 acceptance: interactions, overlaps and competing explanations", () => {
  it("A46: a planted interaction is detected, with counts and intervals for each subgroup; the null shows none", async () => {
    const r = await core.engine.run<SubgroupsResult>("subgroups", { exposure: "log.late-coffee", outcome: "log.focus", by: "weekday", ...range() }).done;
    const split = r.result.splits[0];
    const [weekdays, weekends] = split.groups;
    expect(split.groups.map((g) => g.label)).toEqual(["Weekdays", "Weekend days"]);
    // counts are exactly the logged days
    const count = (weekend: boolean, coffee: boolean) => planted.days.filter((d) => weekdayOf(d) >= 5 === weekend && planted.coffee.get(d) === coffee).length;
    expect([weekdays.exposedDays, weekdays.unexposedDays, weekends.exposedDays, weekends.unexposedDays]).toEqual([count(false, true), count(false, false), count(true, true), count(true, false)]);
    const exposedFocus = planted.days.filter((d) => weekdayOf(d) < 5 && planted.coffee.get(d)).map((d) => planted.focus.get(d)!);
    expect(weekdays.exposedMean).toBeCloseTo(mean(exposedFocus), 3);
    expect(weekdays.effect!.low).toBeGreaterThan(0);
    expect(covers(weekdays.effect!, 2)).toBe(true);
    expect(covers(weekends.effect!, 0)).toBe(true);
    expect(split.interaction!.detected).toBe(true);
    expect(covers(split.interaction!, -2)).toBe(true);
    expect(split.interaction!.high).toBeLessThan(0);
    expect(r.summary).toMatch(/^After late coffee logged, focus \(0–10\) differed by \+\S+ on weekdays \(\d+ exposed and \d+ other days\) and by \S+ on weekend days \(\d+ and \d+\); the gap of −\S+ \(95% interval −\S+ to −\S+\) is clear, an association rather than a proven cause\.$/);
    expect((await core.evidence.receipt(r.id)).id).toBe(r.id);
    expect((await core.evidence.reproduce(r.id)).identical).toBe(true);

    // the null: late coffee raises energy by the same amount on every day
    const n = await core.engine.run<SubgroupsResult>("subgroups", { exposure: "log.late-coffee", outcome: "log.energy", by: "weekday", ...range() }).done;
    expect(n.result.splits[0].interaction!.detected).toBe(false);
    for (const g of n.result.splits[0].groups) expect(covers(g.effect!, 1)).toBe(true);
    expect(n.summary).toMatch(/the data do not show it differing between weekdays and weekend days\.$/);
    // and with the default splits (weekday or weekend, workouts) as well
    const d = await core.engine.run<SubgroupsResult>("subgroups", { exposure: "log.late-coffee", outcome: "log.energy", ...range() }).done;
    expect(d.result.splits.map((s) => s.by)).toEqual(["weekday", "workout.count"]);
    for (const s of d.result.splits) expect(s.interaction?.detected ?? false).toBe(false);
  });

  it("A95: clicking an intersection selects exactly those dates", async () => {
    const sets = [
      { label: "Late coffee", where: [{ column: "log.late-coffee", op: ">", value: 0 }] },
      { label: "Short night", where: [{ column: "sleep.asleep", op: "<", value: 400 }] },
      { label: "Workout", where: [{ column: "workout.count", op: ">", value: 0 }] },
    ];
    const r = await core.engine.run<OverlapResult>("overlap", { sets, outcome: "log.focus", ...range() }).done;
    const t = await core.query.days({ ...range(), columns: ["sleep.asleep", "cov.sleep", "workout.count"] });
    const row = (date: string) => t.dates.indexOf(date as never);
    // each day's conditions from the day table and the log, independently of the engine
    const judge = (day: number): number[] | null => {
      const i = row(isoDate(day));
      const asleep = t.columns["cov.sleep"]![i]! >= WELL_RECORDED ? t.columns["sleep.asleep"]![i]! : NaN;
      const workouts = t.columns["workout.count"]![i]!;
      if (!Number.isFinite(asleep) || !Number.isFinite(workouts)) return null;
      return [planted.coffee.get(day)!, asleep < 400, workouts > 0].flatMap((met, k) => (met ? [k] : []));
    };
    const expected = new Map<string, string[]>();
    const undetermined: string[] = [];
    for (const day of planted.days) {
      const m = judge(day);
      if (!m) undetermined.push(isoDate(day));
      else expected.set(m.join(","), [...(expected.get(m.join(",")) ?? []), isoDate(day)]);
    }
    expect(r.result.ofDays).toBe(DAYS);
    expect(r.result.undetermined.dates).toEqual(undetermined);
    expect(r.result.intersections.length).toBe(expected.size);
    for (const x of r.result.intersections) {
      // the selection a click makes is the intersection's dates: exactly the days that met precisely its conditions
      expect(x.dates, x.label).toEqual(expected.get(x.members.join(",")));
      expect(x.outcome!.mean).toBeCloseTo(mean(x.dates.map((d) => planted.focus.get(parseIsoDate(d))!)), 3);
    }
    // and each condition's own days are the cohort builder's
    for (const [k, s] of sets.entries()) {
      const c = await core.engine.run<CohortCountResult>("cohort_count", { where: s.where, ...range() }).done;
      expect(r.result.sets[k].dates).toEqual(c.result.dates);
    }
    expect((await core.evidence.receipt(r.id)).id).toBe(r.id);
  });

  it("A78: a planted two-cause change shows both causes, with what each explains", async () => {
    const r = await core.engine.run<CompetingExplanationsResult>("competing_explanations", {
      metric: "log.calm",
      before: before(),
      after: after(),
      candidates: ["log.late-screen", "log.late-coffee", "log.stretching"],
    }).done;
    const x = r.result;
    const inWindow = (w: { from: string; to: string }) => planted.days.filter((d) => d >= parseIsoDate(w.from) && d <= parseIsoDate(w.to));
    const change = (f: (d: number) => number) => mean(inWindow(after()).map(f)) - mean(inWindow(before()).map(f));
    const total = change((d) => planted.calm.get(d)!);
    const dScreen = change((d) => +planted.screen.get(d)!);
    const dCoffee = change((d) => +planted.coffee.get(d)!);
    expect(x.total).toBeCloseTo(total, 3);
    const by = (driver: string) => x.explanations.find((e) => e.driver === driver)!;
    const screen = by("log.late-screen");
    const coffee = by("log.late-coffee");
    const stretching = by("log.stretching");
    expect(screen.change).toBeCloseTo(dScreen, 3);
    expect(coffee.change).toBeCloseTo(dCoffee, 3);
    // both causes are shown, each with what it explains
    expect(screen.role).toBe("accounts");
    expect(coffee.role).toBe("accounts");
    expect(covers(screen.contribution, -1.5 * dScreen)).toBe(true);
    expect(covers(coffee.contribution, -1 * dCoffee)).toBe(true);
    expect(screen.share).toBeGreaterThan(0);
    expect(coffee.share).toBeGreaterThan(0);
    expect(stretching.role).toBe("unclear");
    expect(covers(stretching.contribution, 0)).toBe(true);
    // the parts add up to the change
    expect(x.explanations.reduce((s, e) => s + e.contribution.estimate, 0) + x.weekdayMix.estimate + x.unexplained.estimate).toBeCloseTo(x.total, 9);
    expect(covers(x.unexplained, total + 1.5 * dScreen + dCoffee)).toBe(true);
    // matched days agree on the direction, and decompose_change says where in the week
    expect(screen.matched!.effect.estimate).toBeLessThan(0);
    expect(coffee.matched!.effect.estimate).toBeLessThan(0);
    expect(x.decomposition).not.toBeNull();
    expect(r.summary).toMatch(/^Calm \(0–10\) averaged \S+ from .* \(−\S+\); (late screen logged|late coffee logged) accounts for −\S+ \(95% interval .*\) and (late screen logged|late coffee logged) accounts for −\S+ \(95% interval .*\), and .* is not accounted for by the candidates \(95% interval .*\)\. These are associations, not proven causes\.$/);
    expect(screen.summary).toMatch(/^Late screen logged: \d+% of days before and \d+% after; on such days calm \(0–10\) was −\S+ against other days of the same week \(95% interval .*\), so it accounts for −\S+ of the −\S+ change \(95% interval .*\)\.$/);
    expect((await core.evidence.reproduce(r.id)).identical).toBe(true);
  });
});
