/**
 * TEMPORARY: an invented model for laying the screen out, until the core's medications
 * contract is on the mock. Every name and number here is made up. This file goes when
 * `meds-rules.ts` makes the model from the core's answers.
 */
import type { IsoDate } from "@/contracts";
import type { DayRow, HistoryCell, HistoryDay, HistoryRow, MedLine, MedsModel, SlotStatus } from "./model";

const LETTERS = ["M", "T", "W", "T", "F", "S", "S"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const meds: MedLine[] = [
  { id: "m1", name: "Levothyroxine", detail: "50 mcg · tablet", unit: "tablet", schedule: "Every day at 7:30 am", asNeeded: false, health: "In Apple Health as “Levothyroxine 50 mcg”", active: true },
  { id: "m2", name: "Vitamin D", detail: "1000 IU · capsule", unit: "capsule", schedule: "Every day at 8:00 am", asNeeded: false, health: "In Apple Health as “Vitamin D3”", active: true },
  { id: "m3", name: "Magnesium glycinate", detail: "200 mg · tablet", unit: "tablet", schedule: "Every day at 8:00 am and 9:30 pm", asNeeded: false, health: null, active: true },
  { id: "m4", name: "Ibuprofen", detail: "200 mg · tablet", unit: "tablet", schedule: "As needed", asNeeded: true, health: null, active: true },
];

const archived: MedLine[] = [{ id: "m5", name: "Iron", detail: "65 mg · tablet", unit: "tablet", schedule: "Was every day at 8:00 am", asNeeded: false, health: null, active: false }];

function row(p: Partial<DayRow> & Pick<DayRow, "key" | "medication" | "time" | "status" | "words">): DayRow {
  const m = meds.find((x) => x.id === p.medication)!;
  return { name: m.name, detail: m.detail, scheduled: true, source: null, note: null, doseId: null, editable: true, ...p };
}

const rows: DayRow[] = [
  row({ key: "a", medication: "m1", time: "7:30 am", status: "taken", words: "Taken 7:34 am", source: "both", doseId: "d1" }),
  row({ key: "b", medication: "m2", time: "8:00 am", status: "taken", words: "Taken 8:05 am", source: "health", doseId: "d2", editable: false }),
  row({ key: "c", medication: "m3", time: "8:00 am", status: "not_logged", words: "Not logged" }),
  row({ key: "d", medication: "m4", time: "1:10 pm", status: "taken", words: "Taken 1:10 pm", source: "app", scheduled: false, doseId: "d3" }),
  row({ key: "e", medication: "m3", time: "9:30 pm", status: "upcoming", words: "Due 9:30 pm" }),
];

function history(count: number): { days: HistoryDay[]; rows: HistoryRow[] } {
  // Whole weeks, Monday to Sunday. Today is Saturday 5 December 2026, so the last day shown is still to come.
  const end = Date.UTC(2026, 11, 6);
  const days: (HistoryDay & { future: boolean })[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const t = new Date(end - i * 86_400_000);
    const wd = (t.getUTCDay() + 6) % 7;
    const date = t.toISOString().slice(0, 10) as IsoDate;
    days.push({ date, letter: LETTERS[wd]!, day: t.getUTCDate(), month: i === count - 1 || t.getUTCDate() === 1 ? MONTHS[t.getUTCMonth()]! : null, today: i === 1, weekStart: wd === 0, future: i === 0 });
  }
  // A fixed, uneven pattern so the grid shows every kind of mark.
  const pattern = (seed: number, per: number): HistoryCell[] =>
    days.map((d, i) => {
      if (d.future) return { date: d.date, marks: [], extra: 0, label: `${d.letter} ${d.day}: still to come`, today: false, future: true };
      const marks: SlotStatus[] = [];
      for (let k = 0; k < per; k++) {
        const n = (i * 7 + k * 3 + seed * 5) % 23;
        marks.push(d.today && k === per - 1 && per > 1 ? "upcoming" : n === 4 ? "skipped" : n === 11 || (d.today && seed === 3 && k === 0) ? "not_logged" : "taken");
      }
      const taken = marks.filter((m) => m === "taken").length;
      return { date: d.date, marks, extra: 0, label: `${d.letter} ${d.day}: ${taken} of ${marks.length} taken`, today: d.today, future: false };
    });
  const asNeeded: HistoryCell[] = days.map((d, i) => {
    const extra = d.future ? 0 : i % 9 === 3 ? 2 : i % 6 === 1 || d.today ? 1 : 0;
    return { date: d.date, marks: [], extra, label: `${d.letter} ${d.day}: ${extra === 0 ? "none" : extra === 1 ? "1 dose" : `${extra} doses`}`, today: d.today, future: d.future };
  });
  return {
    days,
    rows: [
      { medication: "m1", name: "Levothyroxine", total: `${count - 2} of ${count} taken`, cells: pattern(1, 1) },
      { medication: "m2", name: "Vitamin D", total: `${count - 3} of ${count} taken`, cells: pattern(2, 1) },
      { medication: "m3", name: "Magnesium glycinate", total: `${count * 2 - 6} of ${count * 2 - 1} taken`, cells: pattern(3, 2) },
      { medication: "m4", name: "Ibuprofen", total: "9 doses", cells: asNeeded },
    ],
  };
}

export function demoModel(weeks: 4 | 12): MedsModel {
  return {
    day: {
      date: "2026-12-05" as IsoDate,
      eyebrow: "Today",
      heading: "Sat 5 Dec",
      stats: [
        { kind: "taken", words: "2 taken" },
        { kind: "not_logged", words: "1 not logged" },
        { kind: "upcoming", words: "1 to come" },
        { kind: "extra", words: "1 as needed" },
      ],
      isToday: true,
      nowBefore: 4,
      nowWords: "Now, 2:14 pm",
      rows,
      asNeeded: meds.filter((m) => m.asNeeded),
    },
    history: { heading: weeks === 4 ? "The last 4 weeks" : "The last 12 weeks", ...history(weeks * 7) },
    medicines: meds,
    archived,
    health: {
      sentence: "The newest export, from 30 Nov, held 96 doses of 3 medications. Two are linked to a medicine here.",
      unlinked: [{ name: "Cetirizine 10 mg", words: "11 doses, 3 Sep to 21 Nov" }],
    },
  };
}
