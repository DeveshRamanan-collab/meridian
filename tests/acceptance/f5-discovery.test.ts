/**
 * F5 acceptance, discovery half (PLAN.md section 30, F5): "every planted pattern in the synthetic
 * vault is found with correct uncertainty; the null dataset promotes nothing over 52 simulated
 * weeks". The experiments half is in f5-experiments.test.ts.
 *
 * The null world (the patterns world with every planted pattern off) is imported week by week for
 * a year, as the app does: every Monday morning the generator renders a full export up to then,
 * it is imported into one vault as a new snapshot and derived, the person's log up to that moment
 * becomes log columns, and the engine runs on that day table with the last complete day being the
 * day before the export (src/workers/core/engine.ts). Each week the broad search unfolds a
 * relationship map for every discovery metric. Nothing may be promoted to replicated in any week
 * (A49), and the deep-sleep map, where the patterns world plants its lag-2 link, may have no links
 * in any week (A10).
 *
 * The same year also shows that a week's snapshot gives exactly the maps that the last snapshot
 * gives when cut at that week, and that one import of the last export gives the same day table as
 * 52 imports. So the patterns world is imported once, at its 31st Monday, and walked through its
 * weeks by cutting that snapshot (NOTES N39). Each week the deep-sleep and HRV maps run: the
 * planted daylight → deep sleep link (lag 2) and alcohol → HRV link (the next night) must be found,
 * start exploratory, become replicated and stay replicated. On the last week every planted
 * pattern the data can show is found, and its interval contains the planted truth worked out on
 * the very days the estimate used, from the generator's own day model: the two links, short nights
 * and afternoon fog, the resting heart rate step, and the steps and walking heart rate reversal.
 * The recording-bias pattern (mood logged mostly on bad days) is left out: ratings that were never
 * logged leave no trace in the vault, so no statistic on it can recover the pattern (NOTES N40).
 *
 * Exports are rendered as plain XML: the archive format is covered by the F1 tests and only adds
 * time here. Synthetic data only.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { RelationshipEdge } from "@/contracts/engine";
import { DEFAULT_DERIVE_SETTINGS, deriveSnapshot } from "@/derive/derive";
import { sourceIdFor } from "@/derive/sources";
import { addLogColumns, frameFromDayTable, type DayFrame } from "@/engine/frame";
import type { ChangepointsResultWithIntervals } from "@/engine/methods/changepoints";
import { DISCOVERY_METRICS } from "@/engine/methods/relationships";
import { runEngine } from "@/engine/run";
import { MemoryFs } from "@/store/fs";
import { importArchive } from "@/store/importer";
import { Vault } from "@/store/vault";
import { isoDate, localDayOf, parseIsoDate, weekStartOf } from "@/util/tz";
import { preset, renderToBytes } from "../../tools/generate/index";
import type { SnapshotSpec } from "../../tools/generate/types";
import { World } from "../../tools/generate/world";

const ZONE = DEFAULT_DERIVE_SETTINGS.zone;

/** One export every Monday at 07:30, for `weeks` weeks from the world's first Monday. */
function mondays(weeks: number): SnapshotSpec[] {
  return Array.from({ length: weeks }, (_, i) => ({ label: `week ${i + 1}`, day: 7 * (i + 1), clock: "07:30:00" }));
}

interface Snapshot {
  frame: DayFrame;
  /** The last complete day: the day before the export. */
  lastDay: string;
}

/** Renders export `index` of `snapshots`, imports it into `vault` as a new snapshot, derives it and adds the log columns. */
async function importExport(vault: Vault, world: World, snapshots: SnapshotSpec[], index: number, ms: { generate: number; ingest: number }): Promise<Snapshot> {
  let t = performance.now();
  const { bytes, truth } = renderToBytes(world, snapshots, index, { format: "xml", files: false });
  ms.generate += performance.now() - t;
  t = performance.now();
  const receipt = await importArchive(vault, {
    source: { size: bytes.length, read: async (o: number, l: number) => bytes.subarray(o, Math.min(bytes.length, o + l)) },
    name: "export.xml",
    importedAt: truth.snapshot.exportDate + 600,
  });
  expect(receipt.outcome, snapshots[index].label).toBe("published");
  const derived = await deriveSnapshot(vault, receipt.snapshot!, { ...DEFAULT_DERIVE_SETTINGS, sourcePriority: truth.sourcePriority.map((n) => sourceIdFor(n)) });
  const frame = addLogColumns(
    frameFromDayTable(derived.days),
    truth.logs.map((l) => ({ at: l.time, kind: l.kind, key: l.name, value: l.value })),
    ZONE,
  );
  ms.ingest += performance.now() - t;
  return { frame, lastDay: isoDate(localDayOf(ZONE, truth.snapshot.exportDate) - 1) };
}

/** Columns whose values differ between two day tables on days up to `last`. */
function tableDifferences(a: DayFrame, b: DayFrame, last: string): string[] {
  const out: string[] = [];
  const to = parseIsoDate(last);
  for (const col of new Set([...Object.keys(a.columns), ...Object.keys(b.columns)])) {
    for (let day = Math.min(a.firstDay, b.firstDay); day <= to; day++) {
      const at = (f: DayFrame) => (f.columns[col] && day >= f.firstDay ? f.columns[col][day - f.firstDay] : NaN);
      const u = at(a);
      const v = at(b);
      if (!(Object.is(u, v) || (Number.isNaN(u) && (v === undefined || Number.isNaN(v))) || (Number.isNaN(v) && u === undefined))) {
        out.push(`${col} on ${isoDate(day)}: ${u} against ${v}`);
        break;
      }
    }
  }
  return out;
}

const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
const dayOf = (iso: string) => parseIsoDate(iso);

function inside(truth: number, iv: { low: number; high: number }, what: string): void {
  expect(iv.low <= truth && truth <= iv.high, `${what}: planted ${truth.toFixed(3)} outside [${iv.low}, ${iv.high}]`).toBe(true);
}

describe("F5 acceptance: the null world, imported every week for a year", () => {
  const WEEKS = 52;
  const promoted: string[] = [];
  const exploratory = new Map<string, number[]>();
  const deepLinks: string[] = [];
  const weekly: { lastDay: string; maps: Record<string, string> }[] = [];
  const cutMismatches: string[] = [];
  let tableMismatches: string[] = [];
  let mapsRun = 0;

  beforeAll(async () => {
    const world = new World(preset("null", 1).options);
    const snapshots = mondays(WEEKS);
    const vault = await Vault.open(new MemoryFs());
    const ms = { generate: 0, ingest: 0, engine: 0 };
    let last: Snapshot | null = null;
    for (let i = 0; i < WEEKS; i++) {
      last = await importExport(vault, world, snapshots, i, ms);
      const t = performance.now();
      const maps: Record<string, string> = {};
      for (const metric of DISCOVERY_METRICS) {
        if (!last.frame.columns[metric]) continue;
        const r = runEngine(last.frame, "relationship_map", { metric }, { lastDay: last.lastDay });
        maps[metric] = JSON.stringify([r.result, r.summary]);
        mapsRun++;
        for (const e of r.result.edges) {
          const key = `${metric}: ${e.key}`;
          if (e.status === "replicated") promoted.push(`week ${i + 1} ${key}: ${e.promotion}`);
          exploratory.set(key, [...(exploratory.get(key) ?? []), i + 1]);
          if (metric === "sleep.deep") deepLinks.push(`week ${i + 1} ${e.key}`);
        }
      }
      weekly.push({ lastDay: last.lastDay, maps });
      ms.engine += performance.now() - t;
      // let the test runner's messages through between weeks, or it times out reporting
      await new Promise((r) => setTimeout(r, 0));
    }

    // the last snapshot, cut at each earlier week, gives that week's maps
    for (const w of weekly) {
      for (const [metric, json] of Object.entries(w.maps)) {
        const r = runEngine(last!.frame, "relationship_map", { metric }, { lastDay: w.lastDay });
        if (JSON.stringify([r.result, r.summary]) !== json) cutMismatches.push(`${metric} to ${w.lastDay}`);
      }
    }
    // one import of the last export builds the same day table as 52 imports
    const fresh = await importExport(await Vault.open(new MemoryFs()), world, snapshots, WEEKS - 1, { generate: 0, ingest: 0 });
    tableMismatches = tableDifferences(fresh.frame, last!.frame, last!.lastDay);

    console.log(
      `null world: ${WEEKS} weekly imports, ${mapsRun} maps, ${promoted.length} promoted; ${exploratory.size} distinct exploratory links` +
        `${exploratory.size ? ` (${[...exploratory].map(([key, ks]) => `${key} in ${ks.length} weeks from week ${ks[0]}`).join("; ")})` : ""}; ` +
        `generate ${(ms.generate / 1000).toFixed(1)} s, import and derive ${(ms.ingest / 1000).toFixed(1)} s, engine ${(ms.engine / 1000).toFixed(1)} s`,
    );
  }, 900_000);

  it("runs the broad search on every one of the 52 weekly snapshots", () => {
    expect(weekly.length).toBe(WEEKS);
    expect(mapsRun).toBeGreaterThanOrEqual(WEEKS * 8);
    expect(weekly[WEEKS - 1].lastDay).toBe(isoDate(parseIsoDate(preset("null", 1).options.startDate!) + 7 * WEEKS - 1));
  });

  it("promotes nothing in any week (A49)", () => {
    expect(promoted).toEqual([]);
  });

  it("draws no deep-sleep links in any week (A10)", () => {
    expect(deepLinks).toEqual([]);
  });

  it("a week's snapshot gives the same maps as the last snapshot cut at that week", () => {
    expect(cutMismatches).toEqual([]);
  });

  it("one import of the last export gives the same day table as importing every week", () => {
    expect(tableMismatches).toEqual([]);
  });
});

describe("F5 acceptance: the patterns world, week by week", () => {
  const WEEKS = 31;
  const LAG2 = "daylight.min>sleep.deep@2";
  const ALCOHOL = "log.alcohol>hrv.night@1";
  const planted = preset("patterns", 1).options.patterns!;
  const history = new Map<string, ("none" | RelationshipEdge["status"])[]>([
    [LAG2, []],
    [ALCOHOL, []],
  ]);
  let world: World;
  let frame: DayFrame;
  let lastDay: string;

  beforeAll(async () => {
    world = new World(preset("patterns", 1).options);
    const ms = { generate: 0, ingest: 0 };
    ({ frame, lastDay } = await importExport(await Vault.open(new MemoryFs()), world, mondays(WEEKS), WEEKS - 1, ms));
    const t = performance.now();
    for (let k = 1; k <= WEEKS; k++) {
      const cut = isoDate(world.startDay + 7 * k - 1);
      for (const [metric, key] of [["sleep.deep", LAG2], ["hrv.night", ALCOHOL]]) {
        const e = runEngine(frame, "relationship_map", { metric }, { lastDay: cut }).result.edges.find((x) => x.key === key);
        history.get(key)!.push(e ? e.status : "none");
      }
    }
    console.log(
      `patterns world: ${[...history].map(([key, s]) => `${key} found in week ${s.findIndex((x) => x !== "none") + 1}, replicated from week ${s.indexOf("replicated") + 1}`).join("; ")}; ` +
        `generate ${(ms.generate / 1000).toFixed(1)} s, import and derive ${(ms.ingest / 1000).toFixed(1)} s, weekly maps ${((performance.now() - t) / 1000).toFixed(1)} s`,
    );
  }, 600_000);

  it("finds both planted links, first as exploratory, then replicated for good (A10, A49)", () => {
    expect(lastDay).toBe(isoDate(world.startDay + 7 * WEEKS - 1));
    for (const [key, s] of history) {
      const found = s.findIndex((x) => x !== "none");
      const rep = s.indexOf("replicated");
      expect(found, `${key}: ${s.join(" ")}`).toBeGreaterThanOrEqual(0);
      expect(s[found], `${key}: ${s.join(" ")}`).toBe("exploratory");
      // the first look needs 4 complete weeks after the week it was found
      expect(rep - found, `${key}: ${s.join(" ")}`).toBeGreaterThanOrEqual(4);
      expect(s.slice(rep).every((x) => x === "replicated"), `${key}: ${s.join(" ")}`).toBe(true);
    }
  });

  it("daylight → deep sleep two nights later: the matched-day difference covers the planted effect on those days", () => {
    const e = runEngine(frame, "relationship_map", { metric: "sleep.deep" }, { lastDay }).result.edges.find((x) => x.key === LAG2)!;
    expect(e.status).toBe("replicated");
    expect(e.holdout!.from > e.found.to).toBe(true);
    expect(e.low).toBeGreaterThan(0);
    // deep sleep moves by slope × the daylight z-score two days earlier (tools/generate/world.ts)
    const truth = mean(e.matched.pairs.map((p) => planted.lag2!.slope * (world.zDaylight(dayOf(p.treated) - 2) - world.zDaylight(dayOf(p.control) - 2))));
    expect(truth).toBeGreaterThan(0);
    inside(truth, e.matched.difference, "lag-2 difference");
  });

  it("alcohol → night HRV: the map's link and matched days both cover the planted effect", () => {
    const effect = planted.alcoholHrv!.effect;
    const truthOn = (pairs: { treated: string; control: string }[]) =>
      mean(pairs.map((p) => effect * (Number(world.alcohol(dayOf(p.treated) - 1)) - Number(world.alcohol(dayOf(p.control) - 1)))));
    const e = runEngine(frame, "relationship_map", { metric: "hrv.night" }, { lastDay }).result.edges.find((x) => x.key === ALCOHOL)!;
    expect(e.status).toBe("replicated");
    inside(truthOn(e.matched.pairs), e.matched.difference, "map alcohol difference");
    const m = runEngine(frame, "matched_days", { exposure: "alcohol", outcome: "hrv.night" }, { lastDay }).result;
    expect(m.pairs.length).toBeGreaterThanOrEqual(20);
    expect(truthOn(m.pairs)).toBeCloseTo(effect, 9);
    inside(effect, m.effect, "matched_days alcohol effect");
  });

  it("short nights → afternoon fog: matched days cover the planted rise on those days", () => {
    const fog = planted.fog!;
    // the 3 pm rating is 5 to 7 (mean 6) with probability pShort after under six hours in bed, pLong otherwise; else 1 to 3 (mean 2)
    const expected = (d: number) => {
      const n = world.night(d);
      const hours = n ? (n.wake - n.bed) / 3600 : 8;
      return 2 + 4 * (hours < 6 ? fog.pShort : fog.pLong);
    };
    const m = runEngine(frame, "matched_days", { exposure: "short_sleep", outcome: "log.fog" }, { lastDay }).result;
    expect(m.pairs.length).toBeGreaterThanOrEqual(10);
    const truth = mean(m.pairs.map((p) => expected(dayOf(p.treated)) - expected(dayOf(p.control))));
    expect(truth).toBeGreaterThan(1);
    inside(truth, m.effect, "fog effect");
    expect(m.effect.low).toBeGreaterThan(0);
  });

  it("the resting heart rate step: the true first day is inside its interval, and the size is right", () => {
    const change = planted.rhrChange!;
    const trueDate = isoDate(world.startDay + change.day);
    const r = runEngine(frame, "changepoints", { metric: "hr.resting", from: isoDate(frame.firstDay) }, { lastDay }).result as ChangepointsResultWithIntervals;
    const near = r.changepoints.filter((c) => Math.abs(dayOf(c.date) - dayOf(trueDate)) <= 14);
    expect(near.length, JSON.stringify(r.changepoints)).toBe(1);
    expect(near[0].probability).toBeGreaterThanOrEqual(0.9);
    expect(near[0].interval.from <= trueDate && trueDate <= near[0].interval.to, `${trueDate} in ${JSON.stringify(near[0].interval)}`).toBe(true);
    expect(Math.abs(near[0].delta - change.delta)).toBeLessThanOrEqual(1.5);
  });

  it("steps and walking heart rate: the within-week slope covers the planted one on the recorded days, and the between-week slope goes the other way", () => {
    const rev = planted.reversal!;
    const r = runEngine(frame, "within_between", { x: "steps", y: "hr.walking", from: isoDate(frame.firstDay) }, { lastDay }).result;
    // The planted walking heart rate follows the generator's step target, but the method can only
    // see the steps the phone and watch recorded, which scatter around that target; regressing on
    // the recorded steps dilutes the slope (NOTES.md N40). So the truth on these days is the
    // within-week slope of the planted heart rate, without its day-to-day noise, on the recorded
    // steps, over the weeks the method uses (at least 3 days with both values).
    const xs = frame.columns["steps"]!;
    const ys = frame.columns["hr.walking"]!;
    const byWeek = new Map<number, { x: number[]; h: number[] }>();
    for (let day = frame.firstDay; day <= dayOf(lastDay); day++) {
      const x = xs[day - frame.firstDay]!;
      if (!Number.isFinite(x) || !Number.isFinite(ys[day - frame.firstDay]!)) continue;
      const l = world.lat(day);
      const h = (Math.floor(l.rel / rev.periodDays) % 2 === 1 ? rev.betweenHr : 0) + (rev.withinSlope * (l.stepsTarget - l.stepsMean)) / 1000;
      const w = weekStartOf(day);
      const e = byWeek.get(w) ?? { x: [], h: [] };
      e.x.push(x);
      e.h.push(h);
      byWeek.set(w, e);
    }
    let sxh = 0;
    let sxx = 0;
    for (const e of byWeek.values()) {
      if (e.x.length < 3) continue;
      const mx = mean(e.x);
      const mh = mean(e.h);
      e.x.forEach((x, i) => {
        sxh += (x - mx) * (e.h[i]! - mh);
        sxx += (x - mx) * (x - mx);
      });
    }
    const truth = sxh / sxx;
    expect(truth).toBeLessThan(0);
    expect(truth).toBeGreaterThan(rev.withinSlope / 1000);
    inside(truth, r.within, "within-week slope per recorded step");
    expect(r.within.high).toBeLessThan(0);
    expect(r.between.low).toBeGreaterThan(0);
  });
});
