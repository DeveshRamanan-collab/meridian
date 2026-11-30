/**
 * The mock core: the contract suite, plus checks that the planted patterns in MOCK_TRUTH are
 * really in the data, that facts agree with the day table, and that common calls are fast.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { ChangepointsResult, CounterexamplesResult, LagScanResult, MatchedDaysResult, MeridianCore } from "@/contracts";
import { createMockMeridian, MOCK_TRUTH, mockTruth } from "@/contracts/mock";
import { dayStartUtc, isoDate, isoWeekOf, parseIsoDate, weekStartOf } from "@/util/tz";
import { contractSuite } from "./suite";

const T = MOCK_TRUTH;
const make = (seed?: number) => createMockMeridian({ seed, latencyMs: 0, timeScale: 0 });

contractSuite("mock", ({ seed }) => make(seed), { makeEmpty: () => createMockMeridian({ latencyMs: 0, timeScale: 0, empty: true }), importsAnyFile: true });

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

describe("mock: planted patterns (MOCK_TRUTH)", () => {
  let core: MeridianCore;
  const day = (iso: string) => parseIsoDate(iso);

  beforeAll(() => {
    core = make();
  });

  it("describes the default world", () => {
    expect(T.firstDate).toBe("2025-05-23");
    expect(T.lastDate).toBe("2026-11-30");
    expect(T.latestWeek).toBe("2026-W48");
    expect(T.quietWeek).toBe("2026-W47");
    expect(T.thinWeek).toBe("2026-W45");
    expect(T.dstDays.map((d) => d.hours)).toEqual([23, 25, 23]); // Oct 2025 on, Apr 2026 off, Oct 2026 on
    expect(mockTruth({ now: T.now, zone: T.zone })).toEqual(T);
  });

  it("finds the resting heart rate change point", async () => {
    const r = await core.engine.run<ChangepointsResult>("changepoints", { metric: "hr.resting" }).done;
    const near = r.result.changepoints.find((c) => Math.abs(day(c.date) - day(T.restingHrChange.date)) <= 4);
    expect(near, JSON.stringify(r.result.changepoints)).toBeDefined();
    expect(near!.delta).toBeLessThan(-2.5);
    const facts = await core.evidence.facts({ week: T.restingHrChange.week, metric: "hr.resting" });
    const after = await core.evidence.facts({ week: isoWeekAfter(T.restingHrChange.date, 7), metric: "hr.resting" });
    expect(facts.length + after.length).toBeGreaterThan(0);
    expect([...facts, ...after].some((f) => f.meaningful && f.direction === "down")).toBe(true);
  });

  it("links short nights with afternoon fog, with real counterexamples", async () => {
    const lag = await core.engine.run<LagScanResult>("lag_scan", { x: "sleep.asleep", y: "log.fog" }).done;
    expect(lag.result.best?.lag).toBe(0);
    expect(lag.result.best!.rho).toBeLessThan(-0.15);
    const ce = await core.engine.run<CounterexamplesResult>("counterexamples", { claim: "short_sleep_fog", k: 20, from: T.firstDate }).done;
    const dates = ce.result.examples.map((e) => e.date);
    for (const d of T.shortSleepFog.counterexamples) expect(dates, d).toContain(d);
    const facts = await core.evidence.facts({ week: T.latestWeek });
    const diff = facts.find((f) => f.id === `f:assoc.short_sleep.fog:${T.latestWeek}`)!;
    expect(diff.raw!).toBeGreaterThanOrEqual(1);
  });

  it("links an alcohol tag with lower HRV the next night", async () => {
    const r = await core.engine.run<MatchedDaysResult>("matched_days", { exposure: "alcohol", outcome: "hrv.night", from: T.firstDate }).done;
    expect(r.result.treatedDays).toBeGreaterThan(20);
    expect(r.result.effect.estimate).toBeLessThan(-6);
    expect(r.result.effect.high).toBeLessThan(0);
  });

  it("has thin nights, a thin week and a watch-off gap", async () => {
    const t = await core.query.days({ from: T.firstDate, to: T.lastDate, columns: ["cov.sleep", "cov.heart", "hr", "steps", "water"] });
    const at = (iso: string) => t.dates.indexOf(iso);
    for (const d of T.thinNights) expect(t.columns["cov.sleep"]![at(d)]!, d).toBeLessThan(0.6);
    for (const d of T.watchOffGap.days) {
      expect(t.columns["cov.heart"]![at(d)]!, d).toBe(0);
      expect(Number.isNaN(t.columns.hr![at(d)]!), d).toBe(true);
      expect(t.columns.steps![at(d)]!, d).toBeGreaterThan(0); // the phone kept counting
    }
    const facts = await core.evidence.facts({ week: T.thinWeek });
    expect(facts.find((f) => f.id === `f:cov.sleep.week:${T.thinWeek}`)!.value).toBe("3 of 7");
    const b = await core.briefing.deterministic(T.thinWeek);
    expect(b.coverageNote).toMatch(/not reliable|thinly recorded/);
    expect(b.changed.some((c) => c.chart?.metric.startsWith("sleep."))).toBe(false);
  });

  it("has a quiet week with no meaningful change", async () => {
    const facts = await core.evidence.facts({ week: T.quietWeek });
    expect(facts.filter((f) => f.meaningful).map((f) => f.id)).toEqual([]);
    const b = await core.briefing.deterministic(T.quietWeek);
    expect(b.changed).toEqual([]);
    expect(b.headline).toMatch(/^Nothing moved/);
  });

  it("has a late-night streak in the latest week", async () => {
    const ss = await core.query.sleepSessions({ from: T.lateNightStreak.from, to: T.lateNightStreak.to });
    const mains = ss.filter((s) => s.kind === "main");
    expect(mains.length).toBe(5);
    for (const s of mains) expect(s.onsetClock!, s.date).toBeGreaterThanOrEqual(1500); // after 01:00
    const b = await core.briefing.deterministic(T.latestWeek);
    expect(b.changed.map((c) => c.chart?.metric)).toContain("sleep.onset");
  });

  it("has a trip to Perth with a travel event and local-time nights", async () => {
    const start = dayStartUtc(T.zone, day(T.travel.departure));
    const end = dayStartUtc(T.zone, day(T.travel.returnDate) + 2);
    const evs = await core.query.events({ range: { start, end }, kinds: ["travel"] });
    expect(evs.length).toBe(1);
    expect(evs[0]!.label).toMatch(/Perth/);
    const ss = await core.query.sleepSessions({ from: T.travel.nights[0]!, to: T.travel.nights[T.travel.nights.length - 1]! });
    expect(ss.filter((s) => s.kind === "main").length).toBe(3);
  });

  it("labels a short sleep after midnight as split sleep, like the real core", async () => {
    const ss = await core.query.sleepSessions({ from: T.splitSleep, to: T.splitSleep });
    expect(ss.map((s) => s.id).sort()).toEqual([`ev:sleep:${T.splitSleep}`, `ev:sleep:${T.splitSleep}:split`]);
    const split = ss.find((s) => s.kind === "split")!;
    expect(split.onsetClock!).toBeGreaterThan(1440); // after midnight, counted from the evening before
    const t = await core.query.days({ from: T.splitSleep, to: T.splitSleep, columns: ["sleep.asleep"] });
    expect(t.columns["sleep.asleep"]![0]!).toBeCloseTo(ss.reduce((a, s) => a + s.asleepMin!, 0), 6);
  });

  it("stages the revised night and the possible removal for review", async () => {
    const staged = (await core.ingest.receipts()).find((r) => r.outcome === "staged_for_review")!;
    const groups = staged.changes.filter((g) => g.ambiguous);
    expect(groups.map((g) => g.cls).sort()).toEqual(["possible_removal", "revision"]);
    const rev = groups.find((g) => g.cls === "revision")!;
    expect(rev.summary).toMatch(/revised/);
    const rs = await core.ingest.receipts();
    expect(rs.filter((r) => r.outcome === "published").length).toBe(12);
    expect(rs.filter((r) => r.outcome === "identical").length).toBe(1);
    expect(rs.filter((r) => r.outcome === "refused_incomplete").length).toBe(1);
  });

  it("week facts agree with the day table", async () => {
    const monday = weekMonday(T.latestWeek);
    const t = await core.query.days({ from: isoDate(monday), to: isoDate(monday + 6), columns: ["steps", "sleep.asleep", "cov.sleep", "cov.activity", "workout.count"] });
    const facts = await core.evidence.facts({ week: T.latestWeek });
    const f = (id: string) => facts.find((x) => x.id === `f:${id}:${T.latestWeek}`)!;
    const asleep = t.dates.map((_, i) => i).filter((i) => t.columns["cov.sleep"]![i]! >= 0.6).map((i) => t.columns["sleep.asleep"]![i]!);
    expect(f("sleep.asleep.week.median").raw).toBeCloseTo(median(asleep), 6);
    const steps = t.dates.map((_, i) => i).filter((i) => t.columns["cov.activity"]![i]! >= 0.5).map((i) => t.columns.steps![i]!);
    expect(f("steps.week.median").raw).toBeCloseTo(median(steps), 6);
    const workouts = Array.from(t.columns["workout.count"]!).filter(Number.isFinite).reduce((a, b) => a + b, 0);
    expect(f("workout.count.week.total").raw).toBe(workouts);
  });

  it("streams Fable's briefing and saves it", async () => {
    const h = core.briefing.fable(T.latestWeek);
    const types: string[] = [];
    h.onProgress((d) => types.push(d.type));
    const b = await h.done;
    expect(b.origin).toBe("fable");
    expect(b.model).toBe("claude-fable-5-2");
    expect(types[0]).toBe("status");
    expect(types).toContain("headline");
    expect(types).toContain("item");
    expect(types.filter((x) => x === "removed").length).toBe(1);
    expect(types[types.length - 1]).toBe("done");
    expect(await core.briefing.saved(T.latestWeek)).toEqual(b);
    expect(await core.briefing.saved("2025-W30")).toBeNull();
  });
});

describe("mock: speed (after the first call)", () => {
  it("answers the common calls within 50 ms", async () => {
    const core = make();
    const time = async (f: () => Promise<unknown>) => {
      const t0 = performance.now();
      await f();
      return performance.now() - t0;
    };
    const days = () => core.query.days({ from: T.firstDate, to: T.lastDate });
    const d = day0();
    const minute = () => core.query.series({ metric: "steps", range: { start: dayStartUtc(T.zone, d), end: dayStartUtc(T.zone, d + 1) }, step: 60 });
    const brief = () => core.briefing.deterministic(T.latestWeek);
    const cold = { days: await time(days), minute: await time(minute), brief: await time(brief) };
    const warm = { days: await time(days), minute: await time(minute), brief: await time(brief) };
    const fresh = make();
    const coldFresh = await time(() => fresh.query.days({ from: T.firstDate, to: T.lastDate }));
    console.log(`mock timings (ms): first call days(80 weeks) ${coldFresh.toFixed(0)} on a new core; warm days ${warm.days.toFixed(1)}, minute series ${warm.minute.toFixed(1)} (cold ${cold.minute.toFixed(1)}), deterministic briefing ${warm.brief.toFixed(1)} (cold ${cold.brief.toFixed(1)})`);
    expect(warm.days).toBeLessThan(50);
    expect(warm.minute).toBeLessThan(50);
    expect(warm.brief).toBeLessThan(50);
  });
});

function day0(): number {
  return parseIsoDate(T.lastDate) - 3;
}

function weekMonday(week: string): number {
  const [y, w] = week.split("-W").map(Number) as [number, number];
  return weekStartOf(parseIsoDate(`${y}-01-04`)) + (w - 1) * 7;
}

function isoWeekAfter(date: string, days: number): string {
  const w = isoWeekOf(parseIsoDate(date) + days);
  return `${w.isoYear}-W${w.week < 10 ? "0" : ""}${w.week}`;
}
