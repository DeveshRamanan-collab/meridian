import { describe, expect, it } from "vitest";
import { memorySource } from "@/ingest/zip";
import { decideStaged, discardStaged, importArchive, type ImportOptions } from "@/store/importer";
import { MemoryFs, type VaultFs } from "@/store/fs";
import { Vault } from "@/store/vault";
import { makeZip } from "../helpers/zip";
import { StoppingFs } from "../helpers/stopping-fs";
import { ENERGY, exportXml, HR, MASS, type RecSpec, SLEEP, STEPS, utc, WATCH, week, PHONE, type WorkoutSpec } from "../helpers/export";
import type { ImportProgress } from "@/contracts/types";

const enc = new TextEncoder();

function zipOf(xml: string, extra: { name: string; text: string }[] = []): Uint8Array {
  return makeZip(
    [
      { name: "apple_health_export/export.xml", data: enc.encode(xml) },
      ...extra.map((e) => ({ name: `apple_health_export/${e.name}`, data: enc.encode(e.text) })),
    ],
    { dataDescriptors: true },
  );
}

async function run(vault: Vault, bytes: Uint8Array, at: string, extra: Partial<ImportOptions> = {}) {
  return importArchive(vault, { source: memorySource(bytes), name: "export.zip", importedAt: utc(at), ...extra });
}

// Two months of history, exported on 1 Feb 2026, then a week later.
const history = week("2025-12-01T00:00:00Z", 62, 12);
const first = exportXml({ exportDate: utc("2026-02-01T00:00:00Z"), records: history, address: "aaa111" });
const newWeek = week("2026-02-01T00:00:00Z", 7, 12);

describe("first import", () => {
  it("publishes a snapshot with every record and moves HEAD", async () => {
    const fs = new MemoryFs();
    const vault = await Vault.open(fs);
    const phases: string[] = [];
    const r = await run(vault, zipOf(first, [{ name: "workout-routes/route_2026-01-03_6.30am.gpx", text: "<gpx/>" }]), "2026-02-01T10:00:00Z", {
      onProgress: (p: ImportProgress) => {
        if (phases[phases.length - 1] !== p.phase) phases.push(p.phase);
      },
    });
    expect(r.outcome).toBe("published");
    expect(r.recordsScanned).toBe(history.length);
    expect(r.changes.map((g) => g.cls)).toEqual(["new", "new", "new"]);
    expect(r.changes.reduce((s, g) => s + g.count, 0)).toBe(history.length);
    expect(await vault.head()).toBe(r.snapshot);
    const m = await vault.manifest(r.snapshot!);
    expect(m.recordCount).toBe(history.length);
    expect(m.person).toEqual({ birthYear: 1990, sex: null });
    expect(Object.keys(m.attachments)).toEqual(["workout-routes/route_2026-01-03_6.30am.gpx"]);
    expect(phases).toEqual(["digest", "unzip", "scan", "attachments", "diff", "stage", "publish", "done"]);
    expect(await fs.list("staging")).toEqual([]);
    expect((await vault.receipts()).map((x) => x.outcome)).toEqual(["published"]);
  });

  it("names records apart from workouts and activity summaries in the headline, so it agrees with records scanned", async () => {
    const vault = await Vault.open(new MemoryFs());
    const workouts = [3, 4].map((k) => ({ activity: "Running", start: utc("2026-01-01T07:00:00Z") + k * 86400, end: utc("2026-01-01T07:30:00Z") + k * 86400 }));
    const rings = [10, 11, 12].map((day) => `<ActivitySummary dateComponents="2026-01-${day}" activeEnergyBurned="400" activeEnergyBurnedGoal="500" activeEnergyBurnedUnit="kcal" appleExerciseTime="30" appleExerciseTimeGoal="30" appleStandHours="10" appleStandHoursGoal="12"/>`);
    const pressure = `<Correlation type="HKCorrelationTypeIdentifierBloodPressure" sourceName="${PHONE}" creationDate="2026-01-05 08:00:30 +1100" startDate="2026-01-05 08:00:00 +1100" endDate="2026-01-05 08:00:00 +1100"></Correlation>`;
    const xml = exportXml({ exportDate: utc("2026-02-01T00:00:00Z"), records: history, workouts, elements: [...rings, pressure] });
    const r = await run(vault, zipOf(xml), "2026-02-01T10:00:00Z");
    expect(r.recordsScanned).toBe(history.length);
    expect(r.headline).toBe(`First import: ${history.length.toLocaleString("en-AU")} records, 2 workouts, 3 daily activity summaries and 1 other entry.`);
    const later = exportXml({
      exportDate: utc("2026-02-08T00:00:00Z"),
      records: [...history, ...newWeek],
      workouts: [...workouts, { activity: "Walking", start: utc("2026-02-03T07:00:00Z"), end: utc("2026-02-03T07:40:00Z") }],
      elements: [...rings, pressure],
    });
    const r2 = await run(vault, zipOf(later), "2026-02-08T10:00:00Z");
    expect(r2.headline).toBe(`${newWeek.length} new records and 1 new workout.`);
  });

  it("notices an identical archive from its digest", async () => {
    const vault = await Vault.open(new MemoryFs());
    const bytes = zipOf(first);
    const a = await run(vault, bytes, "2026-02-01T10:00:00Z");
    const b = await run(vault, bytes, "2026-02-02T10:00:00Z");
    expect(b.outcome).toBe("identical");
    expect(b.snapshot).toBe(a.snapshot);
    expect(b.headline).toMatch(/identical/);
  });

  it("reads a bare export.xml as well as a zip", async () => {
    const vault = await Vault.open(new MemoryFs());
    const r = await run(vault, enc.encode(first), "2026-02-01T10:00:00Z");
    expect(r.outcome).toBe("published");
    expect(r.recordsScanned).toBe(history.length);
  });
});

describe("a weekly import", () => {
  async function seeded() {
    const fs = new MemoryFs();
    const vault = await Vault.open(fs, { packBytes: 64 << 10 });
    const r0 = await run(vault, zipOf(first), "2026-02-01T10:00:00Z");
    return { fs, vault, r0 };
  }

  it("reports new records and late additions, and reuses unchanged buckets", async () => {
    const { fs, vault, r0 } = await seeded();
    const late: RecSpec = { type: HR, unit: "count/min", start: utc("2025-12-10T03:00:00Z"), value: 77, creation: utc("2026-02-05T00:00:00Z") };
    // The device address changes between exports (NOTES.md E2) and must not look like a change.
    const xml = exportXml({ exportDate: utc("2026-02-08T09:00:00Z"), records: [...history, ...newWeek, late], address: "bbb222" });
    const before = fs.calls.bytesWritten;
    const r = await run(vault, zipOf(xml), "2026-02-08T10:00:00Z");
    expect(r.outcome).toBe("published");
    expect(r.previous).toBe(r0.snapshot);
    const byCls = Object.fromEntries(r.changes.map((g) => [`${g.cls}:${g.type}`, g.count]));
    expect(byCls).toEqual({
      [`new:${HR}`]: 7 * 12,
      [`new:${STEPS}`]: 7 * 6,
      [`new:${SLEEP}`]: 7,
      [`late_addition:${HR}`]: 1,
    });
    const m0 = await vault.manifest(r0.snapshot!);
    const m1 = await vault.manifest(r.snapshot!);
    // December buckets did not change except heart rate (the late record), so they are shared.
    expect(m1.buckets[`R|${STEPS}|2025-12`]).toEqual(m0.buckets[`R|${STEPS}|2025-12`]);
    expect(m1.buckets[`R|${HR}|2025-12`]!.digest).not.toBe(m0.buckets[`R|${HR}|2025-12`]!.digest);
    expect(m1.recordCount).toBe(history.length + newWeek.length + 1);
    expect(fs.calls.bytesWritten - before).toBeLessThan(40_000);
    expect(r.affectedDays?.count).toBeGreaterThan(7);
  });

  it("classifies a revised night as a revision and publishes it", async () => {
    const { vault } = await seeded();
    const revised = history.map((x) => (x.type === SLEEP && x.start === utc("2026-01-19T21:00:00Z") ? { ...x, value: "HKCategoryValueSleepAnalysisAsleepDeep" } : x));
    const r = await run(vault, zipOf(exportXml({ exportDate: utc("2026-02-08T09:00:00Z"), records: [...revised, ...newWeek] })), "2026-02-08T10:00:00Z");
    expect(r.outcome).toBe("published");
    const rev = r.changes.find((g) => g.cls === "revision")!;
    expect(rev.count).toBe(1);
    expect(rev.type).toBe(SLEEP);
    expect(rev.summary).toMatch(/sleep record from “Alex’s Example Watch” was revised \(20 Jan 2026\)/);
    expect(rev.ambiguous).toBe(false);
  });

  it("stages a snapshot with possible removals for review, then publishes the decision", async () => {
    const { vault, r0 } = await seeded();
    const removedDay = utc("2026-01-05T00:00:00Z");
    const without = history.filter((x) => !(x.type === STEPS && x.start >= removedDay && x.start < removedDay + 86400));
    const xml = exportXml({ exportDate: utc("2026-02-08T09:00:00Z"), records: [...without, ...newWeek] });
    const staged = await run(vault, zipOf(xml), "2026-02-08T10:00:00Z");
    expect(staged.outcome).toBe("staged_for_review");
    expect(staged.snapshot).toBeNull();
    expect(await vault.head()).toBe(r0.snapshot);
    const removal = staged.changes.find((g) => g.cls === "possible_removal")!;
    expect(removal.count).toBe(6);
    expect(removal.ambiguous).toBe(true);
    expect(removal.summary).toBe("Possible removal: 6 step records from “Alex’s Example Phone” (5 Jan 2026)");

    const published = await decideStaged(vault, staged.importId, [{ groupId: removal.id, decision: "keep_previous" }]);
    expect(published.outcome).toBe("published");
    expect(await vault.head()).toBe(published.snapshot);
    const m = await vault.manifest(published.snapshot!);
    // Keeping the previous version restores the six step records.
    expect(m.recordCount).toBe(history.length + newWeek.length);
    expect(m.buckets[`R|${STEPS}|2026-01`]!.digest).toBe((await vault.manifest(r0.snapshot!)).buckets[`R|${STEPS}|2026-01`]!.digest);
    expect(m.decisions).toEqual([{ groupId: removal.id, decision: "keep_previous" }]);
  });

  it("accepting a removal publishes the export as it is", async () => {
    const { vault } = await seeded();
    const without = history.filter((x) => !(x.type === STEPS && x.start < utc("2025-12-02T00:00:00Z")));
    const staged = await run(vault, zipOf(exportXml({ exportDate: utc("2026-02-08T09:00:00Z"), records: without })), "2026-02-08T10:00:00Z");
    expect(staged.outcome).toBe("staged_for_review");
    const g = staged.changes.find((x) => x.ambiguous)!;
    const published = await decideStaged(vault, staged.importId, [{ groupId: g.id, decision: "accept" }]);
    expect((await vault.manifest(published.snapshot!)).recordCount).toBe(without.length);
  });

  it("keeps an import staged for review when the step before publishing fails, and publishes it on the next try", async () => {
    const { fs, vault, r0 } = await seeded();
    const without = history.filter((x) => !(x.type === STEPS && x.start < utc("2025-12-02T00:00:00Z")));
    const staged = await run(vault, zipOf(exportXml({ exportDate: utc("2026-02-08T09:00:00Z"), records: without })), "2026-02-08T10:00:00Z");
    const g = staged.changes.find((x) => x.ambiguous)!;
    const packs = await fs.list("objects/packs");
    const failing = decideStaged(vault, staged.importId, [{ groupId: g.id, decision: "accept" }], {
      prepare: async () => {
        throw new Error("the day table could not be built");
      },
    });
    await expect(failing).rejects.toThrow("the day table could not be built");
    expect(await vault.head()).toBe(r0.snapshot);
    expect(await fs.list("objects/packs")).toEqual(packs);
    expect(await vault.stagedImports()).toEqual([staged.importId]);
    const thin: string[] = [];
    const published = await decideStaged(vault, staged.importId, [{ groupId: g.id, decision: "accept" }], {
      prepare: async ({ snapshot, receipt }) => {
        await vault.manifest(snapshot);
        receipt.thinCoverageDays = ["2026-02-03"];
        thin.push(snapshot);
      },
    });
    expect(published.outcome).toBe("published");
    expect(thin).toEqual([published.snapshot]);
    expect(published.thinCoverageDays).toEqual(["2026-02-03"]);
    expect(await vault.head()).toBe(published.snapshot);
  });

  it("can discard a staged import", async () => {
    const { fs, vault, r0 } = await seeded();
    const staged = await run(vault, zipOf(exportXml({ exportDate: utc("2026-02-08T09:00:00Z"), records: history.slice(10) })), "2026-02-08T10:00:00Z");
    expect(staged.outcome).toBe("staged_for_review");
    await discardStaged(vault, staged.importId);
    expect(await fs.list("staging")).toEqual([]);
    expect(await vault.head()).toBe(r0.snapshot);
  });

  it("reports a unit preference change as one group, not as revisions", async () => {
    const fs = new MemoryFs();
    const vault = await Vault.open(fs);
    const kcal = Array.from({ length: 40 }, (_, k): RecSpec => ({ type: ENERGY, unit: "kcal", source: WATCH, start: utc("2026-01-01T00:00:00Z") + k * 3600, end: utc("2026-01-01T00:00:00Z") + k * 3600 + 600, value: 10 + k }));
    const kj = kcal.map((x) => ({ ...x, unit: "kJ", value: +(Number(x.value) * 4.184).toFixed(3) }));
    await run(vault, zipOf(exportXml({ exportDate: utc("2026-02-01T09:00:00Z"), records: kcal })), "2026-02-01T10:00:00Z");
    const r = await run(vault, zipOf(exportXml({ exportDate: utc("2026-02-08T09:00:00Z"), records: kj })), "2026-02-08T10:00:00Z");
    expect(r.outcome).toBe("published");
    expect(r.changes.map((g) => [g.cls, g.count])).toEqual([["unit_change", 40]]);
    expect(r.changes[0]!.summary).toMatch(/changed unit from kcal to kJ: 40 records rewritten/);
  });

  it("reports workouts and activity rings whose energy unit changed as unit changes, and ignores route files renamed by the clock", async () => {
    const fs = new MemoryFs();
    const vault = await Vault.open(fs);
    const t0 = utc("2026-01-05T07:00:00Z");
    const kcal = (kj: number) => +(kj / 4.184).toFixed(3);
    // six workouts, then the same six in kcal; the first one's energy was also revised
    const workouts = (unit: "kJ" | "kcal", clock: string, revised = false) =>
      Array.from({ length: 6 }, (_, k): WorkoutSpec => {
        const kj = 1000 + 37.5 * k + (revised && k === 0 ? 300 : 0);
        return {
          activity: k % 2 ? "Running" : "Cycling",
          start: t0 + k * 86400,
          end: t0 + k * 86400 + 1800,
          children: [
            `<WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" sum="${unit === "kJ" ? kj : kcal(kj)}" unit="${unit}"/>`,
            `<WorkoutStatistics type="HKQuantityTypeIdentifierDistanceCycling" sum="12.5" unit="km"/>`,
            `<WorkoutRoute sourceName="${WATCH}"><FileReference path="/workout-routes/route_2026-01-${5 + k}_${clock}.gpx"/></WorkoutRoute>`,
          ],
        };
      });
    // rings for three days; the last day's exercise minutes also grew (a late sync)
    const rings = (unit: "kJ" | "kcal", lateSync = false) =>
      [10, 11, 12].map((day) => {
        const kj = 1500 + day;
        const v = (x: number) => (unit === "kJ" ? x : kcal(x));
        return `<ActivitySummary dateComponents="2026-01-${day}" activeEnergyBurned="${v(kj)}" activeEnergyBurnedGoal="${unit === "kJ" ? 2092 : 500}" activeEnergyBurnedUnit="${unit}" appleExerciseTime="${lateSync && day === 12 ? 45 : 30}" appleExerciseTimeGoal="30" appleStandHours="10" appleStandHoursGoal="12"/>`;
      });
    const first = exportXml({ exportDate: utc("2026-02-01T09:00:00Z"), offsetSec: 10 * 3600, records: [], workouts: workouts("kJ", "6.30pm"), elements: rings("kJ") });
    await run(vault, zipOf(first), "2026-02-01T10:00:00Z");
    // a summer export: every date is written an hour later, so every route file has a new name
    const second = exportXml({ exportDate: utc("2026-02-08T09:00:00Z"), offsetSec: 11 * 3600, records: [], workouts: workouts("kcal", "7.30pm", true), elements: rings("kcal", true) });
    const r = await run(vault, zipOf(second), "2026-02-08T10:00:00Z");
    expect(r.outcome).toBe("published");
    expect(r.changes.map((g) => [g.cls, g.type, g.count])).toEqual([
      ["revision", "ActivitySummary", 1],
      ["revision", "HKWorkoutActivityTypeCycling", 1],
      ["unit_change", "HKWorkoutActivityTypeRunning", 3],
      ["unit_change", "ActivitySummary", 2],
      ["unit_change", "HKWorkoutActivityTypeCycling", 2],
    ]);
    expect(r.changes.map((g) => g.summary)).toEqual([
      "1 activity summary record was revised (12 Jan 2026)",
      `1 cycling workout record from “${WATCH}” was revised (5 Jan 2026)`,
      "Running workout changed unit from kJ to kcal: 3 records rewritten, nothing else changed",
      "Activity summary changed unit from kJ to kcal: 2 records rewritten, nothing else changed",
      "Cycling workout changed unit from kJ to kcal: 2 records rewritten, nothing else changed",
    ]);
    // the same export on a winter clock again: only the route file names change, and that is no change
    const third = exportXml({ exportDate: utc("2026-02-15T09:00:00Z"), offsetSec: 10 * 3600, records: [], workouts: workouts("kcal", "6.30pm", true), elements: rings("kcal", true) });
    const r3 = await run(vault, zipOf(third), "2026-02-15T10:00:00Z");
    expect(r3.outcome).toBe("published");
    expect(r3.changes).toEqual([]);
  });

  it("keeps an older route file name listed after the export's clock renamed it", async () => {
    const fs = new MemoryFs();
    const vault = await Vault.open(fs);
    const w: WorkoutSpec = { activity: "Running", start: utc("2026-01-05T07:00:00Z"), end: utc("2026-01-05T07:30:00Z"), children: [] };
    const route = (clock: string) => ({ ...w, children: [`<WorkoutRoute sourceName="${WATCH}"><FileReference path="/workout-routes/route_2026-01-05_${clock}.gpx"/></WorkoutRoute>`] });
    const gpx = (clock: string) => [{ name: `workout-routes/route_2026-01-05_${clock}.gpx`, text: "<gpx/>" }];
    await run(vault, zipOf(exportXml({ exportDate: utc("2026-02-01T09:00:00Z"), offsetSec: 10 * 3600, records: [], workouts: [route("5.30pm")] }), gpx("5.30pm")), "2026-02-01T10:00:00Z");
    const r = await run(vault, zipOf(exportXml({ exportDate: utc("2026-02-08T09:00:00Z"), records: [], workouts: [route("6.30pm")] }), gpx("6.30pm")), "2026-02-08T10:00:00Z");
    expect(r.changes).toEqual([]);
    const m = (await vault.headManifest())!;
    expect(Object.keys(m.attachments).sort()).toEqual(["workout-routes/route_2026-01-05_5.30pm.gpx", "workout-routes/route_2026-01-05_6.30pm.gpx"]);
    expect(m.attachments["workout-routes/route_2026-01-05_5.30pm.gpx"]!.digest).toBe(m.attachments["workout-routes/route_2026-01-05_6.30pm.gpx"]!.digest);
  });

  it("reports a renamed device as one rename", async () => {
    const { vault } = await seeded();
    const renamed = history.map((x) => ((x.source ?? WATCH) === PHONE ? { ...x, source: "Alex’s New Phone Name" } : x));
    const r = await run(vault, zipOf(exportXml({ exportDate: utc("2026-02-08T09:00:00Z"), records: renamed })), "2026-02-08T10:00:00Z");
    expect(r.outcome).toBe("published");
    const g = r.changes.find((x) => x.cls === "source_rename")!;
    expect(g.count).toBe(62 * 6);
    expect(g.summary).toBe("“Alex’s Example Phone” was renamed “Alex’s New Phone Name”: 372 records now carry the new name, nothing else changed");
    expect(r.changes.filter((x) => x.cls !== "source_rename")).toEqual([]);
  });
});

describe("refusals and failures", () => {
  it("refuses a truncated export and leaves HEAD alone", async () => {
    const vault = await Vault.open(new MemoryFs());
    const r0 = await run(vault, zipOf(first), "2026-02-01T10:00:00Z");
    const xml = exportXml({ exportDate: utc("2026-02-08T09:00:00Z"), records: [...history, ...newWeek], truncate: true });
    const r = await run(vault, zipOf(xml.slice(0, xml.length - 200)), "2026-02-08T10:00:00Z");
    expect(r.outcome).toBe("refused_incomplete");
    expect(r.refusalReasons[0]).toMatch(/stops part-way/);
    expect(await vault.head()).toBe(r0.snapshot);
  });

  it("refuses an export older than HEAD", async () => {
    const vault = await Vault.open(new MemoryFs());
    await run(vault, zipOf(exportXml({ exportDate: utc("2026-02-08T09:00:00Z"), records: [...history, ...newWeek] })), "2026-02-08T10:00:00Z");
    const r = await run(vault, zipOf(first), "2026-02-09T10:00:00Z");
    expect(r.outcome).toBe("refused_incomplete");
    expect(r.refusalReasons[0]).toMatch(/older than the one you already have/);
  });

  it("refuses when a large type vanished entirely", async () => {
    const vault = await Vault.open(new MemoryFs());
    const many = week("2025-12-01T00:00:00Z", 62, 24);
    await run(vault, zipOf(exportXml({ exportDate: utc("2026-02-01T09:00:00Z"), records: many })), "2026-02-01T10:00:00Z");
    const r = await run(vault, zipOf(exportXml({ exportDate: utc("2026-02-08T09:00:00Z"), records: many.filter((x) => x.type !== HR) })), "2026-02-08T10:00:00Z");
    expect(r.outcome).toBe("refused_incomplete");
    expect(r.refusalReasons.join(" ")).toMatch(/All 1,488 records of one type/);
  });

  it("refuses a damaged zip", async () => {
    const vault = await Vault.open(new MemoryFs());
    const bytes = zipOf(first);
    bytes[200] = bytes[200]! ^ 0xff;
    bytes[201] = bytes[201]! ^ 0xff;
    const r = await run(vault, bytes, "2026-02-01T10:00:00Z");
    expect(r.outcome).toBe("refused_incomplete");
    expect(r.refusalReasons[0]).toMatch(/damaged/);
    expect(await vault.head()).toBeNull();
  });

  it("cancels cleanly", async () => {
    const fs = new MemoryFs();
    const vault = await Vault.open(fs);
    const signal = { aborted: false };
    const r = await run(vault, zipOf(first), "2026-02-01T10:00:00Z", {
      signal,
      onProgress: (p) => {
        if (p.phase === "scan") signal.aborted = true;
      },
    });
    expect(r.outcome).toBe("cancelled");
    expect(await vault.head()).toBeNull();
    expect(await fs.list("staging")).toEqual([]);
  });

  it("keeps the previous snapshot when the machine stops part-way through publishing", async () => {
    const mem = new MemoryFs();
    const vault0 = await Vault.open(mem);
    const r0 = await run(vault0, zipOf(first), "2026-02-01T10:00:00Z");
    // Fail the rename that would move HEAD: everything before it has happened.
    const failing: VaultFs = Object.create(mem);
    failing.rename = async (from: string, to: string) => {
      if (to === "HEAD") throw new Error("EIO: power lost");
      return mem.rename(from, to);
    };
    const vault = await Vault.open(failing);
    const r = await run(vault, zipOf(exportXml({ exportDate: utc("2026-02-08T09:00:00Z"), records: [...history, ...newWeek] })), "2026-02-08T10:00:00Z");
    expect(r.outcome).toBe("failed");
    const reopened = await Vault.open(mem);
    expect(await reopened.head()).toBe(r0.snapshot);
    expect((await reopened.headManifest())!.recordCount).toBe(history.length);
  });
});

describe("the steps before publishing", () => {
  it("runs derive and facts between staging and publishing, with the snapshot readable but not listed", async () => {
    const fs = new MemoryFs();
    const vault = await Vault.open(fs);
    const phases: string[] = [];
    let seen: { listed: number; head: string | null; records: number } | null = null;
    const r = await run(vault, zipOf(first), "2026-02-01T10:00:00Z", {
      onProgress: (p) => {
        if (phases[phases.length - 1] !== p.phase) phases.push(p.phase);
      },
      prepare: async ({ snapshot, receipt, step }) => {
        step("derive", "Rebuilding");
        const m = await vault.manifest(snapshot);
        const ref = Object.values(m.buckets)[0]!;
        await vault.readRecordBucket(ref);
        seen = { listed: (await vault.snapshots()).length, head: await vault.head(), records: m.recordCount };
        step("facts");
        receipt.thinCoverageDays = ["2026-01-31"];
      },
    });
    expect(r.outcome).toBe("published");
    expect(phases).toEqual(["digest", "unzip", "scan", "attachments", "diff", "stage", "derive", "facts", "publish", "done"]);
    expect(seen).toEqual({ listed: 0, head: null, records: history.length });
    expect(r.thinCoverageDays).toEqual(["2026-01-31"]);
    expect((await vault.receipts())[0]!.thinCoverageDays).toEqual(["2026-01-31"]);
    expect(await vault.head()).toBe(r.snapshot);
  });

  it("fails without moving HEAD or leaving packs behind when a step before publishing fails", async () => {
    const fs = new MemoryFs();
    const vault = await Vault.open(fs);
    const r0 = await run(vault, zipOf(first), "2026-02-01T10:00:00Z");
    const packs = await fs.list("objects/packs");
    let placed = "";
    const r = await run(vault, zipOf(exportXml({ exportDate: utc("2026-02-08T09:00:00Z"), records: [...history, ...newWeek] })), "2026-02-08T10:00:00Z", {
      prepare: async ({ snapshot, step }) => {
        step("derive");
        placed = snapshot;
        await vault.manifest(snapshot);
        throw new Error("the day table could not be built");
      },
    });
    expect(r.outcome).toBe("failed");
    expect(r.headline).toContain("the day table could not be built");
    expect(await vault.head()).toBe(r0.snapshot);
    expect(await fs.list("objects/packs")).toEqual(packs);
    expect(await fs.list("staging")).toEqual([]);
    expect((await vault.snapshots()).map((m) => m.id)).toEqual([r0.snapshot]);
    await expect(vault.manifest(placed)).rejects.toThrow();
    // the same export imports cleanly afterwards
    const again = await run(vault, zipOf(exportXml({ exportDate: utc("2026-02-08T09:00:00Z"), records: [...history, ...newWeek] })), "2026-02-08T10:05:00Z");
    expect(again.outcome).toBe("published");
    expect((await vault.headManifest())!.recordCount).toBe(history.length + newWeek.length);
  });

  it("cancels during the steps before publishing and keeps the previous snapshot", async () => {
    const fs = new MemoryFs();
    const vault = await Vault.open(fs);
    const r0 = await run(vault, zipOf(first), "2026-02-01T10:00:00Z");
    const signal = { aborted: false };
    const r = await run(vault, zipOf(exportXml({ exportDate: utc("2026-02-08T09:00:00Z"), records: [...history, ...newWeek] })), "2026-02-08T10:00:00Z", {
      signal,
      prepare: async ({ step, check }) => {
        step("derive");
        signal.aborted = true;
        check();
      },
    });
    expect(r.outcome).toBe("cancelled");
    expect(await vault.head()).toBe(r0.snapshot);
    expect(await fs.list("staging")).toEqual([]);
  });
});

describe("bucket keys", () => {
  it("puts body mass in its own buckets by UTC month", async () => {
    const vault = await Vault.open(new MemoryFs());
    // 31 Dec 23:30 in Sydney is still December in UTC... and 1 Jan 09:00 Sydney is 31 Dec UTC.
    const recs: RecSpec[] = [
      { type: MASS, unit: "kg", source: "Scale app", device: null, start: utc("2025-12-31T22:00:00Z"), value: 70.1 },
      { type: MASS, unit: "kg", source: "Scale app", device: null, start: utc("2026-01-01T01:00:00Z"), value: 70.3 },
    ];
    const r = await run(vault, zipOf(exportXml({ exportDate: utc("2026-02-01T09:00:00Z"), records: recs })), "2026-02-01T10:00:00Z");
    const m = await vault.manifest(r.snapshot!);
    expect(Object.keys(m.buckets).sort()).toEqual([`R|${MASS}|2025-12`, `R|${MASS}|2026-01`]);
  });
});

describe("recovery after the app stopped part-way (NOTES.md S29)", () => {
  async function staged() {
    const mem = new MemoryFs();
    const vault = await Vault.open(mem, { packBytes: 64 << 10 });
    const r0 = await run(vault, zipOf(first), "2026-02-01T10:00:00Z");
    const without = history.filter((x) => !(x.type === STEPS && x.start < utc("2025-12-02T00:00:00Z")));
    const s = await run(vault, zipOf(exportXml({ exportDate: utc("2026-02-08T09:00:00Z"), records: [...without, ...newWeek] })), "2026-02-08T10:00:00Z");
    expect(s.outcome).toBe("staged_for_review");
    const group = s.changes.find((x) => x.ambiguous)!;
    return { mem, r0, s, group, packs: await mem.list("objects/packs"), staging: await mem.list(`staging/${s.importId}/packs`) };
  }

  it("a review decision that fails before HEAD moves is taken back at once and can be decided again", async () => {
    const { mem, r0, s, group, packs } = await staged();
    const failing = new StoppingFs(mem, (op, path) => op === "writeFile" && path === "HEAD.tmp");
    const vault = await Vault.open(failing);
    await expect(decideStaged(vault, s.importId, [{ groupId: group.id, decision: "keep_previous" }])).rejects.toThrow(/EIO/);
    // (this file system stays stopped, as after a power cut; a refused write that leaves the
    // machine running is the same minus the restart)
    const again = await Vault.open(mem);
    expect(await again.recover()).toEqual(expect.arrayContaining([expect.stringMatching(/^snapshots\//)]));
    expect(await again.head()).toBe(r0.snapshot);
    expect((await again.snapshots()).map((m) => m.id)).toEqual([r0.snapshot]);
    expect(await mem.list("objects/packs")).toEqual(packs);
    expect(await again.stagedImports()).toEqual([s.importId]);
    const published = await decideStaged(again, s.importId, [{ groupId: group.id, decision: "keep_previous" }]);
    expect(published.outcome).toBe("published");
    expect((await again.snapshots()).map((m) => m.id)).toEqual([r0.snapshot, published.snapshot]);
    expect(await again.recover()).toEqual([]);
  });

  it("a review decision whose step before publishing threw is taken back in the same session", async () => {
    const { mem, r0, s, group, packs, staging } = await staged();
    const vault = await Vault.open(mem);
    const writes: string[] = [];
    const failing = decideStaged(vault, s.importId, [{ groupId: group.id, decision: "accept" }], {
      prepare: async ({ snapshot }) => {
        writes.push(snapshot);
        throw new Error("out of memory");
      },
    });
    await expect(failing).rejects.toThrow("out of memory");
    expect(writes.length).toBe(1);
    expect(await vault.head()).toBe(r0.snapshot);
    expect(await mem.list("objects/packs")).toEqual(packs);
    expect(await mem.list(`staging/${s.importId}/packs`)).toEqual(staging);
    expect(await vault.recover()).toEqual([]);
  });

  it("removes what an unfinished import left, and the staging folder of one that published", async () => {
    const { mem, r0, s, packs } = await staged();
    // an import that died after its packs moved into place (no manifest, no review file)
    await mem.writeFile("staging/i_20260209T100000Z_deadbeef/packs/i_20260209T100000Z_deadbeef_0000.pack", new Uint8Array(8));
    await mem.writeFile("objects/packs/i_20260209T100000Z_deadbeef_0001.pack", new Uint8Array(8));
    await mem.writeFile("derived/s_20260209T090000Z_deadbeef/abcd/days.bin", new Uint8Array(8));
    // and the staging folder of the published first import, left by a stop just after HEAD moved
    const m0 = await (await Vault.open(mem)).manifest(r0.snapshot!);
    await mem.writeFile(`staging/${m0.importId}/packs/leftover.pack`, new Uint8Array(8));
    const vault = await Vault.open(mem);
    expect((await vault.recover()).sort()).toEqual(
      [
        "derived/s_20260209T090000Z_deadbeef",
        "objects/packs/i_20260209T100000Z_deadbeef_0001.pack",
        "staging/i_20260209T100000Z_deadbeef",
        `staging/${m0.importId}`,
      ].sort(),
    );
    expect(await mem.list("objects/packs")).toEqual(packs);
    // the import waiting for review is kept as it was
    expect(await vault.stagedImports()).toEqual([s.importId]);
    expect(await vault.recover()).toEqual([]);
  });
});
