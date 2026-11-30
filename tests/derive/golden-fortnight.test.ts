/**
 * Golden check of import and derive against the generator's planted truth (PLAN.md 28.1).
 *
 * The `fortnight` preset plants the end of daylight saving, a trip to Auckland, late nights, a
 * nap after midnight and a night without the watch. The export goes through the real importer
 * into a vault, then derive; every daily total must match the truth the generator computed
 * independently.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_DERIVE_SETTINGS, deriveSnapshot, type Derived } from "@/derive/derive";
import { sourceIdFor } from "@/derive/sources";
import { MemoryFs } from "@/store/fs";
import { importArchive } from "@/store/importer";
import { Vault } from "@/store/vault";
import { generate } from "../../tools/generate/index";

const { bytes, truth } = generate("fortnight", 0, { format: "zip" });
const KJ_PER_KCAL = 4.184;

let d: Derived;
let records = 0;

beforeAll(async () => {
  const vault = await Vault.open(new MemoryFs());
  const receipt = await importArchive(vault, {
    source: { size: bytes.length, read: async (o: number, l: number) => bytes.subarray(o, Math.min(bytes.length, o + l)) },
    name: "export.zip",
    importedAt: 1_800_000_000,
  });
  records = receipt.recordsScanned;
  d = await deriveSnapshot(vault, receipt.snapshot!, {
    ...DEFAULT_DERIVE_SETTINGS,
    sourcePriority: truth.sourcePriority.map((n) => sourceIdFor(n)),
  });
});

function cell(id: string, date: string): number {
  const r = d.days.dates.indexOf(date);
  expect(r, `row for ${date}`).toBeGreaterThanOrEqual(0);
  return d.days.columns[id]![r]!;
}

describe("fortnight preset through import and derive", () => {
  it("imports every record", () => {
    expect(records).toBeGreaterThan(30_000);
    expect(truth.snapshot.units.energy).toBe("kJ");
  });

  it("matches resolved daily totals of every cumulative type, including the 25-hour day", () => {
    expect(truth.days.some((t) => t.hours === 25)).toBe(true);
    for (const t of truth.days) {
      expect(cell("steps", t.date), `steps ${t.date}`).toBeCloseTo(t.steps.resolved, 6);
      expect(cell("distance", t.date) / 1000, `distance ${t.date}`).toBeCloseTo(t.distance.resolved, 6);
      expect(cell("energy.active", t.date), `active energy ${t.date}`).toBeCloseTo(t.activeEnergy.resolved / KJ_PER_KCAL, 6);
      expect(cell("exercise.min", t.date), `exercise ${t.date}`).toBeCloseTo(t.exerciseMinutes.resolved, 6);
      expect(cell("stand.hours", t.date), `stand hours ${t.date}`).toBe(t.standHours);
    }
  });

  it("builds each night, at home and in Auckland, with the asleep time the truth planted", () => {
    expect(truth.days.some((t) => t.zone === "Pacific/Auckland")).toBe(true);
    for (const t of truth.days) {
      if (!t.sleep) continue;
      // Under NOTES.md D3 a short sleep after midnight, before the main sleep, is split sleep
      // and counts toward the night; the truth lists it as a nap marked `afterMidnight`.
      const split = t.naps.filter((n) => n.afterMidnight).reduce((s, n) => s + n.asleepSeconds, 0);
      expect(cell("sleep.asleep", t.date), `asleep ${t.date}`).toBeCloseTo((t.sleep.asleepSeconds + split) / 60, 6);
      const naps = t.naps.filter((n) => !n.afterMidnight);
      expect(cell("sleep.naps", t.date) || 0, `naps ${t.date}`).toBe(naps.length);
    }
  });

  it("matches the median overnight HRV and breathing rate", () => {
    for (const t of truth.days) {
      if (t.hrvNightMedian === null) expect(Number.isNaN(cell("hrv.night", t.date)), `no HRV ${t.date}`).toBe(true);
      else expect(cell("hrv.night", t.date), `HRV ${t.date}`).toBeCloseTo(t.hrvNightMedian, 6);
      if (t.respiratoryRateNight === null) expect(Number.isNaN(cell("resp.night", t.date)), `no breathing rate ${t.date}`).toBe(true);
      else expect(cell("resp.night", t.date), `breathing rate ${t.date}`).toBeCloseTo(t.respiratoryRateNight, 6);
    }
  });

  it("files resting and walking heart rate on the day they describe, including days abroad", () => {
    for (const t of truth.days) {
      if (t.restingHeartRate === null) expect(Number.isNaN(cell("hr.resting", t.date)), `no resting HR ${t.date}`).toBe(true);
      else expect(cell("hr.resting", t.date), `resting HR ${t.date}`).toBe(t.restingHeartRate);
      if (t.walkingHeartRate === null) expect(Number.isNaN(cell("hr.walking", t.date)), `no walking HR ${t.date}`).toBe(true);
      else expect(cell("hr.walking", t.date), `walking HR ${t.date}`).toBe(t.walkingHeartRate);
    }
  });

  it("merges the same workout recorded by two apps into one", () => {
    for (const t of truth.days) {
      const distinct = new Set(t.workouts.map((w) => Math.round(w.start / 600))).size;
      expect(cell("workout.count", t.date) || 0, `workouts ${t.date}`).toBe(distinct);
    }
  });

  it("counts no workout as 0 on a day the devices recorded, and leaves unrecorded days empty (D10)", () => {
    let zeros = 0;
    for (const t of truth.days) {
      const recorded = cell("cov.heart", t.date) > 0 || cell("cov.activity", t.date) > 0;
      const count = cell("workout.count", t.date);
      if (recorded) expect(count, `workouts ${t.date}`).toBeGreaterThanOrEqual(0);
      else expect(Number.isNaN(count), `no data ${t.date}`).toBe(true);
      if (recorded && t.workouts.length === 0) {
        expect(count, `no workout on ${t.date}`).toBe(0);
        expect(cell("workout.min", t.date), `no workout minutes on ${t.date}`).toBe(0);
        zeros += 1;
      }
    }
    expect(zeros).toBeGreaterThan(0);
  });
});
