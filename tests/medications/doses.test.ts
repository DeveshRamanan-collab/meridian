import { describe, expect, it } from "vitest";
import type { LogEntry } from "@/contracts/types";
import { countDoses, doseDays, dosesSentence, type HealthDose, type MedicationVersion, type PairChoice } from "@/medications/doses";
import { localToUtc, parseIsoDate } from "@/util/tz";

const ZONE = "Australia/Sydney";
const t = (date: string, h: number, m: number) => {
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  return localToUtc(ZONE, y, mo, d, h, m);
};
const D = "2026-11-20";
const med = (id: string, extra: Partial<MedicationVersion> = {}): MedicationVersion => ({ id, version: 1, name: `Medicine ${id}`, createdAt: 0, since: "2026-11-01", recordedAt: 0, ...extra });
let seq = 0;
const entered = (medication: string, at: number, status: "taken" | "skipped" = "taken", extra: Partial<LogEntry> = {}): LogEntry => ({
  id: `log:${++seq}`,
  version: 1,
  kind: "dose",
  key: medication,
  value: null,
  recordedAt: at,
  refersTo: { start: at, end: at },
  lane: "app",
  dose: { status },
  ...extra,
});
const health = (ref: string, healthName: string, at: number, status: "taken" | "skipped" = "taken"): HealthDose => ({ ref, healthName, at, status });

describe("a dose recorded in Meridian and in Health counts once (NOTES Rx3)", () => {
  const meds = [med("med:1", { healthNames: ["Allergy Relief"] }), med("med:2")];

  it("pairs records of the same medicine within 90 minutes", () => {
    const e = entered("med:1", t(D, 8, 5));
    const out = countDoses([e], [health("h1", "allergy  relief", t(D, 7, 58))], meds);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: e.id, medication: "med:1", at: t(D, 8, 5), healthAt: t(D, 7, 58), status: "taken", sources: ["meridian", "health"], logId: e.id, healthRef: "h1", paired: "auto" });
    expect(out[0]!.conflict).toBeUndefined();
  });

  it("still counts a real second dose, and leaves records more than 90 minutes apart unpaired", () => {
    const out = countDoses([entered("med:1", t(D, 8, 0)), entered("med:1", t(D, 8, 40))], [health("h1", "Allergy Relief", t(D, 8, 35)), health("h2", "Allergy Relief", t(D, 12, 0))], meds);
    expect(out.map((d) => d.sources.join("+"))).toEqual(["meridian", "meridian+health", "health"]);
    // The closest pair wins: 8:40 with 8:35, not 8:00.
    expect(out[1]!.at).toBe(t(D, 8, 40));
  });

  it("pairs a disagreeing record, marks the conflict and shows it as taken", () => {
    const out = countDoses([entered("med:1", t(D, 8, 10), "skipped")], [health("h1", "Allergy Relief", t(D, 8, 15), "taken")], meds);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ status: "taken", conflict: true });
  });

  it("prefers a record that agrees over a closer one that disagrees", () => {
    const skipped = entered("med:1", t(D, 8, 14), "skipped");
    const taken = entered("med:1", t(D, 8, 50), "taken");
    const out = countDoses([skipped, taken], [health("h1", "Allergy Relief", t(D, 8, 15), "taken")], meds);
    expect(out.find((d) => d.healthRef === "h1")!.logId).toBe(taken.id);
    expect(out.find((d) => d.id === skipped.id)!.sources).toEqual(["meridian"]);
  });

  it("never pairs across medicines or with an unlinked Health name", () => {
    const out = countDoses([entered("med:2", t(D, 8, 0))], [health("h1", "Allergy Relief", t(D, 8, 0)), health("h2", "Vitamin D", t(D, 8, 0))], meds);
    expect(out).toHaveLength(3);
    expect(out.find((d) => d.healthRef === "h2")!.medication).toBeNull();
  });

  it("leaves out withdrawn entries", () => {
    const out = countDoses([entered("med:1", t(D, 8, 0), "taken", { withdrawn: true })], [], meds);
    expect(out).toEqual([]);
  });

  it("keeps a pair split by hand apart, and a pair made by hand together", () => {
    const e = entered("med:1", t(D, 8, 0));
    const h = health("h1", "Allergy Relief", t(D, 8, 5));
    const apart: PairChoice[] = [{ action: "unpair", logId: e.id, healthRef: "h1", recordedAt: 1 }];
    expect(countDoses([e], [h], meds, apart)).toHaveLength(2);
    // Far apart and under an unlinked name, but paired by hand.
    const far = health("h9", "Vitamin D", t(D, 14, 0));
    const hand = countDoses([e], [far], meds, [...apart, { action: "pair", logId: e.id, healthRef: "h9", recordedAt: 2 }]);
    expect(hand).toHaveLength(1);
    expect(hand[0]).toMatchObject({ paired: "hand", medication: "med:1", healthRef: "h9" });
  });

  it("gives the same answer however often it is counted (a re-import changes nothing)", () => {
    const es = [entered("med:1", t(D, 8, 0)), entered("med:1", t(D, 20, 0))];
    const hs = [health("h1", "Allergy Relief", t(D, 8, 3)), health("h2", "Allergy Relief", t(D, 20, 1))];
    expect(countDoses(es, hs, meds)).toEqual(countDoses(es, hs, meds));
    expect(countDoses(es, hs, meds)).toHaveLength(2);
  });
});

describe("scheduled slots day by day (NOTES Rx4)", () => {
  const twice = [med("med:1", { schedule: { times: ["08:00", "20:00"] } })];
  const day = parseIsoDate(D);

  it("fills slots with the nearest dose, taken before skipped, and counts the rest", () => {
    const doses = countDoses([entered("med:1", t(D, 8, 10)), entered("med:1", t(D, 20, 30), "skipped"), entered("med:1", t(D, 14, 0))], [], twice);
    const { days, totals } = doseDays([twice], doses, day, day + 1, ZONE, t("2026-11-21", 12, 0));
    expect(days[0]).toMatchObject({ date: D, scheduled: 2, taken: 1, skipped: 1, notLogged: 0, unscheduled: 1 });
    expect(days[0]!.slots.map((s) => `${s.time} ${s.status}`)).toEqual(["08:00 taken", "20:00 skipped"]);
    // The next day: the morning slot is past and empty; the evening one is still to come.
    expect(days[1]!.slots.map((s) => `${s.time} ${s.status}`)).toEqual(["08:00 not_logged", "20:00 upcoming"]);
    expect(totals).toEqual({ scheduled: 4, taken: 1, skipped: 1, notLogged: 1, upcoming: 1, unscheduled: 1 });
    expect(dosesSentence("Inhaler", 2, totals)).toBe("For Inhaler over these 2 days, 1 of 4 scheduled doses were recorded as taken, 1 skipped, 1 not logged and 1 still to come, plus 1 dose at other times.");
  });

  it("follows the schedule in force each day, weekdays, archiving and since", () => {
    const v1 = med("med:1", { schedule: { times: ["08:00"], weekdays: [1, 3, 5] }, since: "2026-11-16" });
    const v2 = { ...v1, version: 2, recordedAt: t("2026-11-19", 12, 0), archived: true as const };
    const { days } = doseDays([[v1, v2]], [], parseIsoDate("2026-11-15"), parseIsoDate("2026-11-21"), ZONE, t("2026-11-30", 0, 0));
    // 15 Nov is before `since`; Mon 16 and Wed 18 have a slot; archived from the 19th.
    expect(days.map((d) => d.scheduled)).toEqual([0, 1, 0, 1, 0, 0, 0]);
  });

  describe("a change during a day applies from that moment (NOTES Rx6)", () => {
    const times = (versions: MedicationVersion[], from: string, to: string) =>
      doseDays([versions], [], parseIsoDate(from), parseIsoDate(to), ZONE, t("2026-11-30", 0, 0)).days.map((d) => `${d.date}: ${d.slots.map((s) => s.time).join(" ")}`);
    const twice = med("med:1", { schedule: { times: ["08:00", "20:00"] }, since: "2026-11-01" });

    it("keeps no later time on the day a medicine is stopped, and resumes from the moment it is started again", () => {
      const stopped = { ...twice, version: 2, recordedAt: t(D, 14, 0), archived: true as const };
      const resumed = { ...twice, version: 3, recordedAt: t("2026-11-22", 9, 0) };
      expect(times([twice, stopped, resumed], "2026-11-19", "2026-11-23")).toEqual([
        "2026-11-19: 08:00 20:00",
        "2026-11-20: 08:00",
        "2026-11-21: ",
        "2026-11-22: 20:00",
        "2026-11-23: 08:00 20:00",
      ]);
    });

    it("gives the day of a new schedule the old times before it and the new times after", () => {
      const moved = { ...twice, version: 2, recordedAt: t(D, 12, 0), schedule: { times: ["09:00", "21:00"] } };
      expect(times([twice, moved], "2026-11-19", "2026-11-21")).toEqual(["2026-11-19: 08:00 20:00", "2026-11-20: 08:00 21:00", "2026-11-21: 09:00 21:00"]);
    });

    it("starts a medicine added during the day at the moment it was added, unless an earlier first day was given", () => {
      const added = med("med:1", { schedule: { times: ["08:00", "20:00"] }, since: D, createdAt: t(D, 14, 0), recordedAt: t(D, 14, 0) });
      expect(times([added], "2026-11-19", "2026-11-21")).toEqual(["2026-11-19: ", "2026-11-20: 20:00", "2026-11-21: 08:00 20:00"]);
      // This morning's dose, entered with the medicine, still fills this morning's time.
      const morning = doseDays([[added]], countDoses([entered("med:1", t(D, 8, 10))], [], [added]), parseIsoDate(D), parseIsoDate(D), ZONE, t(D, 14, 5));
      expect(morning.days[0]!.slots.map((s) => `${s.time} ${s.status}`)).toEqual(["08:00 taken", "20:00 upcoming"]);
      expect(morning.totals).toMatchObject({ scheduled: 2, taken: 1, upcoming: 1, notLogged: 0, unscheduled: 0 });
      const earlier = { ...added, since: "2026-11-19" };
      expect(times([earlier], "2026-11-18", "2026-11-20")).toEqual(["2026-11-18: ", "2026-11-19: 08:00 20:00", "2026-11-20: 08:00 20:00"]);
      // A first day moved earlier by a later edit holds for the whole history.
      const backdated = { ...added, version: 2, recordedAt: t("2026-11-21", 10, 0), since: "2026-11-19" };
      expect(times([added, backdated], "2026-11-18", "2026-11-20")).toEqual(["2026-11-18: ", "2026-11-19: 08:00 20:00", "2026-11-20: 08:00 20:00"]);
    });
  });

  it("puts a slot at the local time on the day clocks go forward", () => {
    const { days } = doseDays([[med("med:1", { schedule: { times: ["08:00"] }, since: "2026-09-01" })]], [], parseIsoDate("2026-10-04"), parseIsoDate("2026-10-04"), ZONE, t("2026-11-30", 0, 0));
    expect(days[0]!.slots[0]!.at).toBe(t("2026-10-04", 8, 0));
  });

  it("says plainly when nothing is scheduled", () => {
    expect(dosesSentence("Pain relief", 7, { scheduled: 0, taken: 0, skipped: 0, notLogged: 0, upcoming: 0, unscheduled: 3 })).toBe("No times were scheduled in these 7 days for Pain relief; 3 doses were recorded as taken.");
  });
});
