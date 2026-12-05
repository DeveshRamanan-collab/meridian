/**
 * The demo's medicines and doses (`contracts/medications.ts`), all invented: two scheduled
 * medicines (one twice a day), one taken as needed, one archived, a Health name not linked to
 * any of them, and doses entered here only, in Health only, in both (paired), in both but
 * disagreeing, skipped and not logged. Seeded from the world's seed, so the same every run.
 *
 * With `health: false` it is what Devesh will see (his export leaves the Health app's medication
 * log out, NOTES Rx5): the same medicines and days, every dose entered here, no Health names.
 * The random draws are the same either way, so both versions of a day line up.
 */
import type { MedicationsClient } from "../medications";
import type { UtcSeconds } from "../types";
import type { MemoryFs } from "../../store/fs";
import { medicationsService, PairStore } from "../../medications/service";
import { MedicationStore } from "../../medications/store";
import type { HealthDose } from "../../medications/doses";
import { isoDate, localDayOf, localToUtc, civilFromDays } from "../../util/tz";
import type { LogStore } from "./logs";
import type { World } from "./world";

const DAYS = 42;

export interface MockMedications {
  client: MedicationsClient;
}

export function mockMedications(o: { fs: MemoryFs; logs: LogStore; world: World; zone: () => string; now: () => UtcSeconds; seed: boolean; health?: boolean }): MockMedications {
  const viaHealth = o.health !== false;
  let seedClock: UtcSeconds | null = null;
  const health: HealthDose[] = [];
  let ready: Promise<{ meds: MedicationStore; pairs: PairStore }> | null = null;

  async function open(): Promise<{ meds: MedicationStore; pairs: PairStore }> {
    const meds = await MedicationStore.open(o.fs, () => seedClock ?? o.now(), o.zone);
    const pairs = await PairStore.open(o.fs);
    if (o.seed && !meds.list(true).length) await seed(meds);
    return { meds, pairs };
  }

  async function seed(meds: MedicationStore): Promise<void> {
    const zone = o.zone();
    const now = o.now();
    const today = localDayOf(zone, now);
    const first = today - DAYS;
    const at = (day: number, h: number, m: number) => {
      const c = civilFromDays(day);
      return localToUtc(zone, c.year, c.month, c.day, h, m);
    };
    const since = isoDate(first);
    seedClock = at(first, 9, 0);
    const allergy = await meds.add({ name: "Allergy tablet", strength: "10 mg", form: "tablet", schedule: { times: ["08:00"] }, ...(viaHealth ? { healthNames: ["Allergy Relief 10 mg"] } : {}), since });
    const inhaler = await meds.add({ name: "Preventer inhaler", strength: "100 µg per puff", form: "inhaler", schedule: { times: ["08:00", "20:00"] }, since });
    const relief = await meds.add({ name: "Pain relief", strength: "500 mg", form: "tablet", since });
    const drops = await meds.add({ name: "Eye drops", form: "drops", schedule: { times: ["21:00"] }, since });
    const archivedOn = today - 14;
    seedClock = at(archivedOn, 10, 0);
    await meds.setArchived(drops.id, true);
    seedClock = null;

    const enter = (medication: string, t: UtcSeconds, status: "taken" | "skipped", amount?: number, note?: string) => {
      if (t > now) return;
      o.logs.add({ kind: "dose", key: medication, value: amount ?? null, refersTo: { start: t, end: t }, lane: "app", dose: { status }, recordedAt: Math.min(now, t + 120), ...(note ? { note } : {}) });
    };
    let ref = 0;
    const fromHealth = (healthName: string, t: UtcSeconds, status: "taken" | "skipped", amount?: number, unit?: string) => {
      if (t > now) return;
      const h: HealthDose = { ref: `demo-${++ref}`, healthName, at: t, status };
      if (amount !== undefined) h.amount = amount;
      if (unit !== undefined) h.unit = unit;
      health.push(h);
    };

    for (let day = first; day <= today; day++) {
      const r = o.world.rng("medications", day);
      const k = day - first;
      // Allergy tablet, 08:00, linked to Health: mostly logged in both places (here only without Health).
      const p = r.next();
      const mine = at(day, 8, 2 + r.int(12));
      const theirs = at(day, 7, 58 + r.int(10));
      if (day === today - 3) {
        enter(allergy.id, mine, "skipped", undefined, "Thought I had run out");
        if (viaHealth) fromHealth("Allergy Relief 10 mg", theirs, "taken", 1, "tablet");
      } else if (p < 0.55) {
        enter(allergy.id, mine, "taken", 1);
        if (viaHealth) fromHealth("Allergy Relief 10 mg", theirs, "taken", 1, "tablet");
      } else if (p < 0.75) {
        if (viaHealth) fromHealth("Allergy Relief 10 mg", theirs, "taken", 1, "tablet");
        else enter(allergy.id, mine, "taken", 1);
      } else if (p < 0.9) enter(allergy.id, mine, "taken", 1);
      else if (p < 0.95) enter(allergy.id, mine, "skipped");
      // else: nothing logged that day

      // Preventer inhaler, 08:00 and 20:00, entered here only.
      for (const [h, m] of [[8, 5], [20, 10]] as const) {
        const q = r.next();
        const t = at(day, h, m + r.int(20));
        if (q < 0.85) enter(inhaler.id, t, "taken", 2, k % 9 === 4 && h === 20 ? "Before bed" : undefined);
        else if (q < 0.92) enter(inhaler.id, t, "skipped");
      }

      // Pain relief, as needed: a few afternoons.
      if (r.next() < 0.18) enter(relief.id, at(day, 13 + r.int(5), r.int(60)), "taken", 1 + r.int(2));

      // Eye drops at 21:00 until archived.
      if (day < archivedOn && r.next() < 0.9) enter(drops.id, at(day, 21, r.int(25)), "taken", 1);

      // Vitamin D in Health only, under a name not linked to any medicine here.
      if (r.next() < 0.8 && viaHealth) fromHealth("Vitamin D", at(day, 7, 30 + r.int(15)), "taken", 1, "capsule");
    }
  }

  const stores = () => (ready ??= open());
  const client = medicationsService({
    meds: async () => (await stores()).meds,
    pairs: async () => (await stores()).pairs,
    logs: async () => ({ list: (range, kinds) => o.logs.list(range, kinds), current: (id) => o.logs.current(id), add: (e) => o.logs.add(e) }),
    health: async () => {
      await stores();
      return health;
    },
    zone: o.zone,
    now: o.now,
  });
  return { client };
}
