import { describe, expect, it } from "vitest";
import { MemoryFs } from "@/store/fs";
import { LogStore } from "@/store/logs";
import { MedicationStore } from "@/medications/store";
import { medicationsService, PairStore } from "@/medications/service";
import type { HealthDose } from "@/medications/doses";
import { createMockMeridian } from "@/contracts/mock";
import { localToUtc } from "@/util/tz";

const ZONE = "Australia/Sydney";
const t = (d: number, h: number, m = 0) => localToUtc(ZONE, 2026, 11, d, h, m);

async function setup(health: HealthDose[] = [], fs = new MemoryFs()) {
  let now = t(20, 12);
  const clock = () => now;
  const logs = await LogStore.open(fs, clock);
  const meds = await MedicationStore.open(fs, clock, () => ZONE);
  const pairs = await PairStore.open(fs);
  const svc = medicationsService({ meds: async () => meds, pairs: async () => pairs, logs: async () => logs, health: async () => health, zone: () => ZONE, now: clock });
  return { svc, logs, fs, setNow: (x: number) => (now = x) };
}

describe("the medications service (NOTES Rx1, Rx2)", () => {
  it("checks a medicine and refuses a Health name another medicine has", async () => {
    const { svc } = await setup();
    await expect(svc.add({ name: " ", schedule: { times: ["08:00"] } })).rejects.toMatchObject({ code: "invalid_query" });
    await expect(svc.add({ name: "A", schedule: { times: ["8am"] } })).rejects.toMatchObject({ message: expect.stringContaining('"08:00"') });
    const a = await svc.add({ name: "Allergy tablet", strength: "10 mg", form: "tablet", schedule: { times: ["20:00", "08:00"] }, healthNames: ["Allergy Relief"] });
    expect(a).toMatchObject({ id: "med:1", version: 1, schedule: { times: ["08:00", "20:00"] }, since: "2026-11-20" });
    await expect(svc.add({ name: "Other", healthNames: ["allergy relief"] })).rejects.toMatchObject({ message: "Allergy tablet is already linked to that Health name." });
    const edited = await svc.edit(a.id, { strength: null, schedule: { times: ["09:00"] } });
    expect(edited.strength).toBeUndefined();
    expect((await svc.history(a.id)).map((m) => m.version)).toEqual([1, 2]);
    await svc.archive(a.id);
    expect(await svc.list()).toEqual([]);
    expect((await svc.list({ includeArchived: true }))[0]!.archived).toBe(true);
  });

  it("asks before a second dose within 30 minutes, refuses the future, and keeps doses out of the log's lists", async () => {
    const { svc, logs } = await setup();
    const m = await svc.add({ name: "Inhaler", form: "inhaler" });
    const first = await svc.addDose({ medication: m.id, at: t(20, 8, 0), status: "taken", amount: 2 });
    expect(first.entry).toMatchObject({ kind: "dose", key: m.id, value: 2, dose: { status: "taken" } });
    const again = await svc.addDose({ medication: m.id, at: t(20, 8, 20), status: "taken" });
    expect(again.entry).toBeNull();
    expect(again.near).toMatchObject({ logId: first.entry!.id });
    expect((await svc.addDose({ medication: m.id, at: t(20, 8, 20), status: "taken", allowNear: true })).entry).not.toBeNull();
    await expect(svc.addDose({ medication: m.id, at: t(20, 13), status: "taken" })).rejects.toMatchObject({ code: "invalid_query", detail: { reason: "future" } });
    const range = { start: t(20, 0), end: t(21, 0) };
    expect(logs.list(range)).toEqual([]);
    expect(logs.list(range, ["dose"])).toHaveLength(2);
    expect(await svc.doses({ range })).toHaveLength(2);
  });

  it("counts a dose once with Health, and keeps a hand split across reopening the vault", async () => {
    const hs: HealthDose[] = [{ ref: "r1", healthName: "Allergy Relief", at: t(20, 8, 3), status: "taken", amount: 1, unit: "tablet" }, { ref: "r2", healthName: "Vitamin D", at: t(20, 7, 30), status: "taken" }];
    const { svc, fs } = await setup(hs);
    const m = await svc.add({ name: "Allergy tablet", healthNames: ["Allergy Relief"], schedule: { times: ["08:00"] } });
    const { entry } = await svc.addDose({ medication: m.id, at: t(20, 8, 0), status: "taken" });
    const range = { start: t(20, 0), end: t(21, 0) };
    expect((await svc.doses({ range })).map((d) => d.sources.join("+"))).toEqual(["health", "meridian+health"]);
    expect(await svc.healthNames()).toEqual([
      { healthName: "Allergy Relief", doses: 1, first: "2026-11-20", last: "2026-11-20", linkedTo: m.id },
      { healthName: "Vitamin D", doses: 1, first: "2026-11-20", last: "2026-11-20", linkedTo: null },
    ]);
    const days = await svc.days({ from: "2026-11-20", to: "2026-11-20", medication: m.id });
    expect(days.totals).toMatchObject({ scheduled: 1, taken: 1, unscheduled: 0 });
    expect(days.summary).toBe("For Allergy tablet on this day, 1 of 1 scheduled dose was recorded as taken.");
    const split = await svc.unpair(entry!.id);
    expect(split.map((d) => d.sources.join("+")).sort()).toEqual(["health", "meridian"]);
    // A new session on the same vault keeps them apart.
    const again = await setup(hs, fs);
    expect((await again.svc.doses({ range })).filter((d) => d.medication === m.id)).toHaveLength(2);
    const rejoined = await again.svc.pair(entry!.id, "r1");
    expect(rejoined).toMatchObject({ paired: "hand", sources: ["meridian", "health"] });
  });
});

describe("the demo's medicines", () => {
  it("has every kind of dose and slot the screens show", async () => {
    const core = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    const meds = await core.medications.list({ includeArchived: true });
    expect(meds.map((m) => m.name)).toEqual(["Allergy tablet", "Pain relief", "Preventer inhaler", "Eye drops"]);
    const names = await core.medications.healthNames();
    expect(names.find((n) => n.healthName === "Vitamin D")!.linkedTo).toBeNull();
    const days = await core.medications.days({ from: "2026-11-01", to: "2026-11-30" });
    const statuses = new Set(days.days.flatMap((d) => d.slots.map((s) => s.status)));
    expect([...statuses].sort()).toEqual(["not_logged", "skipped", "taken", "upcoming"]);
    const doses = await core.medications.doses({ range: { start: localToUtc(ZONE, 2026, 11, 1, 0, 0), end: localToUtc(ZONE, 2026, 12, 1, 0, 0) } });
    const kinds = new Set(doses.map((d) => d.sources.join("+")));
    expect([...kinds].sort()).toEqual(["health", "meridian", "meridian+health"]);
    expect(doses.some((d) => d.conflict)).toBe(true);
    expect(doses.some((d) => d.medication === null)).toBe(true);
    // what Devesh sees: the same medicines and days, every dose entered in Meridian (NOTES Rx5)
    const manual = createMockMeridian({ latencyMs: 0, timeScale: 0, medicationsHealth: false });
    expect(await manual.medications.healthNames()).toEqual([]);
    expect((await manual.medications.list({ includeArchived: true })).map((m) => [m.name, m.healthNames ?? []])).toEqual(meds.map((m) => [m.name, []]));
    const own = await manual.medications.doses({ range: { start: localToUtc(ZONE, 2026, 11, 1, 0, 0), end: localToUtc(ZONE, 2026, 12, 1, 0, 0) } });
    expect(new Set(own.map((d) => d.sources.join("+")))).toEqual(new Set(["meridian"]));
    expect(own.some((d) => d.conflict || d.medication === null)).toBe(false);
    // a Health-only morning becomes an entered one, so the scheduled mornings fill the same way
    const manualDays = await manual.medications.days({ from: "2026-11-01", to: "2026-11-30" });
    expect(manualDays.totals.scheduled).toBe(days.totals.scheduled);
    expect(manualDays.totals.taken + manualDays.totals.skipped).toBe(days.totals.taken + days.totals.skipped);
    const empty = createMockMeridian({ latencyMs: 0, timeScale: 0, medications: false });
    expect(await empty.medications.list({ includeArchived: true })).toEqual([]);
    expect(await empty.medications.healthNames()).toEqual([]);
  });
});
