/**
 * F4 acceptance tests (PLAN.md section 30, F4 "Earn predictive features"), run against the real
 * core through its contract (`MeridianCore`) on synthetic worlds built from the null preset, where
 * nothing but the weekday and chance sets a bedtime:
 *
 * - the null world itself, whose sleep onset the weekday median already predicts as well as
 *   anything can;
 * - a world whose late nights come in runs of 5 to 14 nights, so last night says something
 *   about tonight that the same weekday a month ago does not, exported every week;
 * - the same runs until day 140, then late nights on weekends only, which the weekday median
 *   predicts from a few weeks on and the model fitted to the runs does not.
 *
 * The personal response curve (A54) is drawn on the runs world with an invented morning fog rating
 * that is worse after late nights.
 *
 * The forecast panel and the curve on screen (A20, A54, A57, A88) are the interface thread's to check.
 */
import { describe, expect, it, vi } from "vitest";
import type { MeridianCore, OutcomeForecast, ResponseCurveResult } from "@/contracts";
import { WELL_RECORDED } from "@/engine/data";
import { MemoryFs, type VaultFs } from "@/store/fs";
import { dayStartUtc, isoDate, isoWeekOf, localDayOf, parseIsoDate, weekStartOf } from "@/util/tz";
import { openMeridian, type CoreOptions } from "@/workers/core/meridian";
import { buildWorld, generate, preset, renderToBytes, type Generated, type SnapshotSpec } from "../../tools/generate/index";
import { random } from "../planner/fixture";

vi.setConfig({ testTimeout: 240_000 });

const ZONE = "Australia/Sydney";
const SEED = 7;
/** The first day of weekends-only late nights in the deteriorating world. */
const SWITCH = 140;

/**
 * Wake days (offsets from the world's first day, a Monday) after a late night: alternating runs of
 * 5 to 14 late and usual nights, and from `weekendsFrom` on only Saturday and Sunday mornings.
 */
function lateRuns(upTo: number, weekendsFrom: number | null): number[] {
  const r = random(SEED);
  const out: number[] = [];
  let late = false;
  for (let d = 0; d <= upTo; late = !late) {
    const n = 5 + Math.floor(r() * 10);
    for (let k = 0; k < n && d <= upTo; k++, d++) {
      if (weekendsFrom !== null && d >= weekendsFrom) {
        if (d % 7 >= 5) out.push(d);
      } else if (late) out.push(d);
    }
  }
  return out;
}

/** The null world with these late nights, exported at 21:00 on each of `days`. */
function world(lateNights: number[], days: number[]): Generated[] {
  const p = preset("null", SEED);
  const w = buildWorld({ ...p.options, time: { ...p.options.time, lateNights } } as never);
  const snapshots: SnapshotSpec[] = days.map((day, i) => ({ label: `week-${i}`, day, clock: "21:00:00", ...(i ? { previous: i - 1 } : {}) }));
  return days.map((_, i) => renderToBytes(w, snapshots, i, { format: "zip" }));
}

interface Clock {
  now: number;
}

async function importInto(core: MeridianCore, g: Generated, clock: Clock): Promise<string> {
  clock.now = g.truth.snapshot.exportDate + 3600;
  const r = await core.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(g.bytes)]), name: "export.zip" }).done;
  expect(r.outcome).toBe("published");
  return r.snapshot!;
}

async function open(fs: VaultFs, clock: Clock, extra: Partial<CoreOptions> = {}): Promise<MeridianCore> {
  return openMeridian({ fs, now: () => clock.now, zone: ZONE, ...extra });
}

const onsetOf = (os: OutcomeForecast[]) => os.find((o) => o.outcome === "sleep.onset")!;

describe("F4 acceptance", () => {
  it("1. the backtest gate hides a forecast that does not beat the weekday median, and says why", async () => {
    const g = generate("null", 0, { format: "zip", seed: SEED });
    const clock = { now: 0 };
    const core = await open(new MemoryFs(), clock);
    await importInto(core, g, clock);
    const n = await core.forecasts.next();
    const o = onsetOf(n.outcomes);
    expect(o.status).toBe("hidden");
    expect(o.gate).toMatchObject({ passed: false, reason: "no_skill" });
    expect(o.gate.skill!).toBeLessThan(0.1);
    expect(o.gate.testDays).toBeGreaterThanOrEqual(20);
    // no estimate and no range, only the weekday median it failed to beat
    expect(o.next).toMatchObject({ estimate: null, low: null, high: null });
    expect(Number.isFinite(o.next!.baseline)).toBe(true);
    expect(o.text).toMatch(new RegExp(`^Sleep onset: no forecast\\. Over ${o.gate.testDays} held-out days the next-night forecast was off by .+ on average, against .+ for the weekday median: it did not beat it by the 10% a forecast needs\\.$`));
    const fan = await core.forecasts.fan({ outcome: "sleep.onset" });
    expect(fan.reachDays).toBeNull();
    expect(fan.text).toBe("No fan: the sleep onset forecast does not beat the weekday median by 10% even for the next night.");
    // the import still recorded what the model computed, marked as not shown
    const [rec] = await core.forecasts.records();
    const points = rec!.points.filter((p) => p.outcome === "sleep.onset");
    expect(points.length).toBeGreaterThan(0);
    expect(points.every((p) => !p.shown)).toBe(true);
  });

  it("2. calibration reports how often the advertised 80% ranges held, against nominal", async () => {
    const days = [170, 177, 184, 191, 198, 205, 212, 219];
    const gens = world(lateRuns(230, null), days);
    const clock = { now: 0 };
    const core = await open(new MemoryFs(), clock);
    const ids: string[] = [];
    for (const g of gens) ids.push(await importInto(core, g, clock));
    // one record per import, written when it was published, newest first
    const records = await core.forecasts.records();
    expect(records.map((r) => r.snapshot)).toEqual([...ids].reverse());
    expect(records.every((r) => r.version === "night-forecast-1")).toBe(true);

    const cal = await core.forecasts.calibration();
    expect(cal).toMatchObject({ snapshot: ids.at(-1), records: days.length - 1 });
    const onset = cal.outcomes.find((o) => o.outcome === "sleep.onset")!;
    expect(onset.level).toBe(0.8);
    expect(onset.live.scored).toBeGreaterThanOrEqual(10);

    // the same score, recomputed from the records and the day table (nights recorded thinly do not count)
    const head = localDayOf(ZONE, gens.at(-1)!.truth.snapshot.exportDate);
    const t = await core.query.days({ from: isoDate(head - 70), to: isoDate(head), columns: ["sleep.onset", "cov.sleep"] });
    const value = new Map(t.dates!.map((d, i) => [d, t.columns["cov.sleep"]![i]! >= WELL_RECORDED ? t.columns["sleep.onset"]![i]! : NaN]));
    let scored = 0;
    let inside = 0;
    for (const r of records.slice(1)) {
      for (const p of r.points) {
        if (p.outcome !== "sleep.onset" || !p.shown) continue;
        const a = value.get(p.date);
        if (a === undefined || !Number.isFinite(a)) continue;
        scored++;
        if (a >= p.low && a <= p.high) inside++;
      }
    }
    expect(onset.live).toMatchObject({ scored, inside, coverage: Math.round((inside / scored) * 1000) / 1000 });
    expect(onset.text).toContain(`of ${scored} shown forecasts made at an import and recorded since, ${inside} (${Math.round((inside / scored) * 100)}%) fell inside their 80% range, against the 80% advertised.`);
    expect(onset.text).toMatch(/They were off by .+ on average, against .+ for the weekday median on the same days\./);
    // the next-night backtest's coverage is reported beside it
    expect(onset.backtest.scored).toBeGreaterThanOrEqual(20);
    expect(onset.text).toContain(`the next-night 80% ranges held on ${onset.backtest.inside} of ${onset.backtest.scored} days`);
    expect(onset.live.byHorizon.find((h) => h.horizonDays === 1)!.scored).toBeGreaterThan(0);
  });

  it("3. a forecast saved in a plan is unchanged after model updates", async () => {
    const gens = world(lateRuns(230, null), [212, 219]);
    const fs = new MemoryFs();
    const clock = { now: 0 };
    const before = await open(fs, clock);
    const first = await importInto(before, gens[0]!, clock);
    const lastDay = localDayOf(ZONE, gens[0]!.truth.snapshot.exportDate) - 1;
    const w = isoWeekOf(weekStartOf(lastDay + 1) + 7);
    const week = `${w.isoYear}-W${String(w.week).padStart(2, "0")}`;
    const u = await before.planner.usualWeek(week);
    const scenario = await before.planner.save({ title: "Next week", week, base: "usual", blocks: u.blocks, baseBlocks: u.blocks, constraints: [], priorities: [] });
    const saved = await before.planner.saveForWeek({ id: scenario.id });
    expect(saved.forecast).not.toBeNull();
    const [record] = await before.forecasts.records();
    expect(record!.version).toBe("night-forecast-1");

    // the models change, and a new export arrives
    const after = await open(fs, clock, { models: { planner: "planner-2", forecast: "forecast-2", nightForecast: "night-forecast-2" } });
    await importInto(after, gens[1]!, clock);
    expect(await after.planner.savedPlan(saved.id)).toEqual(saved);
    const v = await after.planner.versusActual({ saved: saved.id });
    expect(v.modelChanged).toBe(true);
    expect(v.lines).toContain("The forecast is shown as it was saved; the model has changed since.");
    // what the first import forecast is kept as it was, beside the new model's record
    const records = await after.forecasts.records();
    expect(records.map((r) => r.version)).toEqual(["night-forecast-2", "night-forecast-1"]);
    expect(records[1]).toEqual(record);
    expect((await after.forecasts.next({ snapshot: first })).version).toBe("night-forecast-2");
    expect((await after.forecasts.records())[1]).toEqual(record);
    // and the new snapshot scores it
    const cal = await after.forecasts.calibration();
    expect(cal.records).toBe(1);
    expect(cal.outcomes.find((o) => o.outcome === "sleep.onset")!.live.scored).toBeGreaterThan(0);
  });

  it("4. a deteriorating model retires, with a note, and draws no fan", async () => {
    const gens = world(lateRuns(230, SWITCH), [133, 219]);
    const clock = { now: 0 };
    const core = await open(new MemoryFs(), clock);
    // while late nights still come in runs, the forecast earns its place
    await importInto(core, gens[0]!, clock);
    const early = onsetOf((await core.forecasts.next()).outcomes);
    expect(early.status).toBe("shown");
    expect(early.next!.estimate).not.toBeNull();

    // ten weeks into weekends-only late nights
    await importInto(core, gens[1]!, clock);
    const o = onsetOf((await core.forecasts.next()).outcomes);
    expect(o.status).toBe("retired");
    expect(o.retired).not.toBeNull();
    expect(o.retired!.passesNeeded).toBe(4);
    // it had passed, then failed four weekly gates running, and has failed every week since
    const passed = o.history.map((h) => h.passed);
    const lastPass = passed.lastIndexOf(true);
    expect(lastPass).toBeGreaterThanOrEqual(0);
    expect(passed.length - lastPass - 1).toBeGreaterThanOrEqual(4);
    expect(o.retired!.since).toBe(o.history[lastPass + 4]!.through);
    // after the late nights moved to weekends (the world's first day is Monday 5 January 2026)
    expect(parseIsoDate(o.retired!.since)).toBeGreaterThan(parseIsoDate("2026-01-05") + SWITCH);
    // the forecast disappears, with a note saying why and how it returns
    expect(o.next).toMatchObject({ estimate: null, low: null, high: null });
    expect(o.text).toMatch(/^Sleep onset: the forecast was retired on \w{3} \d+ \w+, after four weeks running in which it did not beat the weekday median by 10%\. It returns after four passing weeks in a row\.$/);
    const fan = await core.forecasts.fan({ outcome: "sleep.onset" });
    expect(fan).toMatchObject({ status: "retired", reachDays: null, text: "No fan: the sleep onset forecast is retired." });
    // the first import's record still shows what was forecast while it was shown
    const records = await core.forecasts.records();
    expect(records[1]!.points.some((p) => p.outcome === "sleep.onset" && p.shown)).toBe(true);
    expect(records[0]!.points.filter((p) => p.outcome === "sleep.onset").every((p) => !p.shown)).toBe(true);
  });

  it("5. a personal response curve stops at the observed bedtime range, with an 80% band and a rug of the nights", async () => {
    const late = lateRuns(230, null);
    const [g] = world(late, [219]);
    const clock = { now: 0 };
    const core = await open(new MemoryFs(), clock);
    await importInto(core, g!, clock);
    // a fog rating at 9 in the morning on each of 120 days, worse after a late night (invented values; no clock change in this stretch)
    const day0 = parseIsoDate("2026-01-05");
    const lateSet = new Set(late);
    for (let d = 99; d <= 218; d++) {
      const at = dayStartUtc(ZONE, day0 + d) + 9 * 3600;
      await core.logs.add({ kind: "rating", key: "fog", value: (lateSet.has(d) ? 6 : 3) + (d % 3), refersTo: { start: at, end: at + 3600 }, lane: "app", recordedAt: at + 600 });
    }
    const from = isoDate(day0 + 99);
    const to = isoDate(day0 + 218);
    const r = await core.engine.run<ResponseCurveResult>("response_curve", { x: "sleep.onset", y: "log.fog", from, to }).done;
    const c = r.result;

    // the bedtimes it could use, read independently: well-recorded nights in the window (every day has a rating)
    const t = await core.query.days({ from, to, columns: ["sleep.onset", "cov.sleep"] });
    const onsets = t.columns["sleep.onset"]!.filter((v, i) => Number.isFinite(v) && t.columns["cov.sleep"]![i]! >= WELL_RECORDED);
    expect(onsets.length).toBeGreaterThanOrEqual(60);
    const min = Math.min(...onsets);
    const max = Math.max(...onsets);
    expect(c.range.min).toBeCloseTo(min, 2);
    expect(c.range.max).toBeCloseTo(max, 2);
    // the curve starts at the earliest bedtime seen, stops at the latest, and is drawn nowhere else
    expect(c.curve.length).toBeGreaterThan(2);
    expect(c.curve[0]!.x).toBe(c.range.min);
    expect(c.curve.at(-1)!.x).toBe(c.range.max);
    for (const p of c.curve) {
      expect(p.x).toBeGreaterThanOrEqual(c.range.min);
      expect(p.x).toBeLessThanOrEqual(c.range.max);
      expect(p.low).toBeLessThanOrEqual(p.y);
      expect(p.high).toBeGreaterThanOrEqual(p.y);
    }
    expect(c).toMatchObject({ x: "sleep.onset", y: "log.fog", level: 0.8, monotone: "none", maturity: "association" });
    // fog is worse after later bedtimes, and the curve says so
    expect(c.curve.at(-1)!.y - c.curve[0]!.y).toBeGreaterThan(1.5);
    // the rug: one mark per night used, at its bedtime to the nearest tenth of a minute
    expect(c.rug.reduce((s, m) => s + m.n, 0)).toBe(onsets.length);
    const marks = new Map<number, number>();
    for (const v of onsets) marks.set(Math.round(v * 10) / 10, (marks.get(Math.round(v * 10) / 10) ?? 0) + 1);
    expect(c.rug.length).toBe(marks.size);
    for (const m of c.rug) expect(marks.get(m.x), String(m.x)).toBe(m.n);
    // and the sentence says where it stops
    expect(r.summary).toMatch(/The curve covers sleep onset from \d{2}:\d{2} to \d{2}:\d{2}, where your days are, and stops there; its shaded band is an 80% range for a single day\.$/);
  });
});
