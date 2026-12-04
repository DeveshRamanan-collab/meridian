/**
 * Soreness region history (A3, NOTES V8) and the shared log rules (NOTES S30): episodes, the
 * sessions near them, the time to a symptom-free pin, and which entries a list keeps.
 */
import { describe, expect, it } from "vitest";
import { isRetrospective, logInRange, logTiming, RETROSPECTIVE_AFTER_S } from "@/contracts/log-rules";
import type { LogEntry, WorkoutSummary } from "@/contracts/types";
import { RATING_LABELS, addLogColumns, logKeyWords } from "@/engine/frame";
import { checkRegionQuery, REGION_NOTE, regionHistory, regionWorkoutRange } from "@/evidence/region";
import { LogStore } from "@/store/logs";
import { MemoryFs } from "@/store/fs";
import { dayStartUtc, parseIsoDate } from "@/util/tz";

const zone = "Australia/Sydney";
const H = 3600;
/** Tue 3 Mar 2026, 08:00 in Sydney. */
const T0 = dayStartUtc(zone, parseIsoDate("2026-03-03")) + 8 * H;

let n = 0;
function pin(at: number, intensity: number, region = "forearm.left", extra: Partial<LogEntry> = {}): LogEntry {
  return { id: `log:${++n}`, version: 1, kind: "soreness", key: "soreness", value: intensity, recordedAt: at, refersTo: { start: at, end: at }, lane: "app", pin: { region, intensity, type: "tight" }, ...extra };
}
function session(kind: "strength" | "climb", key: string, start: number, minutes: number, value: string | null): LogEntry {
  return { id: `log:${++n}`, version: 1, kind, key, value, recordedAt: start + minutes * 60, refersTo: { start, end: start + minutes * 60 }, lane: "app" };
}
function workout(id: string, label: string, start: number, minutes: number): WorkoutSummary {
  return { id, activity: label.toLowerCase(), label, start, end: start + minutes * 60, durationMin: minutes, energyKcal: null, distanceM: null, avgHr: null, maxHr: null, effort: null, indoor: null, hasRoute: false, source: "src:watch" };
}

describe("soreness region history", () => {
  it("groups pins into an episode that ends at the first symptom-free pin, with the sessions before it", () => {
    const climb = workout("ev:workout:1", "Climbing", T0 - 30 * H, 90); // Sun evening, 30 h before
    const old = workout("ev:workout:0", "Running", T0 - 80 * H, 40); // outside the 72 hours
    const during = workout("ev:workout:2", "Running", T0 + 30 * H, 30);
    const logged = session("climb", "bouldering", T0 - 30 * H + 10 * 60, 60, "V4 overhang, sent on the fifth");
    const squat = session("strength", "strength", T0 - 50 * H, 45, "Back squat 3×5");
    const pins = [pin(T0, 5), pin(T0 + 24 * H, 6), pin(T0 + 3.5 * 24 * H, 0), pin(T0 + H, 7, "calf.right")];
    const h = regionHistory({ region: "forearm.left", label: "left forearm", zone, pins, logSessions: [logged, squat], workouts: [old, climb, during] });
    expect(h.note).toBe(REGION_NOTE);
    expect(h.episodes).toHaveLength(1);
    const e = h.episodes[0]!;
    expect(e.entries.map((x) => x.pin!.intensity)).toEqual([5, 6, 0]);
    expect(e.peak).toBe(6);
    expect(e.start).toBe(T0);
    expect(e.resolvedAt).toBe(T0 + 3.5 * 24 * H);
    expect(e.daysToSymptomFree).toBe(3.5);
    expect(e.sessions.map((s) => [s.id, s.source, s.label, s.hoursBefore, s.detail ?? null])).toEqual([
      [squat.id, "log", "Strength", 50, "Back squat 3×5"],
      ["ev:workout:1", "workout", "Climbing", 30, "V4 overhang, sent on the fifth"], // the Log's words join the workout
      ["ev:workout:2", "workout", "Running", -30, null],
    ]);
    expect(e.sessions[1]!.logId).toBe(logged.id);
    expect(e.text).toBe(
      "Left forearm: sore from Tue 3 Mar 8:00\u2009am, peak 6 of 10 (tight). Symptom-free 3.5 days later, on Fri 6 Mar 8:00\u2009pm. " +
        "In the 72 hours before: Strength Sun 1 Mar 6:00\u2009am (45 min); Climbing Mon 2 Mar 2:00\u2009am (1 h 30 min). During: Running Wed 4 Mar 2:00\u2009pm (30 min).",
    );
  });

  it("starts a new episode after a week without pins, leaving the old one unresolved", () => {
    const pins = [pin(T0, 4), pin(T0 + 2 * 24 * H, 3), pin(T0 + 10 * 24 * H, 2), pin(T0 + 11 * 24 * H, 0), pin(T0 + 12 * 24 * H, 0)];
    const h = regionHistory({ region: "forearm.left", zone, pins, logSessions: [], workouts: [] });
    expect(h.episodes.map((e) => [e.entries.length, e.resolvedAt === null, e.daysToSymptomFree])).toEqual([
      [2, true, null],
      [2, false, 1],
    ]);
    expect(h.episodes[0]!.text).toMatch(/^This region: sore from .*No symptom-free entry yet; the last pin was Thu 5 Mar 8:00\u2009am\. No session in the 72 hours before\.$/);
  });

  it("ignores a symptom-free pin with nothing to resolve, other regions and withdrawn pins", () => {
    const pins = [pin(T0, 0), pin(T0 + H, 3, "calf.right"), pin(T0 + 2 * H, 8, "forearm.left", { withdrawn: true })];
    expect(regionHistory({ region: "forearm.left", zone, pins, logSessions: [], workouts: [] }).episodes).toEqual([]);
    expect(regionWorkoutRange(pins, "forearm.left")).toEqual({ start: T0 - 72 * H, end: T0 + 2 * H + 1 });
    expect(regionWorkoutRange(pins, "knee.left")).toBeNull();
  });

  it("refuses a query without a region", () => {
    expect(() => checkRegionQuery({ region: "" })).toThrow(/region id/);
    expect(() => checkRegionQuery({ region: "forearm.left", label: 3 })).toThrow(/label/);
    expect(checkRegionQuery({ region: "forearm.left", label: "left forearm" })).toEqual({ region: "forearm.left", label: "left forearm" });
  });
});

describe("log rules shared by the store, the mock and the Log", () => {
  it("marks an entry retrospective when recorded more than two hours from the time it is about", () => {
    const at = { start: T0, end: T0 + H };
    expect(logTiming({ recordedAt: T0 + H + RETROSPECTIVE_AFTER_S, refersTo: at })).toBe("at_the_time");
    expect(logTiming({ recordedAt: T0 + H + RETROSPECTIVE_AFTER_S + 1, refersTo: at })).toBe("later");
    expect(logTiming({ recordedAt: T0 - RETROSPECTIVE_AFTER_S - 1, refersTo: at })).toBe("ahead");
    expect(isRetrospective({ recordedAt: T0 + 30 * 60, refersTo: at })).toBe(false);
    expect(isRetrospective({ recordedAt: T0 + 10 * H, refersTo: at })).toBe(true);
  });

  it("lists an entry about a moment at a range's first second, and not at its end", () => {
    const moment = { refersTo: { start: T0, end: T0 } };
    expect(logInRange(moment, { start: T0, end: T0 + 60 })).toBe(true);
    expect(logInRange(moment, { start: T0 - 60, end: T0 })).toBe(false);
    expect(logInRange({ refersTo: { start: T0 - 60, end: T0 } }, { start: T0, end: T0 + 60 })).toBe(false);
    expect(logInRange({ refersTo: { start: T0 - 60, end: T0 + 1 } }, { start: T0, end: T0 + 60 })).toBe(true);
  });

  it("names every rating the Log asks for, and turns hyphens into spaces", () => {
    for (const k of ["energy", "focus", "fog", "mood", "alertness", "soreness", "appetite", "effort", "sleep-quality"]) expect(RATING_LABELS[k], k).toMatch(/^[A-Z][a-z ]+ \(0–10\)$/);
    expect(RATING_LABELS["sleep-quality"]).toBe("Sleep quality (0–10)");
    expect(logKeyWords("pins-and-needles")).toBe("Pins and needles");
    const day = parseIsoDate("2026-03-03");
    const frame = { firstDay: day, dates: ["2026-03-03"], columns: {}, info: {} };
    const f = addLogColumns(frame, [
      { at: T0, kind: "symptom", key: "pins-and-needles", value: 3 },
      { at: T0, kind: "tag", key: "late-coffee", value: null },
    ], zone);
    expect(f.info["log.pins-and-needles"]!.label).toBe("Pins and needles (0–10)");
    expect(f.info["log.late-coffee"]!.label).toBe("Late coffee (tag)");
  });

  it("withdraws an entry from lists and the day frame, keeps its history and restores it", async () => {
    const fs = new MemoryFs();
    const store = await LogStore.open(fs, () => T0 + 60);
    const e = await store.add({ kind: "rating", key: "fog", value: 6, refersTo: { start: T0, end: T0 }, lane: "app" });
    const w = await store.withdraw(e.id);
    expect(w).toMatchObject({ version: 2, withdrawn: true });
    expect((await store.withdraw(e.id)).version).toBe(2); // idempotent
    expect(store.list({ start: T0, end: T0 + 60 })).toEqual([]);
    expect(store.all()).toEqual([]);
    await expect(store.edit(e.id, { value: 3 })).rejects.toMatchObject({ code: "invalid_query" });
    // a reopened store reads the withdrawal back
    const again = await LogStore.open(fs, () => T0 + 120);
    expect(again.list({ start: T0, end: T0 + 60 })).toEqual([]);
    expect(again.withdrawnList().map((x) => [x.id, x.version])).toEqual([[e.id, 2]]); // listed to put back in a later visit
    expect(again.withdrawnList({ start: T0 + 60, end: T0 + 120 })).toEqual([]);
    const r = await again.restore(e.id);
    expect(r.version).toBe(3);
    expect("withdrawn" in r).toBe(false);
    expect(again.list({ start: T0, end: T0 + 60 }).map((x) => x.id)).toEqual([e.id]);
    expect(again.withdrawnList()).toEqual([]);
    expect(again.history(e.id).map((x) => [x.version, x.withdrawn ?? false])).toEqual([
      [1, false],
      [2, true],
      [3, false],
    ]);
    await expect(again.edit(e.id, { withdrawn: true } as never)).rejects.toMatchObject({ code: "invalid_query" });
    await expect(again.withdraw("log:404")).rejects.toMatchObject({ code: "not_found" });
  });
});
