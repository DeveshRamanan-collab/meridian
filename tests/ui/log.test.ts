/**
 * The Log (src/app/views/log), under Node: the rules that turn a form into an entry and an
 * entry into words, and the saving flow on the mock core and on the real core's log store.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { LogEntry, MeridianCore } from "@/contracts";
import { logTiming } from "@/contracts/log-rules";
import { createMockMeridian } from "@/contracts/mock";
import { DEFAULT_NOW } from "@/contracts/mock/truth";
import { switchCore } from "@/app/core";
import { setDisplayZone } from "@/app/selection";
import {
  FILTERS,
  FORMS,
  RATING_MAX,
  RATING_STEPS,
  RECENT_DAYS,
  SCALES,
  canEdit,
  draftFromEntry,
  draftProblem,
  draftTime,
  draftTimingNote,
  emptyDraft,
  entryFromDraft,
  entryLine,
  entryLineDated,
  entryTime,
  entryTimeParts,
  entryWords,
  filterCounts,
  filterEntries,
  inRange,
  journalDays,
  keyOfName,
  knownNames,
  laneWords,
  localFields,
  nameOfKey,
  patchFromDraft,
  recentRange,
  scaleEnds,
  scaleOf,
  switchForm,
  tagAmount,
  timingWords,
  versionLines,
  type Draft,
} from "@/app/views/log/log-rules";
import { cancelEdit, chooseForm, chooseQuickScale, chooseWhen, draft, editing, journalFilter, journalSpan, logClock, patchDraft, problem, quickScale, regionName, resetLog, restoreEntry, saveDraft, saveQuick, saved, saving, startEdit, withdrawEntry, withdrawnNow } from "@/app/views/log/log-state";
import { MemoryFs } from "@/store/fs";
import { localToUtc } from "@/util/tz";
import { openMeridian } from "@/workers/core/meridian";

const ZONE = "Australia/Sydney";
/** Monday 30 November 2026, 2:00 pm in Sydney: the moment the mock's data ends. */
const NOW = DEFAULT_NOW;
const at = (d: number, h: number, mi = 0) => localToUtc(ZONE, 2026, 11, d, h, mi);
const plain = (s: string) => s.replace(/\s/g, " ");

function entry(o: Partial<LogEntry> & Pick<LogEntry, "kind" | "key">): LogEntry {
  return { id: "log:1", version: 1, value: null, recordedAt: NOW, refersTo: { start: NOW, end: NOW }, lane: "app", ...o };
}

const filled = (form: Draft["form"], patch: Partial<Draft> = {}): Draft => ({ ...emptyDraft(form, NOW, ZONE), ...patch });

describe("Log: the scales", () => {
  it("has the nine ratings of the plan, each from 0 to 10 with its own words at the two ends", () => {
    expect(SCALES.map((s) => s.key)).toEqual(["energy", "focus", "fog", "mood", "alertness", "soreness", "appetite", "effort", "sleep-quality"]);
    expect(new Set(SCALES.map((s) => s.label)).size).toBe(9);
    for (const s of SCALES) {
      expect(s.low && s.high && s.ask.endsWith("?")).toBeTruthy();
      expect(scaleOf(s.key)).toBe(s);
    }
    expect(RATING_STEPS).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(RATING_MAX).toBe(10);
    expect(scaleEnds(scaleOf("fog")!)).toBe("0 Clear, 10 Thick fog");
    expect(scaleOf("height")).toBeUndefined();
  });
});

describe("Log: a form's time", () => {
  it("reads “now” as now, and a day and a time on the wall clock of the display zone", () => {
    expect(localFields(NOW, ZONE)).toEqual({ date: "2026-11-30", time: "14:00" });
    expect(draftTime({ when: "now", date: "", time: "" }, NOW, ZONE)).toBe(NOW);
    expect(draftTime({ when: "at", date: "2026-11-29", time: "21:30" }, NOW, ZONE)).toBe(at(29, 21, 30));
    // The same wall clock is another instant in another zone.
    expect(draftTime({ when: "at", date: "2026-11-29", time: "21:30" }, NOW, "Europe/London")).toBe(at(29, 21, 30) + 11 * 3600);
  });

  it("does not read a day or a time that is missing or impossible", () => {
    for (const [date, time] of [["", "10:00"], ["2026-11-29", ""], ["2026-13-01", "10:00"], ["2026-11-29", "25:00"], ["29/11/2026", "10:00"]] as const) {
      expect(draftTime({ when: "at", date, time }, NOW, ZONE)).toBeNull();
    }
    expect(draftProblem(filled("note", { text: "x", when: "at", date: "", time: "10:00" }), NOW, ZONE)).toBe("Give the day and the time.");
  });
});

describe("Log: what stops a form from being saved", () => {
  it("names the first thing missing for each kind of entry, and nothing once it is complete", () => {
    expect(draftProblem(filled("rating"), NOW, ZONE)).toBe("Pick a number from 0 to 10.");
    expect(draftProblem(filled("rating", { amount: 11 }), NOW, ZONE)).toBe("Pick a number from 0 to 10.");
    expect(draftProblem(filled("rating", { amount: 6.5 }), NOW, ZONE)).toBe("Pick a number from 0 to 10.");
    expect(draftProblem(filled("rating", { key: "height", amount: 6 }), NOW, ZONE)).toBe("Choose what you are rating.");
    expect(draftProblem(filled("rating", { amount: 0 }), NOW, ZONE)).toBeNull();

    expect(draftProblem(filled("symptom"), NOW, ZONE)).toBe("Say what the symptom is.");
    expect(draftProblem(filled("symptom", { key: "headache" }), NOW, ZONE)).toBeNull();
    expect(draftProblem(filled("symptom", { key: "headache", amount: 12 }), NOW, ZONE)).toBe("Its strength is a number from 0 to 10.");
    expect(draftProblem(filled("symptom", { key: "headache", minutes: "soon" }), NOW, ZONE)).toBe("Give how long it lasted in minutes, or leave that empty.");
    expect(draftProblem(filled("symptom", { key: "headache", minutes: "-5" }), NOW, ZONE)).toBe("Give how long it lasted in minutes, or leave that empty.");

    expect(draftProblem(filled("tag", { key: "  " }), NOW, ZONE)).toBe("Give the tag a name.");
    expect(draftProblem(filled("tag", { key: "caffeine", text: "two" }), NOW, ZONE)).toBe("The amount is a number, or left empty.");
    expect(draftProblem(filled("tag", { key: "caffeine", text: "-1" }), NOW, ZONE)).toBe("The amount is a number, or left empty.");
    expect(draftProblem(filled("tag", { key: "caffeine", text: "" }), NOW, ZONE)).toBeNull();
    expect(draftProblem(filled("tag", { key: "caffeine", text: "1,5" }), NOW, ZONE)).toBeNull();

    expect(draftProblem(filled("meal"), NOW, ZONE)).toBe("Choose the size, or “Skipped”.");
    expect(draftProblem(filled("meal", { text: "skipped" }), NOW, ZONE)).toBeNull();
    expect(draftProblem(filled("session"), NOW, ZONE)).toBeNull();
    expect(draftProblem(filled("session", { key: "yoga" }), NOW, ZONE)).toBe("Choose the kind of session.");
    expect(draftProblem(filled("note", { text: "   " }), NOW, ZONE)).toBe("Write something first.");
    expect(draftProblem(filled("life_event", { text: "Exam week" }), NOW, ZONE)).toBeNull();
  });

  it("lets only an event be written down before it happens", () => {
    const tomorrow = { when: "at", date: "2026-12-01", time: "09:00" } as const;
    expect(draftProblem(filled("rating", { amount: 5, ...tomorrow }), NOW, ZONE)).toBe("That time has not happened yet. Only an event can be written down ahead.");
    expect(draftProblem(filled("note", { text: "x", ...tomorrow }), NOW, ZONE)).toMatch(/has not happened yet/);
    expect(draftProblem(filled("life_event", { text: "Flight to Perth", ...tomorrow }), NOW, ZONE)).toBeNull();
    // The minute on the clock field is the current minute, a few seconds ahead of "now" at most.
    expect(draftProblem(filled("rating", { amount: 5, when: "at", ...localFields(NOW + 59, ZONE) }), NOW + 59, ZONE)).toBeNull();
  });
});

describe("Log: a form as an entry", () => {
  it("writes each kind with its key, its value, the moment it is about and the moment it was written", () => {
    expect(entryFromDraft(filled("rating", { key: "fog", amount: 6, note: "  After a short night.  " }), NOW, ZONE)).toEqual({ kind: "rating", key: "fog", value: 6, refersTo: { start: NOW, end: NOW }, recordedAt: NOW, lane: "app", note: "After a short night." });
    // No note is no note field, not an empty one.
    expect(entryFromDraft(filled("rating", { amount: 0 }), NOW, ZONE)).toEqual({ kind: "rating", key: "energy", value: 0, refersTo: { start: NOW, end: NOW }, recordedAt: NOW, lane: "app" });

    const symptom = entryFromDraft(filled("symptom", { key: " Sore  Throat ", amount: 4, when: "at", date: "2026-11-29", time: "21:30", minutes: "90" }), NOW, ZONE);
    expect(symptom).toMatchObject({ kind: "symptom", key: "sore-throat", value: 4, refersTo: { start: at(29, 21, 30), end: at(29, 23, 0) }, recordedAt: NOW });
    expect(entryFromDraft(filled("symptom", { key: "nausea" }), NOW, ZONE)).toMatchObject({ kind: "symptom", key: "nausea", value: null });

    expect(entryFromDraft(filled("tag", { key: "Caffeine", text: "2" }), NOW, ZONE)).toMatchObject({ kind: "tag", key: "caffeine", value: 2 });
    expect(entryFromDraft(filled("tag", { key: "nap", text: "" }), NOW, ZONE)).toMatchObject({ kind: "tag", key: "nap", value: null });
    expect(entryFromDraft(filled("tag", { key: "alcohol", text: "1,5" }), NOW, ZONE)).toMatchObject({ value: 1.5 });

    expect(entryFromDraft(filled("meal", { text: "large", note: "Pasta" }), NOW, ZONE)).toMatchObject({ kind: "meal", key: "meal", value: "large", note: "Pasta" });
    expect(entryFromDraft(filled("meal", { text: "skipped" }), NOW, ZONE)).toMatchObject({ kind: "meal", value: "skipped" });

    expect(entryFromDraft(filled("session", { key: "bouldering", text: "V4 overhang", minutes: "75" }), NOW, ZONE)).toMatchObject({ kind: "climb", key: "bouldering", value: "V4 overhang", refersTo: { start: NOW, end: NOW + 75 * 60 } });
    expect(entryFromDraft(filled("session", { key: "study" }), NOW, ZONE)).toMatchObject({ kind: "study", key: "study", value: null });
    expect(entryFromDraft(filled("session"), NOW, ZONE)).toMatchObject({ kind: "strength", key: "strength" });

    expect(entryFromDraft(filled("note", { text: " Felt sharp. " }), NOW, ZONE)).toMatchObject({ kind: "note", key: "note", value: "Felt sharp." });
    expect(entryFromDraft(filled("life_event", { text: "Exam week", when: "at", date: "2026-12-07", time: "09:00" }), NOW, ZONE)).toMatchObject({ kind: "life_event", key: "event", value: "Exam week", refersTo: { start: localToUtc(ZONE, 2026, 12, 7, 9), end: localToUtc(ZONE, 2026, 12, 7, 9) } });
  });

  it("turns a name into a key and back", () => {
    expect(keyOfName("  Sore   Throat ")).toBe("sore-throat");
    expect(keyOfName("x".repeat(80))).toHaveLength(40);
    expect(nameOfKey("sore-throat")).toBe("Sore throat");
    expect(nameOfKey("late_meal")).toBe("Late meal");
    expect(nameOfKey("")).toBe("Entry");
    expect(tagAmount({ text: " 2 " })).toBe(2);
    expect(tagAmount({ text: "" })).toBeNull();
    expect(tagAmount({ text: "a lot" })).toBeNaN();
  });

  it("keeps the time and the note when the kind of entry is changed half-way", () => {
    const d = filled("rating", { amount: 7, note: "Keep me", when: "at", date: "2026-11-28", time: "08:15" });
    const moved = switchForm(d, "tag");
    expect(moved).toMatchObject({ form: "tag", key: "", amount: null, text: "", note: "Keep me", when: "at", date: "2026-11-28", time: "08:15" });
    expect(switchForm(d, "rating")).toBe(d);
    expect(FORMS.map((f) => f.id)).toEqual(["rating", "symptom", "tag", "meal", "session", "note", "life_event"]);
  });
});

describe("Log: changing an entry", () => {
  const fog = entry({ id: "log:2026-11-30:fog", kind: "rating", key: "fog", value: 3, recordedAt: at(30, 16, 10), refersTo: { start: at(30, 13), end: at(30, 17) } });

  it("fills the form from the entry, and saves back the same entry when nothing is touched", () => {
    const d = draftFromEntry(fog, ZONE);
    expect(d).toMatchObject({ form: "rating", key: "fog", amount: 3, when: "at", date: "2026-11-30", time: "13:00", minutes: "", editing: fog.id });
    expect(patchFromDraft(d, NOW, ZONE, fog)).toEqual({ kind: "rating", key: "fog", value: 3, refersTo: fog.refersTo, note: "" });
  });

  it("keeps the length of a span the form has no field for, and moves it with the time", () => {
    const d = { ...draftFromEntry(fog, ZONE), amount: 5, time: "12:00" };
    const patch = patchFromDraft(d, NOW, ZONE, fog);
    expect(patch.value).toBe(5);
    expect(patch.refersTo).toEqual({ start: at(30, 12), end: at(30, 16) });
    // When the entry was written down is never part of a change.
    expect("recordedAt" in patch).toBe(false);
  });

  it("keeps a name's own spelling unless the person retypes it", () => {
    const odd = entry({ kind: "symptom", key: "Fatigue_Severity", value: 4, lane: "shortcut" });
    const d = draftFromEntry(odd, ZONE);
    expect(d.key).toBe("fatigue severity");
    expect(patchFromDraft({ ...d, amount: 6 }, NOW, ZONE, odd)).toMatchObject({ key: "Fatigue_Severity", value: 6 });
    expect(patchFromDraft({ ...d, key: "tiredness" }, NOW, ZONE, odd)).toMatchObject({ key: "tiredness" });
    const climb = entry({ kind: "climb", key: "lead-climbing", value: "6b", refersTo: { start: at(29, 18), end: at(29, 19, 30) } });
    const c = draftFromEntry(climb, ZONE);
    expect(c).toMatchObject({ form: "session", key: "bouldering", text: "6b", minutes: "90" });
    expect(patchFromDraft(c, NOW, ZONE, climb)).toMatchObject({ kind: "climb", key: "lead-climbing", value: "6b", refersTo: climb.refersTo });
  });

  it("saves an emptied note as empty, so the old words do not come back", () => {
    const noted = entry({ kind: "tag", key: "alcohol", value: 3, note: "Dinner with friends" });
    expect(patchFromDraft({ ...draftFromEntry(noted, ZONE), note: "" }, NOW, ZONE, noted).note).toBe("");
  });

  it("offers a change only where the form can hold the whole entry", () => {
    expect(canEdit(fog)).toBe(true);
    expect(canEdit(entry({ kind: "rating", key: "fog", value: 6.5 }))).toBe(false);
    expect(canEdit(entry({ kind: "rating", key: "stress", value: 6 }))).toBe(false);
    expect(canEdit(entry({ kind: "symptom", key: "headache", value: null }))).toBe(true);
    expect(canEdit(entry({ kind: "symptom", key: "headache", value: "mild" }))).toBe(false);
    expect(canEdit(entry({ kind: "tag", key: "caffeine", value: 2 }))).toBe(true);
    expect(canEdit(entry({ kind: "tag", key: "grade", value: "V4" }))).toBe(false);
    expect(canEdit(entry({ kind: "meal", key: "meal", value: "large" }))).toBe(true);
    expect(canEdit(entry({ kind: "meal", key: "meal", value: "two eggs" }))).toBe(false);
    expect(canEdit(entry({ kind: "strength", key: "strength", value: "Squats" }))).toBe(true);
    expect(canEdit(entry({ kind: "note", key: "note", value: "Hello" }))).toBe(true);
    expect(canEdit(entry({ kind: "note", key: "note", value: null }))).toBe(false);
    expect(canEdit(entry({ kind: "soreness", key: "soreness", value: 6, pin: { region: "leftForearm", intensity: 6, type: "tight" } }))).toBe(false);
  });
});

describe("Log: written down later", () => {
  it("marks an entry written more than two hours after the time it is about, or before it", () => {
    const about = { start: at(30, 13), end: at(30, 17) };
    expect(logTiming({ recordedAt: at(30, 16), refersTo: about })).toBe("at_the_time");
    expect(logTiming({ recordedAt: at(30, 19), refersTo: about })).toBe("at_the_time");
    expect(logTiming({ recordedAt: at(30, 19, 1), refersTo: about })).toBe("later");
    expect(logTiming({ recordedAt: at(30, 10, 59), refersTo: about })).toBe("ahead");
    expect(timingWords({ recordedAt: at(30, 16), refersTo: about })).toBeNull();
    expect(timingWords({ recordedAt: at(30, 22), refersTo: about })).toEqual({ label: "Written later", tip: "Written down 5 hours after the time it is about, so it rests on memory." });
    expect(timingWords({ recordedAt: at(30, 18) + 3 * 86400, refersTo: about })!.tip).toMatch(/^Written down 3 days after/);
    expect(timingWords({ recordedAt: at(27, 9), refersTo: about })).toEqual({ label: "Written ahead", tip: "Written down 3 days before it happened." });
  });

  it("says so in the form before the entry is saved, and not while an entry is being changed", () => {
    expect(draftTimingNote(filled("rating", { amount: 5 }), NOW, ZONE)).toBeNull();
    expect(draftTimingNote(filled("rating", { amount: 5, when: "at", date: "2026-11-30", time: "12:30" }), NOW, ZONE)).toBeNull();
    expect(draftTimingNote(filled("rating", { amount: 5, when: "at", date: "2026-11-30", time: "09:00" }), NOW, ZONE)).toMatch(/more than 2 hours ago, so it will be marked “Written later”\.$/);
    // A symptom that began five hours ago and lasted four ended an hour ago: not later.
    expect(draftTimingNote(filled("symptom", { key: "headache", when: "at", date: "2026-11-30", time: "09:00", minutes: "240" }), NOW, ZONE)).toBeNull();
    expect(draftTimingNote(filled("life_event", { text: "Exam", when: "at", date: "2026-12-07", time: "09:00" }), NOW, ZONE)).toMatch(/“Written ahead”/);
    expect(draftTimingNote({ ...filled("rating", { amount: 5, when: "at", date: "2026-11-20", time: "09:00" }), editing: "log:1" }, NOW, ZONE)).toBeNull();
  });
});

describe("Log: an entry in words", () => {
  it("gives every kind a title and its value as saved", () => {
    expect(entryWords(entry({ kind: "rating", key: "energy", value: 6 }))).toEqual({ title: "Energy", value: "6 of 10", prose: false });
    expect(entryWords(entry({ kind: "rating", key: "sleep-quality", value: 7.5 }))).toMatchObject({ title: "Sleep quality", value: "7.5 of 10" });
    expect(entryWords(entry({ kind: "rating", key: "stress_level", value: 2 }))).toMatchObject({ title: "Stress level", value: "2 of 10" });
    expect(entryWords(entry({ kind: "symptom", key: "headache", value: 4 }))).toMatchObject({ title: "Headache", value: "4 of 10" });
    expect(entryWords(entry({ kind: "symptom", key: "headache", value: null }))).toMatchObject({ title: "Headache", value: "" });
    expect(entryWords(entry({ kind: "tag", key: "caffeine", value: 2 }))).toMatchObject({ title: "Caffeine", value: "2" });
    expect(entryWords(entry({ kind: "tag", key: "nap", value: null }))).toMatchObject({ title: "Nap", value: "" });
    expect(entryWords(entry({ kind: "meal", key: "meal", value: "skipped" }))).toEqual({ title: "Meal", value: "Skipped", prose: false });
    expect(entryWords(entry({ kind: "meal", key: "meal", value: "Two eggs on toast" }))).toEqual({ title: "Meal", value: "Two eggs on toast", prose: true });
    expect(entryWords(entry({ kind: "strength", key: "strength", value: "Back squat 3×5" }))).toEqual({ title: "Strength session", value: "Back squat 3×5", prose: true });
    expect(entryWords(entry({ kind: "climb", key: "bouldering", value: "V4" }))).toMatchObject({ title: "Bouldering", value: "V4" });
    expect(entryWords(entry({ kind: "study", key: "study", value: null }))).toMatchObject({ title: "Study session", value: "" });
    expect(entryWords(entry({ kind: "note", key: "note", value: "Watch is back." }))).toEqual({ title: "Note", value: "Watch is back.", prose: true });
    expect(entryWords(entry({ kind: "life_event", key: "event", value: "Flying to Perth" }))).toMatchObject({ title: "Event", value: "Flying to Perth" });
  });

  it("names the body region of a soreness pin, and says only “Soreness” for a region it does not know", () => {
    const pin = entry({ kind: "soreness", key: "soreness", value: 6, pin: { region: "leftForearm", intensity: 6, type: "tight" } });
    const named = entryWords(pin, regionName);
    expect(named.title).toBe("Soreness, left forearm");
    expect(named.value).toBe("6 of 10 · tight");
    expect(entryWords({ ...pin, pin: { ...pin.pin!, region: "tail" as never } }, regionName).title).toBe("Soreness");
  });

  it("gives its text back unchanged, markup and all, as plain text", () => {
    const hostile = '<img src=x onerror="alert(1)">';
    expect(entryWords(entry({ kind: "note", key: "note", value: hostile })).value).toBe(hostile);
    expect(entryWords(entry({ kind: "tag", key: "<b>bold</b>", value: null })).title).toBe("<b>bold</b>");
  });

  it("writes the time an entry is about: a moment, a span with its length, or both days across midnight", () => {
    expect(plain(entryTime({ refersTo: { start: at(30, 15, 2), end: at(30, 15, 2) } }, ZONE))).toBe("3:02 pm");
    // A span of a minute or less is a moment, however the lane that sent it padded it.
    expect(plain(entryTime({ refersTo: { start: at(30, 8, 38), end: at(30, 8, 39) } }, ZONE))).toBe("8:38 am");
    const span = entryTimeParts({ refersTo: { start: at(30, 13), end: at(30, 17) } }, ZONE);
    expect(plain(span.at)).toBe("1:00 pm–5:00 pm");
    expect(plain(span.lasted!)).toBe("4h");
    expect(plain(entryTime({ refersTo: { start: at(30, 13), end: at(30, 17) } }, ZONE))).toBe("1:00 pm–5:00 pm (4h)");
    expect(plain(entryTimeParts({ refersTo: { start: at(29, 23), end: at(30, 1, 30) } }, ZONE).at)).toMatch(/^Sun 29 Nov, 11:00 pm–Mon 30 Nov, 1:30 am$/);
    expect(plain(entryLine(entry({ kind: "rating", key: "fog", value: 6, refersTo: { start: at(30, 14), end: at(30, 14) } }), ZONE))).toBe("Fog, 6 of 10, 2:00 pm");
    // Away from a day's heading the line names its day; a time that crosses midnight names both already.
    expect(plain(entryLineDated(entry({ kind: "rating", key: "fog", value: 6, refersTo: { start: at(29, 14), end: at(29, 14) } }), ZONE))).toBe("Fog, 6 of 10, Sun 29 Nov, 2:00 pm");
    expect(plain(entryLineDated(entry({ kind: "strength", key: "strength", value: "Squats", refersTo: { start: at(29, 23), end: at(30, 1, 30) } }), ZONE))).toBe("Strength session, Squats, Sun 29 Nov, 11:00 pm–Mon 30 Nov, 1:30 am (2h 30m)");
    expect(laneWords("app")).toBeNull();
    expect(laneWords("shortcut")).toBe("From a Shortcut");
    expect(laneWords("csv")).toBe("From a CSV file");
  });
});

describe("Log: the journal", () => {
  const list: LogEntry[] = [
    entry({ id: "a", kind: "rating", key: "fog", value: 3, refersTo: { start: at(29, 13), end: at(29, 17) } }),
    entry({ id: "b", kind: "tag", key: "caffeine", value: 1, refersTo: { start: at(30, 8, 38), end: at(30, 8, 39) } }),
    entry({ id: "c", kind: "note", key: "note", value: "Late one", refersTo: { start: at(29, 23, 50), end: at(29, 23, 50) } }),
    entry({ id: "d", kind: "symptom", key: "headache", value: 4, refersTo: { start: at(30, 9), end: at(30, 10) } }),
    entry({ id: "e", kind: "soreness", key: "soreness", value: 6, pin: { region: "leftForearm", intensity: 6, type: "tight" }, refersTo: { start: at(30, 0, 5), end: at(30, 0, 5) } }),
    entry({ id: "f", kind: "tag", key: "caffeine", value: 2, refersTo: { start: at(29, 8), end: at(29, 8) } }),
  ];

  it("puts each entry under the local day it is about, newest day and newest entry first", () => {
    const days = journalDays(list, ZONE);
    expect(days.map((d) => d.date)).toEqual(["2026-11-30", "2026-11-29"]);
    expect(days[0]!.entries.map((e) => e.id)).toEqual(["d", "b", "e"]);
    expect(days[1]!.entries.map((e) => e.id)).toEqual(["c", "a", "f"]);
    // Five to midnight in Sydney is the 29th there, and already the 30th further east.
    expect(journalDays([list[2]!], "Pacific/Auckland")[0]!.date).toBe("2026-11-30");
    expect(journalDays([], ZONE)).toEqual([]);
  });

  it("filters by kind and counts what each filter would show", () => {
    expect(FILTERS[0]).toMatchObject({ id: "all", kinds: null });
    expect(filterEntries(list, "all")).toHaveLength(6);
    expect(filterEntries(list, "symptom").map((e) => e.id)).toEqual(["d", "e"]);
    expect(filterEntries(list, "tag").map((e) => e.id)).toEqual(["b", "f"]);
    expect(filterCounts(list)).toEqual({ all: 6, rating: 1, symptom: 2, tag: 2, meal: 0, session: 0, note: 1 });
  });

  it("lists the last fourteen local days up to the end of today", () => {
    const r = recentRange(NOW, ZONE);
    expect(RECENT_DAYS).toBe(14);
    expect(r).toEqual({ start: at(17, 0), end: localToUtc(ZONE, 2026, 12, 1, 0) });
    expect(inRange(NOW, r)).toBe(true);
    expect(inRange(r.end, r)).toBe(false);
    expect(inRange(at(16, 23, 59), r)).toBe(false);
  });

  it("offers the names already used, most used first, before the ideas given to everyone", () => {
    expect(knownNames(list, "tag", ["caffeine", "alcohol", "nap"])).toEqual(["caffeine", "alcohol", "nap"]);
    const more = [...list, entry({ id: "g", kind: "tag", key: "late-meal" }), entry({ id: "h", kind: "tag", key: "late-meal" }), entry({ id: "i", kind: "tag", key: "late-meal" })];
    expect(knownNames(more, "tag", ["caffeine"])).toEqual(["late meal", "caffeine"]);
    expect(knownNames(list, "symptom", ["nausea"])).toEqual(["headache", "nausea"]);
  });

  it("writes every version of a changed entry as a line", () => {
    const v1 = entry({ kind: "rating", key: "fog", value: 3, refersTo: { start: at(30, 14), end: at(30, 14) } });
    const v2 = { ...v1, version: 2, value: 6, note: "Worse after lunch" };
    expect(versionLines([v1, v2], ZONE).map((v) => ({ ...v, line: plain(v.line) }))).toEqual([
      { version: 1, line: "Fog, 3 of 10, 2:00 pm", note: "" },
      { version: 2, line: "Fog, 6 of 10, 2:00 pm", note: "Worse after lunch" },
    ]);
  });
});

// ───────────────────────────────────────────────────────────── saving

const realNow = logClock.now;

async function onScreen(c: MeridianCore): Promise<MeridianCore> {
  expect(await switchCore(async () => c)).toBe(true);
  setDisplayZone(ZONE);
  logClock.now = () => NOW;
  resetLog();
  return c;
}

const mock = () => createMockMeridian({ latencyMs: 0, timeScale: 0 });
const today = { start: at(30, 0), end: localToUtc(ZONE, 2026, 12, 1, 0) };

afterEach(async () => {
  logClock.now = realNow;
  await switchCore(() => Promise.reject({ code: "cancelled", message: "end of test" }));
});

describe("Log: saving on the mock core", () => {
  it("saves the form as a new entry, says what was saved, and leaves the form ready for the next one", async () => {
    const c = await onScreen(mock());
    const before = (await c.logs.list({ range: today })).length;
    chooseForm("rating");
    patchDraft({ key: "fog", amount: 6, note: "After a short night." });
    const done = saveDraft();
    expect(saving.value).toBe(true);
    const e = await done;
    expect(saving.value).toBe(false);
    expect(e).toMatchObject({ kind: "rating", key: "fog", value: 6, version: 1, recordedAt: NOW, refersTo: { start: NOW, end: NOW }, lane: "app", note: "After a short night." });
    expect(saved.value).toEqual({ entry: e, changed: false });
    expect(problem.value).toBeNull();
    // The scale stays, the answer and the note are cleared.
    expect(draft.value).toMatchObject({ form: "rating", key: "fog", amount: null, note: "", when: "now", editing: null });
    const after = await c.logs.list({ range: today });
    expect(after).toHaveLength(before + 1);
    expect(after.find((x) => x.id === e!.id)).toEqual(e);
  });

  it("writes nothing and says why when the form is not complete", async () => {
    const c = await onScreen(mock());
    const before = (await c.logs.list({ range: today })).length;
    expect(await saveDraft()).toBeNull();
    expect(problem.value).toBe("Pick a number from 0 to 10.");
    expect(saved.value).toBeNull();
    expect((await c.logs.list({ range: today })).length).toBe(before);
    // Touching the form takes the message away.
    patchDraft({ amount: 4 });
    expect(problem.value).toBeNull();
  });

  it("changes an entry as a new version that keeps the first, its span and when it was written", async () => {
    const c = await onScreen(mock());
    const fog = (await c.logs.list({ range: { start: at(28, 0), end: at(29, 0) }, kinds: ["rating"] })).find((e) => e.key === "fog")!;
    expect(fog.refersTo.end - fog.refersTo.start).toBe(4 * 3600);
    startEdit(fog);
    expect(editing.value).toBe(fog);
    expect(draft.value).toMatchObject({ form: "rating", key: "fog", amount: fog.value, editing: fog.id });
    patchDraft({ amount: 9, note: "Worse than I first wrote." });
    const e = await saveDraft();
    expect(e).toMatchObject({ id: fog.id, version: fog.version + 1, value: 9, note: "Worse than I first wrote.", recordedAt: fog.recordedAt, refersTo: fog.refersTo });
    expect(saved.value).toEqual({ entry: e, changed: true });
    expect(editing.value).toBeNull();
    expect(draft.value.editing).toBeNull();
    const history = await c.logs.history(fog.id);
    expect(history.map((v) => v.value)).toEqual([fog.value, 9]);
    // The journal lists the entry once, as it now stands.
    const listed = (await c.logs.list({ range: { start: at(28, 0), end: at(29, 0) } })).filter((x) => x.id === fog.id);
    expect(listed).toEqual([e]);
  });

  it("leaves an entry as it was when the change is given up", async () => {
    const c = await onScreen(mock());
    const fog = (await c.logs.list({ range: { start: at(28, 0), end: at(29, 0) }, kinds: ["rating"] })).find((e) => e.key === "fog")!;
    startEdit(fog);
    patchDraft({ amount: 1 });
    cancelEdit();
    expect(editing.value).toBeNull();
    expect(draft.value).toMatchObject({ form: "rating", key: "fog", amount: null, editing: null, when: "now" });
    expect(await c.logs.history(fog.id)).toHaveLength(1);
  });

  it("starts “Another time” from this moment, and returns to “Now”", async () => {
    await onScreen(mock());
    chooseWhen("at");
    expect(draft.value).toMatchObject({ when: "at", date: "2026-11-30", time: "14:00" });
    patchDraft({ time: "09:15" });
    chooseWhen("at");
    expect(draft.value.time).toBe("09:15");
    chooseWhen("now");
    expect(draft.value.when).toBe("now");
  });

  it("saves a quick check-in about this moment on the scale chosen last", async () => {
    const c = await onScreen(mock());
    chooseQuickScale("mood");
    chooseQuickScale("height");
    expect(quickScale.value).toBe("mood");
    const e = await saveQuick(7, "Good walk");
    expect(e).toMatchObject({ kind: "rating", key: "mood", value: 7, note: "Good walk", refersTo: { start: NOW, end: NOW }, recordedAt: NOW, lane: "app" });
    expect(saved.value).toEqual({ entry: e, changed: false });
    expect((await c.logs.list({ range: today, kinds: ["rating"] })).some((x) => x.id === e!.id)).toBe(true);
    expect(await saveQuick(11)).toBeNull();
    expect(problem.value).toBe("Pick a number from 0 to 10.");
    chooseQuickScale("energy");
  });

  it("says so when the core refuses, and keeps the form as it was filled in", async () => {
    const inner = mock();
    const c = await onScreen({ ...inner, logs: { ...inner.logs, add: () => Promise.reject({ code: "storage_unavailable", message: "The vault folder could not be written." }) } });
    patchDraft({ amount: 5, note: "Keep these words" });
    expect(await saveDraft(c)).toBeNull();
    expect(problem.value).toBe("Not saved. The vault folder could not be written.");
    expect(saved.value).toBeNull();
    expect(saving.value).toBe(false);
    expect(draft.value).toMatchObject({ amount: 5, note: "Keep these words" });
  });

  it("drops a half-filled form and the journal's choices when the vault changes", async () => {
    await onScreen(mock());
    patchDraft({ amount: 5, note: "From the first vault" });
    journalSpan.value = "week";
    journalFilter.value = "tag";
    expect(await switchCore(async () => mock())).toBe(true);
    expect(draft.value).toMatchObject({ form: "rating", amount: null, note: "" });
    expect(journalSpan.value).toBe("recent");
    expect(journalFilter.value).toBe("all");
    expect(saved.value).toBeNull();
  });
});

describe("Log: withdrawing an entry", () => {
  it("takes an entry out of the journal, clears the line that said it was saved, and puts it back when asked", async () => {
    const c = await onScreen(mock());
    chooseForm("note");
    patchDraft({ text: "Short night, but felt sharp." });
    const e = (await saveDraft())!;
    expect(saved.value?.entry.id).toBe(e.id);
    expect(await withdrawEntry(e)).toMatchObject({ id: e.id, version: 2, withdrawn: true });
    expect(saved.value).toBeNull();
    expect((await c.logs.list({ range: today })).map((x) => x.id)).not.toContain(e.id);
    expect(withdrawnNow.value).toEqual([e]);
    expect(await restoreEntry(e)).toMatchObject({ id: e.id, version: 3, value: "Short night, but felt sharp." });
    expect((await c.logs.list({ range: today })).map((x) => x.id)).toContain(e.id);
    expect(withdrawnNow.value).toEqual([]);
  });

  it("starts the form again when the entry it was changing is withdrawn", async () => {
    const c = await onScreen(mock());
    chooseForm("note");
    patchDraft({ text: "Felt flat after lunch." });
    const e = (await saveDraft())!;
    startEdit(e);
    patchDraft({ text: "Felt flat after lunch and dinner." });
    expect(draft.value.editing).toBe(e.id);
    await withdrawEntry(e, c);
    expect(draft.value.editing).toBeNull();
    expect(editing.value).toBeNull();
    expect(draft.value).toMatchObject({ form: "note", text: "" });
  });
});

describe("Log: saving on the real core", () => {
  it("keeps every kind of entry the form can write, and every version of a changed one, in a vault with nothing imported", async () => {
    const c = await onScreen(await openMeridian({ fs: new MemoryFs(), now: () => NOW, zone: ZONE } as Parameters<typeof openMeridian>[0]));
    const drafts: Array<[Draft["form"], Partial<Draft>]> = [
      ["rating", { key: "sleep-quality", amount: 8 }],
      ["symptom", { key: "headache", amount: 4, when: "at", date: "2026-11-30", time: "09:00", minutes: "120" }],
      ["tag", { key: "caffeine", text: "2" }],
      ["meal", { text: "skipped" }],
      ["session", { key: "bouldering", text: "V4 overhang, sent on the fifth go", minutes: "75" }],
      ["note", { text: "Short night, but felt sharp." }],
      ["life_event", { text: "Exam week", when: "at", date: "2026-12-07", time: "09:00" }],
    ];
    const ids: string[] = [];
    for (const [form, patch] of drafts) {
      chooseForm(form);
      patchDraft(patch);
      const e = await saveDraft();
      expect(problem.value).toBeNull();
      expect(e).not.toBeNull();
      ids.push(e!.id);
    }
    const all = await c.logs.list({ range: { start: at(29, 0), end: localToUtc(ZONE, 2026, 12, 8, 0) } });
    expect(all.map((e) => e.kind).sort()).toEqual(["climb", "life_event", "meal", "note", "rating", "symptom", "tag"]);
    expect(all.every((e) => e.lane === "app" && e.recordedAt === NOW && e.version === 1)).toBe(true);
    for (const e of all) expect(canEdit(e)).toBe(true);

    // Change the symptom: the store keeps both versions and lists the newer one.
    const symptom = all.find((e) => e.kind === "symptom")!;
    startEdit(symptom);
    patchDraft({ amount: 7 });
    const changed = await saveDraft();
    expect(changed).toMatchObject({ id: symptom.id, version: 2, value: 7, refersTo: symptom.refersTo, recordedAt: NOW });
    expect((await c.logs.history(symptom.id)).map((v) => v.value)).toEqual([4, 7]);
    const day = journalDays(await c.logs.list({ range: today }), ZONE);
    expect(day).toHaveLength(1);
    expect(day[0]!.entries.find((e) => e.id === symptom.id)!.value).toBe(7);
    expect(timingWords(changed!)).toMatchObject({ label: "Written later" });
  });
});
