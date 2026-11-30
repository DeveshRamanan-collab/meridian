import { beforeAll, describe, expect, it } from "vitest";
import { cacheDir, decodeBundle, encodeBundle, loadMetricDetail, pruneDerivedCaches, readDerivedCache, writeDerivedCache } from "@/derive/cache";
import { DEFAULT_DERIVE_SETTINGS, deriveSnapshot, metricInfo, metricSourceDays, type Derived } from "@/derive/derive";
import { evidenceInputFromDerived } from "@/evidence/fromDerived";
import * as query from "@/derive/query";
import { MemoryFs } from "@/store/fs";
import { importArchive } from "@/store/importer";
import { Vault } from "@/store/vault";
import { generate } from "../../tools/generate/index";

describe("bundle encoding", () => {
  it("round-trips typed arrays and JSON with NaN and infinities", () => {
    const meta = { a: NaN, b: [Infinity, -Infinity, 1.5], c: "NaN", d: { $n: "x", other: 1 } };
    const bytes = encodeBundle(meta, { f: Float64Array.of(1, NaN, 3), u: Uint16Array.of(7, 8, 9), b: Uint8Array.of(1) });
    const { meta: back, arrays } = decodeBundle(bytes);
    expect(back).toEqual(meta);
    expect(Array.from(arrays.get("f")!)).toEqual([1, NaN, 3]);
    expect(Array.from(arrays.get("u")!)).toEqual([7, 8, 9]);
    // A file read into a buffer at an odd offset is copied once, not misread.
    const shifted = new Uint8Array(bytes.length + 3);
    shifted.set(bytes, 3);
    expect(Array.from(decodeBundle(shifted.subarray(3)).arrays.get("f")!)).toEqual([1, NaN, 3]);
  });

  it("refuses a file that is not a cache file or is cut short", () => {
    expect(() => decodeBundle(Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8))).toThrow(/Not a Meridian/);
    const bytes = encodeBundle({}, { f: new Float64Array(100) });
    expect(() => decodeBundle(bytes.subarray(0, bytes.length - 8))).toThrow(/cut short/);
  });
});

describe("derived cache in the vault", () => {
  const settings = DEFAULT_DERIVE_SETTINGS;
  let fresh: Derived;
  let fs: MemoryFs;
  let written: { files: number; bytes: number };

  beforeAll(async () => {
    const { bytes } = generate("fortnight", 0, { format: "zip" });
    fs = new MemoryFs();
    const vault = await Vault.open(fs);
    const receipt = await importArchive(vault, {
      source: { size: bytes.length, read: async (o: number, l: number) => bytes.subarray(o, Math.min(bytes.length, o + l)) },
      name: "export.zip",
      importedAt: 1_800_000_000,
    });
    fresh = await deriveSnapshot(vault, receipt.snapshot!, settings);
    written = await writeDerivedCache(fs, fresh);
  });

  it("writes one file per metric and a core file, and misses after a settings change", async () => {
    expect(written.files).toBe(fresh.metrics.size + 1);
    expect(await fs.exists(`${cacheDir(fresh.snapshot, settings)}/core.bin`)).toBe(true);
    expect(await readDerivedCache(fs, fresh.snapshot, { ...settings, firstWeekday: 1 })).toBeNull();
    expect(cacheDir(fresh.snapshot, settings)).not.toBe(cacheDir(fresh.snapshot, { ...settings, followTravel: false }));
  });

  it("opens with the day table, nights, workouts and sources exactly as derived", async () => {
    const c = (await readDerivedCache(fs, fresh.snapshot, settings))!;
    expect(c.days.dates).toEqual(fresh.days.dates);
    expect(c.days.info).toEqual(fresh.days.info);
    for (const id of Object.keys(fresh.days.columns)) expect(c.days.columns[id], id).toEqual(fresh.days.columns[id]);
    expect(c.sleep).toEqual(fresh.sleep);
    expect(c.workouts).toEqual(fresh.workouts);
    expect(c.sources.infos()).toEqual(fresh.sources.infos());
    expect(c.zones).toEqual(fresh.zones);
    expect(c.clock.segments).toEqual(fresh.clock.segments);
  });

  it("lists every metric with its first and last sample and its sources before any detail is read", async () => {
    const c = (await readDerivedCache(fs, fresh.snapshot, settings))!;
    for (const id of fresh.metrics.keys()) {
      expect(c.metrics.get(id)!.partial, id).toBeTruthy();
      expect(metricInfo(c, id), id).toEqual(metricInfo(fresh, id));
    }
    expect(metricInfo(c, "steps")!.first).not.toBeNull();
    expect(metricInfo(c, "steps")!.sources.length).toBeGreaterThan(0);
    await loadMetricDetail(fs, c, ["steps"]);
    expect(metricInfo(c, "steps")).toEqual(metricInfo(fresh, "steps"));
  });

  it("keeps each metric's per-day source counts, so receipts read from the cache name their sources", async () => {
    const c = (await readDerivedCache(fs, fresh.snapshot, settings))!;
    for (const [id, m] of fresh.metrics) expect(metricSourceDays(c, c.metrics.get(id)!), id).toEqual(metricSourceDays(fresh, m));
    const days = [...new Set(metricSourceDays(fresh, fresh.metrics.get("steps")!).day)];
    expect(days.length).toBeGreaterThan(5);
    const opts = { snapshot: fresh.snapshot, zone: settings.zone, end: 1_800_000_000, importerVersion: "test", baselineDays: 28, logs: [] };
    const want = evidenceInputFromDerived(fresh, opts);
    const got = evidenceInputFromDerived(c, opts);
    for (const col of ["steps", "hr.resting", "sleep.asleep"]) expect(got.sourcesFor(col, days), col).toEqual(want.sourcesFor(col, days));
    expect(got.sourcesFor("steps", days).length).toBeGreaterThan(0);
  });

  it("answers day-level queries at once and asks for detail before finer ones", async () => {
    const c = (await readDerivedCache(fs, fresh.snapshot, settings))!;
    const last = fresh.days.dates.at(-1)!;
    const first = fresh.days.dates[0]!;
    const range = { start: c.clock.dayStart(Date.parse(first) / 86400000), end: c.clock.dayStart(Date.parse(last) / 86400000 + 1) };
    expect(query.series(c, { metric: "steps", range, step: 86400 })).toEqual(query.series(fresh, { metric: "steps", range, step: 86400 }));
    expect(query.sleepSessions(c, { from: first, to: last })).toEqual(query.sleepSessions(fresh, { from: first, to: last }));
    expect(() => query.raw(c, { metric: "hr", range })).toThrow(expect.objectContaining({ code: "not_loaded" }));
    expect(query.detailNeeded("series", { metric: "hr", range, step: 3600 })).toEqual(["hr"]);
    expect(query.detailNeeded("series", { metric: "hr", range, step: 86400 })).toEqual([]);
  });

  it("gives every query the same answer as a fresh derive once detail is loaded", async () => {
    const c = (await readDerivedCache(fs, fresh.snapshot, settings))!;
    const date = fresh.days.dates[5]!;
    const day = Date.parse(date) / 86400000;
    const range = { start: c.clock.dayStart(day), end: c.clock.dayStart(day + 1) };
    const calls: [string, Record<string, unknown>, (d: Derived) => unknown][] = [
      ["series", { metric: "hr", range, step: 300 }, (d) => query.series(d, { metric: "hr", range, step: 300 })],
      ["series", { metric: "steps", range, step: 60 }, (d) => query.series(d, { metric: "steps", range, step: 60 })],
      ["raw", { metric: "hr", range }, (d) => query.raw(d, { metric: "hr", range })],
      ["coverage", { metric: "steps" }, (d) => query.coverage(d, { metric: "steps", from: date, to: date, bySource: true })],
      ["resolution", { metric: "steps" }, (d) => query.resolution(d, { metric: "steps", date })],
      ["resolution", { metric: "hr" }, (d) => query.resolution(d, { metric: "hr", date })],
      ["events", { range }, (d) => query.events(d, { range })],
      ["workout", {}, (d) => query.workout(d, d.workouts[0]!.id)],
      ["night", {}, (d) => query.night(d, date)],
    ];
    for (const [call, q, run] of calls) {
      await loadMetricDetail(fs, c, query.detailNeeded(call, q));
      expect(run(c), call).toEqual(run(fresh));
    }
    expect(c.metrics.get("hr")!.partial).toBeUndefined();
    expect(c.metrics.get("weight")?.partial ?? c.metrics.get("energy.basal")!.partial).toBeDefined();
  });

  it("drops outdated caches but never anything outside derived/", async () => {
    const other = { ...settings, firstWeekday: 1 };
    await writeDerivedCache(fs, { ...fresh, settings: other });
    await fs.writeFile("derived/s_old/abcd1234/core.bin", Uint8Array.of(1));
    const removed = await pruneDerivedCaches(fs, [{ snapshot: fresh.snapshot, settings }]);
    expect(removed.sort()).toEqual([cacheDir(fresh.snapshot, other), "derived/s_old"].sort());
    expect(await readDerivedCache(fs, fresh.snapshot, settings)).not.toBeNull();
    await expect(fs.remove("snapshots")).rejects.toThrow(/EPERM/);
    await expect(fs.remove("objects/packs")).rejects.toThrow(/EPERM/);
  });
});
