/**
 * The Medications screen (src/app/views/meds), under Node: the rules that turn the core's
 * medicines, doses and day-by-day counts into the words and marks the screen draws, the two
 * forms, and the actions on the mock core (a dose logged by hand, changed, removed; a medicine
 * added, changed, archived).
 *
 * Doses are logged by hand: Apple Health's export carries no medication log. The mock without
 * Health doses (`medicationsHealth: false`) is what the screen is built for; the mock with them
 * checks that a dose with a record in Apple Health is still read and marked.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { IsoDate, LogEntry, MeridianCore } from "@/contracts";
import { SLOT_MINUTES, type DoseCounts, type Medication } from "@/contracts/medications";
import { createMockMeridian } from "@/contracts/mock";
import { DEFAULT_NOW } from "@/contracts/mock/truth";
import { switchCore } from "@/app/core";
import { go, route } from "@/app/routes";
import { setDisplayZone } from "@/app/selection";
import { canEdit, entryWords } from "@/app/views/log/log-rules";
import { logClock } from "@/app/views/log/log-state";
import { archiveMed, openDoseForm, quickAsNeeded, quickSlot, removeDose, saveDose, saveMed, unarchiveMed } from "@/app/views/meds/meds-actions";
import {
  CONFLICT_WORDS,
  FORMS,
  amountWords,
  cellWords,
  clockMinutes,
  dayModel,
  dayRange,
  dayStats,
  detailWords,
  doseEdit,
  doseFormOf,
  doseRequest,
  fieldsOf,
  healthModel,
  historyModel,
  historyRange,
  listWords,
  medFormOf,
  medLine,
  medRequest,
  nearWords,
  newDoseForm,
  newMedForm,
  openDoses,
  scheduleWords,
  slotActions,
  sourceOf,
  totalWords,
  unitWord,
} from "@/app/views/meds/meds-rules";
import { busyRow, closeDose, closeMed, dayInView, dayProblem, doseForm, doseNear, doseProblem, medForm, medProblem, patchDose, patchMed, type DoseForm, type MedForm } from "@/app/views/meds/meds-state";
import { localToUtc } from "@/util/tz";

const ZONE = "Australia/Sydney";
/** Monday 30 November 2026, 2:00 pm in Sydney: the moment the mock's data ends. */
const NOW = DEFAULT_NOW;
const TODAY = "2026-11-30" as IsoDate;
const at = (d: number, h: number, mi = 0) => localToUtc(ZONE, 2026, 11, d, h, mi);
const plain = (s: string) => s.replace(/\s/g, " ");

const med = (o: Partial<Medication> = {}): Medication => ({ id: "med:1", version: 1, name: "Allergy tablet", createdAt: at(1, 9), since: "2026-11-01" as IsoDate, ...o });
const counts = (o: Partial<DoseCounts> = {}): DoseCounts => ({ scheduled: 0, taken: 0, skipped: 0, notLogged: 0, upcoming: 0, unscheduled: 0, ...o });

describe("a medicine in words", () => {
  it("joins a list the way a sentence does", () => {
    expect(listWords([])).toBe("");
    expect(listWords(["a"])).toBe("a");
    expect(listWords(["a", "b"])).toBe("a and b");
    expect(listWords(["a", "b", "c"])).toBe("a, b and c");
  });

  it("names what a count of each form is a count of", () => {
    expect(unitWord("tablet")).toBe("tablet");
    expect(unitWord("tablet", 2)).toBe("tablets");
    expect(unitWord("inhaler", 2)).toBe("puffs");
    expect(unitWord("liquid", 5)).toBe("ml");
    expect(unitWord(undefined)).toBe("dose");
    expect(unitWord("other", 3)).toBe("doses");
    // Every form the medicine form offers has a word.
    for (const f of FORMS) expect(unitWord(f.id).length).toBeGreaterThan(0);
  });

  it("says an amount with its unit, and nothing when no amount was given", () => {
    expect(amountWords(undefined, undefined, "tablet")).toBe("");
    expect(amountWords(0, undefined, "tablet")).toBe("");
    expect(amountWords(1, undefined, "tablet")).toBe("1 tablet");
    expect(amountWords(2, undefined, "inhaler")).toBe("2 puffs");
    expect(amountWords(0.5, undefined, "tablet")).toBe("0.5 tablets");
    // A unit written on the dose replaces the form's word.
    expect(amountWords(5, "ml", "other")).toBe("5 ml");
  });

  it("keeps strength and form as written, and leaves the form “other” unsaid", () => {
    expect(detailWords({ strength: "10 mg", form: "tablet" })).toBe("10 mg · tablet");
    expect(detailWords({ strength: " 100 µg per puff ", form: "inhaler" })).toBe("100 µg per puff · inhaler");
    expect(detailWords({ form: "other" })).toBe("");
    expect(detailWords({})).toBe("");
  });

  it("reads a clock time, and refuses what is not one", () => {
    expect(clockMinutes("08:00")).toBe(480);
    expect(clockMinutes("8:05")).toBe(485);
    expect(clockMinutes("23:59")).toBe(1439);
    expect(clockMinutes("24:00")).toBeNull();
    expect(clockMinutes("08:60")).toBeNull();
    expect(clockMinutes("")).toBeNull();
    expect(clockMinutes("eight")).toBeNull();
  });

  it("says a schedule in words", () => {
    expect(scheduleWords(undefined)).toBe("As needed");
    expect(scheduleWords({ times: [] })).toBe("As needed");
    expect(plain(scheduleWords({ times: ["08:00"] }))).toBe("Every day at 8:00 am");
    expect(plain(scheduleWords({ times: ["08:00", "20:00"] }))).toBe("Every day at 8:00 am and 8:00 pm");
    expect(plain(scheduleWords({ times: ["08:00"], weekdays: [1, 2, 3, 4, 5] }))).toBe("Weekdays at 8:00 am");
    expect(plain(scheduleWords({ times: ["09:30"], weekdays: [7, 6] }))).toBe("Weekends at 9:30 am");
    expect(plain(scheduleWords({ times: ["08:00"], weekdays: [1, 3, 5] }))).toBe("Mon, Wed and Fri at 8:00 am");
    expect(plain(scheduleWords({ times: ["08:00"], weekdays: [1, 2, 3, 4, 5, 6, 7] }))).toBe("Every day at 8:00 am");
  });

  it("draws one medicine as a line of the list", () => {
    const line = medLine(med({ strength: "10 mg", form: "tablet", schedule: { times: ["08:00"] } }));
    expect(line).toMatchObject({ id: "med:1", name: "Allergy tablet", detail: "10 mg · tablet", unit: "tablet", asNeeded: false, health: null, active: true });
    expect(plain(line.schedule)).toBe("Every day at 8:00 am");
    expect(medLine(med({})).asNeeded).toBe(true);
    expect(medLine(med({})).schedule).toBe("As needed");
    // An archived medicine says what its schedule was.
    const old = medLine(med({ archived: true, schedule: { times: ["21:00"] } }));
    expect(old.active).toBe(false);
    expect(plain(old.schedule)).toBe("Was every day at 9:00 pm");
    // Nothing about Apple Health unless a name there is linked.
    expect(medLine(med({ healthNames: ["Allergy Relief 10 mg"] })).health).toBe("In Apple Health as “Allergy Relief 10 mg”");
  });
});

describe("the buttons of an open scheduled time", () => {
  const due = at(30, 8);
  const window = SLOT_MINUTES * 60;

  it("offers nothing for a time that is already taken or skipped", () => {
    expect(slotActions("taken", due, due)).toEqual({ take: null, skip: false });
    expect(slotActions("skipped", due, due + 9999)).toEqual({ take: null, skip: false });
  });

  it("has no “Taken” yet for a time that is still far off", () => {
    expect(slotActions("upcoming", due, due - window - 1)).toEqual({ take: null, skip: false });
  });

  it("records “Taken” at this moment while the scheduled time is near", () => {
    expect(slotActions("upcoming", due, due - window).take).toBe("now");
    expect(slotActions("upcoming", due, due - 60).take).toBe("now");
    expect(slotActions("upcoming", due, due + window).take).toBe("now");
  });

  it("records “Taken” at the scheduled time once that is well past", () => {
    expect(slotActions("not_logged", due, due + window + 1).take).toBe("due");
    expect(slotActions("not_logged", due, due + 3 * 86400).take).toBe("due");
  });

  it("lets a time be skipped only once it has come", () => {
    expect(slotActions("upcoming", due, due - 301).skip).toBe(false);
    expect(slotActions("upcoming", due, due - 300).skip).toBe(true);
    expect(slotActions("not_logged", due, due + 7200).skip).toBe(true);
  });
});

describe("the counts of a day and of a medicine, in words", () => {
  it("lists only the kinds that happened, in the order the day is read", () => {
    expect(dayStats(counts())).toEqual([]);
    expect(dayStats(counts({ scheduled: 4, taken: 1, skipped: 1, notLogged: 1, upcoming: 1, unscheduled: 2 }))).toEqual([
      { kind: "taken", words: "1 taken" },
      { kind: "skipped", words: "1 skipped" },
      { kind: "not_logged", words: "1 not logged" },
      { kind: "upcoming", words: "1 to come" },
      { kind: "extra", words: "2 outside a schedule" },
    ]);
  });

  it("never calls an empty scheduled time missed", () => {
    const all = [...dayStats(counts({ notLogged: 3 })).map((s) => s.words), cellWords(TODAY, counts({ notLogged: 2 }), false), totalWords(counts({ scheduled: 5, taken: 2, notLogged: 3 }), true)].join(" ");
    expect(all).not.toMatch(/miss/i);
    expect(all).toContain("not logged");
  });

  it("says a scheduled medicine's total out of the times that have come, and an as-needed one's as a count of doses", () => {
    expect(totalWords(counts({ scheduled: 22, taken: 20, skipped: 1, notLogged: 1 }), true)).toBe("20 of 22 taken");
    // A time still to come is not yet one that could have been taken.
    expect(totalWords(counts({ scheduled: 22, taken: 20, upcoming: 1, skipped: 1 }), true)).toBe("20 of 21 taken");
    expect(totalWords(counts({ unscheduled: 3 }), false)).toBe("3 doses");
    expect(totalWords(counts({ unscheduled: 1 }), false)).toBe("1 dose");
    expect(totalWords(counts(), false)).toBe("No doses");
  });

  it("says one day of one medicine for a screen reader", () => {
    expect(plain(cellWords("2026-11-18" as IsoDate, counts({ taken: 1, skipped: 1 }), false))).toBe("Wed 18 Nov: 1 taken, 1 skipped");
    expect(plain(cellWords("2026-11-18" as IsoDate, counts({ unscheduled: 2 }), false))).toBe("Wed 18 Nov: 2 doses outside a schedule");
    expect(plain(cellWords("2026-11-18" as IsoDate, counts(), false))).toBe("Wed 18 Nov: nothing logged");
    expect(plain(cellWords("2026-12-02" as IsoDate, counts(), true))).toBe("Wed 2 Dec: still to come");
  });
});

describe("the days the history shows", () => {
  it("is whole weeks, Monday to Sunday, ending with the week today is in", () => {
    // Monday 30 November 2026.
    expect(historyRange(TODAY, 4)).toEqual({ from: "2026-11-09", to: "2026-12-06" });
    expect(historyRange(TODAY, 12)).toEqual({ from: "2026-09-14", to: "2026-12-06" });
    // A Sunday is the last day of its week, a Wednesday is in the middle of it.
    expect(historyRange("2026-12-06" as IsoDate, 4)).toEqual({ from: "2026-11-09", to: "2026-12-06" });
    expect(historyRange("2026-12-02" as IsoDate, 1)).toEqual({ from: "2026-11-30", to: "2026-12-06" });
  });
});

describe("what Apple Health gave", () => {
  it("says the export held no medication records when it held none", () => {
    const h = healthModel([]);
    expect(h.sentence).toBe("The newest export held no medication records. Doses you log here are the whole record.");
    expect(h.unlinked).toEqual([]);
    expect(h.names).toEqual([]);
  });

  it("counts the names, never the doses, and lists the names no medicine is linked to", () => {
    const h = healthModel([
      { healthName: "Allergy Relief 10 mg", doses: 30, first: "2026-10-19" as IsoDate, last: "2026-11-30" as IsoDate, linkedTo: "med:1" },
      { healthName: "Vitamin D", doses: 1, first: "2026-11-30" as IsoDate, last: "2026-11-30" as IsoDate, linkedTo: null },
    ]);
    expect(h.sentence).toBe("The newest export held doses of 2 medications. 1 is linked to a medicine here.");
    expect(h.unlinked.map((u) => u.name)).toEqual(["Vitamin D"]);
    expect(plain(h.unlinked[0]!.words)).toBe("1 dose, 30 Nov");
    expect(plain(h.names[0]!.words)).toBe("30 doses, 19 Oct to 30 Nov");
    expect(healthModel([{ healthName: "A", doses: 2, first: TODAY, last: TODAY, linkedTo: null }]).sentence).toBe("The newest export held doses of 1 medication. It is not linked to a medicine here yet.");
    expect(healthModel([{ healthName: "A", doses: 2, first: TODAY, last: TODAY, linkedTo: "med:1" }]).sentence).toBe("The newest export held doses of 1 medication. It is linked to a medicine here.");
  });

  it("names where a dose is recorded", () => {
    expect(sourceOf({ sources: ["meridian"] })).toBe("app");
    expect(sourceOf({ sources: ["health"] })).toBe("health");
    expect(sourceOf({ sources: ["meridian", "health"] })).toBe("both");
  });
});

describe("the dose form", () => {
  const medicines = [med({ form: "tablet" }), med({ id: "med:2", name: "Cough syrup", form: "liquid" })];
  const form = (o: Partial<DoseForm> = {}): DoseForm => ({ ...newDoseForm("med:1", at(30, 8, 5), ZONE), ...o });

  it("starts at the given moment, in the display zone's own day and clock", () => {
    expect(fieldsOf(at(30, 8, 5), ZONE)).toEqual({ date: "2026-11-30", time: "08:05" });
    // 11:30 pm on the 29th in Sydney is the 29th there, whatever the day is in UTC.
    expect(fieldsOf(at(29, 23, 30), ZONE)).toEqual({ date: "2026-11-29", time: "23:30" });
    expect(newDoseForm("med:1", at(30, 8, 5), ZONE)).toEqual({ editing: null, medication: "med:1", status: "taken", date: "2026-11-30", time: "08:05", amount: "", note: "" });
    expect(newDoseForm("med:1", at(30, 8), ZONE, "skipped").status).toBe("skipped");
  });

  it("asks the core for the dose as it was written", () => {
    expect(doseRequest(form(), medicines, ZONE, NOW)).toEqual({ ok: true, ask: { medication: "med:1", at: at(30, 8, 5), status: "taken" } });
    expect(doseRequest(form({ amount: "2", note: "  with breakfast " }), medicines, ZONE, NOW)).toEqual({ ok: true, ask: { medication: "med:1", at: at(30, 8, 5), status: "taken", amount: 2, note: "with breakfast" } });
    expect(doseRequest(form({ amount: "0,5" }), medicines, ZONE, NOW)).toMatchObject({ ok: true, ask: { amount: 0.5 } });
    // A liquid is counted in millilitres.
    expect(doseRequest(form({ medication: "med:2", amount: "5" }), medicines, ZONE, NOW)).toMatchObject({ ok: true, ask: { medication: "med:2", amount: 5, unit: "ml" } });
    // A skipped dose has no amount, whatever the field still holds.
    expect(doseRequest(form({ status: "skipped", amount: "2" }), medicines, ZONE, NOW)).toEqual({ ok: true, ask: { medication: "med:1", at: at(30, 8, 5), status: "skipped" } });
  });

  it("says in a sentence why a dose cannot be saved yet", () => {
    expect(doseRequest(form({ medication: "med:9" }), medicines, ZONE, NOW)).toEqual({ ok: false, problem: "Choose which medicine the dose is of." });
    expect(doseRequest(form({ time: "" }), medicines, ZONE, NOW)).toEqual({ ok: false, problem: "Give the day and the time of the dose." });
    expect(doseRequest(form({ date: "30/11/2026" }), medicines, ZONE, NOW)).toMatchObject({ ok: false });
    expect(doseRequest(form({ amount: "two" }), medicines, ZONE, NOW)).toEqual({ ok: false, problem: "How many is a number above zero, or leave it empty." });
    expect(doseRequest(form({ amount: "0" }), medicines, ZONE, NOW)).toMatchObject({ ok: false });
  });

  it("refuses a time that has not come, and allows the last five minutes of slack", () => {
    expect(doseRequest(form({ time: "20:00" }), medicines, ZONE, NOW)).toEqual({ ok: false, problem: "That time has not come yet. A dose is logged once it has been taken or skipped." });
    expect(doseRequest(form({ time: "14:05" }), medicines, ZONE, NOW)).toMatchObject({ ok: true });
    expect(doseRequest(form({ time: "14:06" }), medicines, ZONE, NOW)).toMatchObject({ ok: false });
  });

  it("turns a change into a change to the dose's log entry", () => {
    expect(doseEdit(form({ editing: "log:7", time: "08:20", amount: "2", note: "after food" }), medicines, ZONE, NOW)).toEqual({
      ok: true,
      ask: { key: "med:1", value: 2, refersTo: { start: at(30, 8, 20), end: at(30, 8, 20) }, note: "after food", dose: { status: "taken" } },
    });
    // An emptied amount and note are cleared, and a liquid keeps its unit.
    expect(doseEdit(form({ editing: "log:7", status: "skipped" }), medicines, ZONE, NOW)).toMatchObject({ ok: true, ask: { value: null, note: "", dose: { status: "skipped" } } });
    expect(doseEdit(form({ editing: "log:7", medication: "med:2", amount: "10" }), medicines, ZONE, NOW)).toMatchObject({ ok: true, ask: { key: "med:2", value: 10, dose: { status: "taken", unit: "ml" } } });
    expect(doseEdit(form({ editing: "log:7", time: "" }), medicines, ZONE, NOW)).toMatchObject({ ok: false });
  });

  it("fills the form from a dose entered here, and not from one that was not", () => {
    expect(doseFormOf({ id: "log:7", medication: "med:1", at: at(30, 8, 13), status: "taken", amount: 1, note: "with breakfast", sources: ["meridian"], logId: "log:7" }, ZONE)).toEqual({ editing: "log:7", medication: "med:1", status: "taken", date: "2026-11-30", time: "08:13", amount: "1", note: "with breakfast" });
    expect(doseFormOf({ id: "health:x", medication: "med:1", at: at(30, 8, 13), status: "taken", sources: ["health"], healthRef: "x" }, ZONE)).toBeNull();
  });

  it("asks before a second dose close to one already logged", () => {
    expect(plain(nearWords({ id: "log:7", medication: "med:1", at: at(30, 13, 50), status: "taken", sources: ["meridian"], logId: "log:7" }, medicines, ZONE))).toBe("A dose of Allergy tablet is already logged at 1:50 pm, taken. Is this a second dose?");
  });
});

describe("the medicine form", () => {
  const form = (o: Partial<MedForm> = {}): MedForm => ({ ...newMedForm(), name: "Allergy tablet", ...o });

  it("starts empty, every day at 8:00 am", () => {
    expect(newMedForm()).toEqual({ editing: null, name: "", strength: "", form: "", asNeeded: false, times: ["08:00"], weekdays: [true, true, true, true, true, true, true], healthNames: [] });
  });

  it("asks the core for the medicine as it was written", () => {
    expect(medRequest(form())).toEqual({ ok: true, ask: { name: "Allergy tablet", schedule: { times: ["08:00"] }, clear: ["strength", "form", "healthNames"] } });
    expect(medRequest(form({ name: "  Preventer inhaler ", strength: " 100 µg per puff ", form: "inhaler", times: ["20:00", "8:00"] }))).toEqual({
      ok: true,
      ask: { name: "Preventer inhaler", strength: "100 µg per puff", form: "inhaler", schedule: { times: ["08:00", "20:00"] }, clear: ["healthNames"] },
    });
    expect(medRequest(form({ weekdays: [true, false, true, false, true, false, false] }))).toMatchObject({ ok: true, ask: { schedule: { times: ["08:00"], weekdays: [1, 3, 5] } } });
  });

  it("clears the schedule of a medicine taken as needed", () => {
    const asked = medRequest(form({ asNeeded: true, times: ["", "nonsense"] }));
    expect(asked).toEqual({ ok: true, ask: { name: "Allergy tablet", clear: ["strength", "form", "schedule", "healthNames"] } });
  });

  it("says in a sentence why a medicine cannot be saved yet", () => {
    expect(medRequest(form({ name: "  " }))).toEqual({ ok: false, problem: "Give the medicine a name." });
    expect(medRequest(form({ times: ["08:00", ""] }))).toEqual({ ok: false, problem: "Give each time of day, or remove the empty one." });
    expect(medRequest(form({ times: ["08:00", "8:00"] }))).toEqual({ ok: false, problem: "Two of the times are the same. Give each time once." });
    expect(medRequest(form({ weekdays: [false, false, false, false, false, false, false] }))).toEqual({ ok: false, problem: "Choose at least one day." });
  });

  it("fills the form from a medicine, to change it", () => {
    expect(medFormOf(med({ strength: "10 mg", form: "tablet", schedule: { times: ["08:00", "20:00"], weekdays: [1, 2, 3, 4, 5] } }))).toEqual({
      editing: "med:1",
      name: "Allergy tablet",
      strength: "10 mg",
      form: "tablet",
      asNeeded: false,
      times: ["08:00", "20:00"],
      weekdays: [true, true, true, true, true, false, false],
      healthNames: [],
    });
    expect(medFormOf(med({}))).toMatchObject({ asNeeded: true, times: ["08:00"], weekdays: [true, true, true, true, true, true, true] });
    // What the form gives back for an unchanged medicine is that medicine.
    expect(medRequest(medFormOf(med({ strength: "10 mg", form: "tablet", schedule: { times: ["08:00"] } })))).toEqual({ ok: true, ask: { name: "Allergy tablet", strength: "10 mg", form: "tablet", schedule: { times: ["08:00"] }, clear: ["healthNames"] } });
  });
});

describe("a dose in the Log's own words", () => {
  const entry = (o: Partial<LogEntry>): LogEntry => ({ id: "log:7", kind: "dose", key: "med:1", value: null, recordedAt: NOW, refersTo: { start: NOW, end: NOW }, lane: "app", ...o }) as LogEntry;

  it("says what happened and how many, and is not changed from the Log", () => {
    expect(entryWords(entry({ dose: { status: "taken" } }))).toEqual({ title: "Dose of a medicine", value: "Taken", prose: false });
    expect(entryWords(entry({ value: 2, dose: { status: "taken" } }))).toEqual({ title: "Dose of a medicine", value: "Taken · 2", prose: false });
    expect(entryWords(entry({ value: 5, dose: { status: "taken", unit: "ml" } }))).toEqual({ title: "Dose of a medicine", value: "Taken · 5 ml", prose: false });
    expect(entryWords(entry({ value: 2, dose: { status: "skipped" } }))).toEqual({ title: "Dose of a medicine", value: "Skipped", prose: false });
    expect(canEdit(entry({ dose: { status: "taken" } }))).toBe(false);
  });
});

// ───────────────────────────────────────────────────────────── on the mock core

const realNow = logClock.now;

async function open(o: { medications?: boolean; medicationsHealth?: boolean } = {}): Promise<MeridianCore> {
  const c = createMockMeridian({ latencyMs: 0, timeScale: 0, medicationsHealth: false, ...o });
  expect(await switchCore(async () => c)).toBe(true);
  setDisplayZone(ZONE);
  logClock.now = () => NOW;
  closeDose();
  closeMed();
  dayProblem.value = null;
  dayInView.value = null;
  return c;
}

afterEach(async () => {
  logClock.now = realNow;
  closeDose();
  closeMed();
  go("week");
  await switchCore(() => Promise.reject({ code: "cancelled", message: "end of test" }));
});

/** The day card's model for one day, read from the core the way the screen reads it. */
async function dayOf(c: MeridianCore, date: IsoDate = TODAY) {
  const [medicines, days, doses] = await Promise.all([c.medications.list({ includeArchived: true }), c.medications.days({ from: date, to: date }), c.medications.doses({ range: dayRange(date, ZONE) })]);
  const day = days.days[0]!;
  return { medicines, day, doses, model: dayModel({ date, day, doses, medicines, now: NOW, zone: ZONE }) };
}

describe("the day card, from the core's answer", () => {
  it("draws today: every scheduled time and what became of it, in time order, with now among them", async () => {
    const c = await open();
    const { day, model } = await dayOf(c);
    expect(model.eyebrow).toBe("Today");
    expect(plain(model.heading)).toBe("Mon 30 Nov");
    expect(model.isToday).toBe(true);
    expect(plain(model.nowWords!)).toBe("Now, 2:00 pm");
    // One row for each of the core's scheduled times, in its order; nothing is worked out here.
    const scheduled = model.rows.filter((r) => r.scheduled);
    expect(scheduled.map((r) => r.status)).toEqual(day.slots.map((s) => s.status));
    expect(model.stats).toEqual(dayStats(day));
    // The morning's times are behind now and the evening's ahead of it.
    const evening = model.rows.findIndex((r) => r.at !== null && r.at > NOW);
    expect(model.nowBefore).toBe(evening);
    expect(evening).toBeGreaterThan(0);
    // A medicine taken as needed is offered as one press, an archived one is not.
    expect(model.asNeeded.map((m) => m.name)).toEqual(["Pain relief"]);
  });

  it("offers one press for a time that is open, and a pencil for a dose that was entered here", async () => {
    const c = await open();
    const { model } = await dayOf(c);
    const taken = model.rows.find((r) => r.status === "taken")!;
    expect(taken).toMatchObject({ editable: true, source: "app", take: null, skip: false, note: null });
    expect(plain(taken.words)).toMatch(/^Taken \d{1,2}:\d{2} am$/);
    const open8 = model.rows.find((r) => r.status === "not_logged")!;
    // Six hours past its time: "Taken" records it at the scheduled time.
    expect(open8).toMatchObject({ words: "Not logged", take: "due", skip: true, doseId: null, source: null });
    const tonight = model.rows.find((r) => r.status === "upcoming")!;
    expect(plain(tonight.words)).toBe("Due 8:00 pm");
    expect(tonight).toMatchObject({ take: null, skip: false });
    // The quick check-in offers exactly the times "Taken" can be pressed for.
    const { medicines, day } = await dayOf(c);
    expect(openDoses({ date: TODAY, day, doses: [], medicines, now: NOW, zone: ZONE }).map((r) => r.key)).toEqual([open8.key]);
  });

  it("names a past day by its weekday, with no “now” in it", async () => {
    const c = await open();
    const { model } = await dayOf(c, "2026-11-18" as IsoDate);
    expect(model.eyebrow).toBe("Wednesday");
    expect(plain(model.heading)).toBe("Wed 18 Nov");
    expect(model.isToday).toBe(false);
    expect(model.nowBefore).toBeNull();
    expect(model.nowWords).toBeNull();
    expect((await dayOf(c, "2026-11-29" as IsoDate)).model.eyebrow).toBe("Yesterday");
  });

  it("shows no dose from Apple Health when doses are logged by hand, and marks one when an export carried it", async () => {
    const byHand = await open();
    const today = await dayOf(byHand);
    expect(today.model.rows.every((r) => r.source === null || r.source === "app")).toBe(true);
    expect(today.medicines.every((m) => !m.healthNames?.length)).toBe(true);
    expect(healthModel(await byHand.medications.healthNames()).names).toEqual([]);

    const withHealth = await open({ medicationsHealth: true });
    const { model } = await dayOf(withHealth);
    const sources = model.rows.map((r) => r.source);
    expect(sources).toContain("both");
    expect(sources).toContain("health");
    // A dose that is only in Apple Health is changed there, not here.
    expect(model.rows.find((r) => r.source === "health")).toMatchObject({ editable: false, scheduled: false });
    expect(healthModel(await withHealth.medications.healthNames()).unlinked.map((u) => u.name)).toEqual(["Vitamin D"]);
  });

  it("says so when the two records of one dose disagree", async () => {
    const c = await open({ medicationsHealth: true });
    // The mock's disagreement is three days back: entered as skipped, taken in Apple Health.
    const { model } = await dayOf(c, "2026-11-27" as IsoDate);
    const row = model.rows.find((r) => r.note !== null)!;
    expect(row).toMatchObject({ status: "taken", source: "both", note: CONFLICT_WORDS });
  });
});

describe("the history grid, from the core's answer", () => {
  it("has a row for each medicine in the list, with the core's own totals and one mark for each scheduled time", async () => {
    const c = await open();
    const everyMedicine = await c.medications.list({ includeArchived: true });
    const { from, to } = historyRange(TODAY, 4);
    const asked = await Promise.all(everyMedicine.map(async (m) => ({ medication: m, days: await c.medications.days({ from, to, medication: m.id }) })));
    const h = historyModel(asked, TODAY, 4);
    // The medicines in the list first, then the one that was stopped inside these four weeks.
    expect(h.rows.map((r) => [r.name, r.stopped])).toEqual([...everyMedicine.filter((m) => !m.archived).map((m) => [m.name, false]), ["Eye drops", true]]);
    const medicines = everyMedicine.filter((m) => !m.archived);
    const rows = asked.filter((r) => !r.medication.archived);
    expect(h.heading).toBe("The last 4 weeks");
    expect(h.days).toHaveLength(28);
    expect(h.days[0]).toMatchObject({ date: "2026-11-09", letter: "M", month: "Nov", weekStart: true, today: false });
    expect(h.days.filter((d) => d.weekStart)).toHaveLength(4);
    expect(h.days.find((d) => d.today)!.date).toBe(TODAY);
    expect(h.days.find((d) => d.date === "2026-12-01")!.month).toBe("Dec");
    for (const [i, row] of h.rows.slice(0, medicines.length).entries()) {
      const answer = rows[i]!.days;
      expect(row.total).toBe(totalWords(answer.totals, !!medicines[i]!.schedule?.times.length));
      expect(row.summary).toBe(answer.summary);
      // A day still to come is empty and cannot be opened; every other day carries the core's slots.
      for (const cell of row.cells) {
        const got = answer.days.find((d) => d.date === cell.date)!;
        if (cell.date > TODAY) expect(cell).toMatchObject({ future: true, marks: [], extra: 0 });
        else expect(cell).toMatchObject({ future: false, marks: got.slots.map((s) => s.status), extra: got.unscheduled });
      }
    }
    // The twice-a-day medicine has two marks on a full day.
    const inhaler = h.rows.find((r) => r.name === "Preventer inhaler")!;
    expect(inhaler.cells.find((x) => x.date === "2026-11-18")!.marks).toHaveLength(2);
    expect(h.rows.find((r) => r.name === "Pain relief")!.total).toMatch(/^\d+ doses?$/);
  });

  it("drops a stopped medicine's row once the days shown hold nothing of it", async () => {
    const c = await open();
    const everyMedicine = await c.medications.list({ includeArchived: true });
    const drops = everyMedicine.find((m) => m.archived)!;
    // The last week alone: the eye drops were stopped two weeks ago and have no time or dose in it.
    const { from, to } = historyRange(TODAY, 1);
    const asked = await Promise.all(everyMedicine.map(async (m) => ({ medication: m, days: await c.medications.days({ from, to, medication: m.id }) })));
    expect(asked.find((r) => r.medication.id === drops.id)!.days.totals).toMatchObject({ scheduled: 0, taken: 0, unscheduled: 0 });
    expect(historyModel(asked, TODAY, 1).rows.map((r) => r.name)).not.toContain("Eye drops");
    // A medicine in the list keeps its row even with nothing in the days shown.
    expect(historyModel(asked, TODAY, 1).rows.map((r) => r.name)).toContain("Pain relief");
  });
});

describe("logging a dose by hand", () => {
  it("records “Taken” for a time that is well past at its scheduled time, with one press", async () => {
    const c = await open();
    const before = await dayOf(c);
    const row = before.model.rows.find((r) => r.status === "not_logged")!;
    await quickSlot(row, "taken", before.medicines);
    expect(busyRow.value).toBeNull();
    expect(dayProblem.value).toBeNull();
    const after = await dayOf(c);
    const now = after.model.rows.find((r) => r.key === row.key)!;
    expect(now).toMatchObject({ status: "taken", editable: true, take: null });
    expect(plain(now.words)).toBe("Taken 8:00 am");
    expect(after.day.taken).toBe(before.day.taken + 1);
    expect(after.day.notLogged).toBe(before.day.notLogged - 1);
  });

  it("records “Skipped” at the scheduled time", async () => {
    const c = await open();
    const before = await dayOf(c);
    const row = before.model.rows.find((r) => r.status === "not_logged")!;
    await quickSlot(row, "skipped", before.medicines);
    const after = await dayOf(c);
    expect(after.model.rows.find((r) => r.key === row.key)).toMatchObject({ status: "skipped", words: "Skipped", editable: true });
    expect(after.day.skipped).toBe(before.day.skipped + 1);
  });

  it("records a dose of an as-needed medicine at this moment, and asks before a second one close to it", async () => {
    const c = await open();
    const before = await dayOf(c);
    const relief = before.model.asNeeded[0]!;
    await quickAsNeeded(relief, before.medicines);
    expect(doseForm.value).toBeNull();
    const once = await dayOf(c);
    expect(once.day.unscheduled).toBe(before.day.unscheduled + 1);
    const extra = once.model.rows.find((r) => !r.scheduled && r.name === "Pain relief")!;
    expect(extra).toMatchObject({ status: "taken", words: "Taken", editable: true, source: "app" });
    expect(plain(extra.time)).toBe("2:00 pm");

    // A second press a moment later writes nothing: the form opens with a question.
    await quickAsNeeded(relief, once.medicines);
    expect(doseForm.value).toMatchObject({ editing: null, medication: relief.id, status: "taken", date: "2026-11-30", time: "14:00" });
    expect(plain(doseNear.value!)).toBe("A dose of Pain relief is already logged at 2:00 pm, taken. Is this a second dose?");
    expect((await dayOf(c)).day.unscheduled).toBe(once.day.unscheduled);

    // "Save as a second dose" writes it.
    await saveDose(once.medicines, true);
    expect(doseForm.value).toBeNull();
    expect(doseNear.value).toBeNull();
    expect((await dayOf(c)).day.unscheduled).toBe(once.day.unscheduled + 1);
  });

  it("saves the form for any past moment, changes the dose afterwards and removes it", async () => {
    const c = await open();
    const before = await dayOf(c, "2026-11-29" as IsoDate);
    const relief = before.medicines.find((m) => m.name === "Pain relief")!;
    doseForm.value = newDoseForm(relief.id, at(29, 16, 30), ZONE);
    patchDose({ amount: "2", note: "after the climb" });
    await saveDose(before.medicines, false);
    expect(doseProblem.value).toBeNull();
    expect(doseForm.value).toBeNull();
    // The day card turns to the day the dose was saved for, so what was written is what is on screen.
    expect(dayInView.value).toBe("2026-11-29");
    const saved = await dayOf(c, "2026-11-29" as IsoDate);
    const row = saved.model.rows.find((r) => !r.scheduled && plain(r.time) === "4:30 pm")!;
    expect(row).toMatchObject({ name: "Pain relief", words: "Taken, 2 tablets", editable: true });
    expect(saved.day.unscheduled).toBe(before.day.unscheduled + 1);

    // The pencil fills the form from the dose; a change is a change to its log entry.
    const dose = saved.doses.find((d) => d.id === row.doseId)!;
    doseForm.value = doseFormOf(dose, ZONE);
    expect(doseForm.value).toMatchObject({ editing: dose.logId, amount: "2", note: "after the climb", time: "16:30" });
    patchDose({ time: "17:15", amount: "1" });
    await saveDose(saved.medicines, false);
    expect(doseProblem.value).toBeNull();
    const changed = await dayOf(c, "2026-11-29" as IsoDate);
    const moved = changed.model.rows.find((r) => r.doseId === dose.id)!;
    expect(plain(moved.time)).toBe("5:15 pm");
    expect(moved.words).toBe("Taken, 1 tablet");
    expect(changed.day.unscheduled).toBe(saved.day.unscheduled);

    // "Remove" withdraws it: the day is as it was.
    doseForm.value = doseFormOf(changed.doses.find((d) => d.id === dose.id)!, ZONE);
    await removeDose();
    expect(doseForm.value).toBeNull();
    const gone = await dayOf(c, "2026-11-29" as IsoDate);
    expect(gone.model.rows.some((r) => r.doseId === dose.id)).toBe(false);
    expect(gone.day.unscheduled).toBe(before.day.unscheduled);
  });

  it("keeps the form open with a sentence when the dose cannot be saved", async () => {
    const c = await open();
    const medicines = await c.medications.list();
    doseForm.value = newDoseForm(medicines[0]!.id, at(30, 20), ZONE);
    await saveDose(medicines, false);
    expect(doseForm.value).not.toBeNull();
    expect(doseProblem.value).toBe("That time has not come yet. A dose is logged once it has been taken or skipped.");
    // Typing clears the sentence.
    patchDose({ time: "13:00" });
    expect(doseProblem.value).toBeNull();
  });

  it("opens the dose form on the Medications screen from anywhere in the app", async () => {
    const c = await open();
    const medicines = await c.medications.list();
    go("week");
    openDoseForm(medicines[0]!.id);
    expect(route.value).toBe("meds");
    expect(doseForm.value).toEqual({ editing: null, medication: medicines[0]!.id, status: "taken", date: "2026-11-30", time: "14:00", amount: "", note: "" });
  });
});

describe("the list of medicines", () => {
  it("adds a medicine, changes it, and moves it to “no longer taken” and back", async () => {
    const c = await open({ medications: false });
    expect(await c.medications.list({ includeArchived: true })).toEqual([]);

    medForm.value = newMedForm();
    await saveMed();
    expect(medProblem.value).toBe("Give the medicine a name.");
    patchMed({ name: "Iron", strength: "24 mg", form: "tablet", times: ["07:30", "20:00"] });
    expect(medProblem.value).toBeNull();
    await saveMed();
    expect(medForm.value).toBeNull();
    const [iron] = await c.medications.list();
    expect(iron).toMatchObject({ name: "Iron", strength: "24 mg", form: "tablet", schedule: { times: ["07:30", "20:00"] } });
    // Its times count from the moment it is added (2:00 pm here): this evening's is to come, and this morning's,
    // which passed before the medicine was in the list, is not held against the day as "not logged" (NOTES Rx6).
    const today = await dayOf(c);
    expect(today.model.rows.map((r) => [r.name, plain(r.time), r.status])).toEqual([["Iron", "8:00 pm", "upcoming"]]);
    expect(today.day.notLogged).toBe(0);

    // Changed to "as needed" with the strength emptied: both are cleared, not left as they were.
    medForm.value = medFormOf(iron!);
    patchMed({ asNeeded: true, strength: "" });
    await saveMed();
    const [asNeeded] = await c.medications.list();
    expect(asNeeded!.schedule).toBeUndefined();
    expect(asNeeded!.strength).toBeUndefined();
    expect(asNeeded!.form).toBe("tablet");
    expect((await dayOf(c)).model.asNeeded.map((m) => m.name)).toEqual(["Iron"]);

    medForm.value = medFormOf(asNeeded!);
    await archiveMed();
    expect(medForm.value).toBeNull();
    expect(await c.medications.list()).toEqual([]);
    expect((await c.medications.list({ includeArchived: true })).map((m) => [m.name, m.archived])).toEqual([["Iron", true]]);
    await unarchiveMed(asNeeded!.id);
    expect((await c.medications.list()).map((m) => m.name)).toEqual(["Iron"]);
  });
});
