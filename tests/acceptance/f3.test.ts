/**
 * F3 acceptance tests (PLAN.md section 30, F3 "Ship the What if? planner"), run against the real
 * core through its contract (`MeridianCore`) on the patterns world: 220 days of sleep, workouts and
 * ratings, so the history and forecast panels have a realistic person to read. The plan week is
 * the week after the export, the first week a plan is for. The interface thread checks the same
 * flows on screen.
 *
 * The four demonstrations F3 needs before it closes are here too, except the two that are import
 * behaviour and already F1's: the exact duplicate re-import (F1 test 3) and the corrected
 * historical night (F1 test 5).
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { MeridianCore, PlanBlock } from "@/contracts";
import { MemoryFs } from "@/store/fs";
import { sha256Hex } from "@/util/sha256";
import { isoDate, isoWeekOf, localDayOf, weekStartOf } from "@/util/tz";
import { openMeridian } from "@/workers/core/meridian";
import { generate, type Generated } from "../../tools/generate/index";

const ZONE = "Australia/Sydney";
const at = (d: number, h: number, m = 0) => d * 1440 + h * 60 + m; // plan minute: day 0 is the plan week's Monday
const sleep = (id: string, start: number, end: number): PlanBlock => ({ id, kind: "sleep", start, end, locked: false, source: "you" });

let g: Generated;
let fs: MemoryFs;
let core: MeridianCore;
let clock = 0;
let week: string;
let monday: number;
let lastDay: number;

beforeAll(async () => {
  g = generate("patterns", 0, { format: "zip", seed: 7 });
  await new Promise((r) => setTimeout(r, 0));
  fs = new MemoryFs();
  clock = g.truth.snapshot.exportDate + 3600;
  core = await openMeridian({ fs, now: () => clock, zone: ZONE });
  const r = await core.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(g.bytes)]), name: "export.zip" }).done;
  expect(r.outcome).toBe("published");
  for (const l of g.truth.logs) if (l.time < g.truth.snapshot.exportDate) await core.logs.add({ kind: l.kind, key: l.name, value: l.value, lane: "app", refersTo: { start: l.time, end: l.time } });
  lastDay = localDayOf(ZONE, g.truth.snapshot.exportDate) - 1;
  monday = weekStartOf(lastDay + 1) + 7;
  const w = isoWeekOf(monday);
  week = `${w.isoYear}-W${String(w.week).padStart(2, "0")}`;
}, 180_000);

describe("F3 acceptance", () => {
  it("1. the four-night example adds exactly 3 h 00 min, history shows comparable nights, and the forecast shows a gated interval or says what to log", async () => {
    // lights-out at 1:00 am every night with a 9:00 am wake; four nights move to 12:15 am
    const base = [0, 1, 2, 3, 4, 5, 6].map((d) => sleep(`night-${d}`, at(d, 1), at(d, 9)));
    const plan = base.map((b, d) => (d >= 1 && d <= 4 ? { ...b, start: at(d, 0, 15) } : b));
    const a = await core.planner.arithmetic({ week, blocks: plan, base });
    expect(a.sleepChangeMin).toBe(180);
    expect(a.nights.map((n) => n.changeMin)).toEqual([0, 45, 45, 45, 45, 0, 0]);
    expect(a.lines).toContain("Change = +3 h 00 min (45 min × 4 nights).");
    expect(a.blocked).toBe(false);

    const h = await core.planner.history({ week, blocks: plan, base });
    expect(h.changedNights).toEqual(a.nights.filter((n) => n.changeMin !== 0).map((n) => n.date));
    for (const n of h.nights.filter((x) => x.changed)) {
      expect(n.outsideExperience).toBe(false);
      expect(n.analogues.length).toBeGreaterThan(0);
      for (const x of n.analogues) expect(x.date <= isoDate(lastDay)).toBe(true);
    }

    const f = await core.planner.forecast({ week, blocks: plan, base });
    expect(f.outcomes.length).toBeGreaterThan(0);
    const shown = f.outcomes.filter((o) => o.gate.passed);
    const held = f.outcomes.filter((o) => !o.gate.passed);
    expect(shown.length).toBeGreaterThan(0); // time asleep follows the time in bed in this world
    for (const o of shown) {
      for (const i of [1, 2, 3, 4]) {
        const d = o.days[i]!;
        if (d.estimate === null) continue;
        expect(d.low! <= d.estimate && d.estimate <= d.high!).toBe(true);
      }
    }
    for (const o of held) {
      expect(o.days).toEqual([]);
      expect(o.whatToLog !== null || o.gate.reason === "no_skill").toBe(true);
      expect(o.text.length).toBeGreaterThan(0);
    }
  });

  it("2. a move that collides with the gym commute shows the collision before any benefit", async () => {
    const u = await core.planner.usualWeek(week);
    // Wednesday's gym at 6:30 pm, with 20 minutes of travel each way
    const gym: PlanBlock = { id: "gym", kind: "workout", start: at(2, 18, 30), end: at(2, 19, 30), bufferBefore: 20, bufferAfter: 20, locked: true, source: "you", label: "Gym" };
    const study: PlanBlock = { id: "study", kind: "study", start: at(2, 16), end: at(2, 18), locked: false, source: "you" };
    const before = [...u.blocks.filter((b) => b.kind === "sleep"), gym, study];
    const ok = await core.planner.arithmetic({ week, blocks: before, base: before });
    expect(ok.blocked).toBe(false);
    // study moved half an hour later now runs into the travel to the gym
    const moved = before.map((b) => (b.id === "study" ? { ...b, start: at(2, 16, 30), end: at(2, 18, 30) } : b));
    const a = await core.planner.arithmetic({ week, blocks: moved, base: before });
    expect(a.blocked).toBe(true);
    expect(a.conflicts).toEqual([expect.objectContaining({ kind: "buffer", minutes: 20, locked: true })]);
    expect(a.lines[0]).toBe(a.conflicts[0]!.text);
    expect(a.lines[0]).toMatch(/^The time needed around Study and Gym \(travel, changing\) overlaps by 20 min/);
    const benefit = a.lines.findIndex((l) => l.startsWith("Sleep opportunity"));
    expect(benefit).toBeGreaterThan(0);
  });

  it("3. a cross-midnight shift computes correctly, from the calendar and across a daylight-saving change", async () => {
    // a night shift from Friday 10 pm to Saturday 6 am, imported from a calendar file
    const ymd = (d: number, hh: string) => `${isoDate(monday + d).replace(/-/g, "")}T${hh}0000`;
    const ics = ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "SUMMARY:Night shift", `DTSTART;TZID=${ZONE}:${ymd(4, "22")}`, `DTEND;TZID=${ZONE}:${ymd(5, "06")}`, "END:VEVENT", "END:VCALENDAR"].join("\r\n");
    const c = await core.planner.calendarWeek({ week, source: { kind: "ics", text: ics } });
    expect(c.blocks).toEqual([{ id: "cal-1", kind: "shift", start: at(4, 22), end: at(5, 6), locked: true, source: "calendar", label: "Shift" }]);
    const a = await core.planner.arithmetic({ week, blocks: c.blocks });
    expect(a.totals.shift).toBe(480);
    expect(a.days[4]!.freeMin).toBe(1440 - 120);
    expect(a.days[5]!.freeMin).toBe(1440 - 360);
    // the night Sydney's clocks go back (Sunday 4 April 2027, 3 am to 2 am) the same shift is 9 hours
    const dst = await core.planner.arithmetic({ week: "2027-W13", blocks: [{ id: "s", kind: "shift", start: at(5, 22), end: at(6, 6), locked: true, source: "you" }], zone: ZONE });
    expect(dst.totals.shift).toBe(540);
    expect(dst.days[6]!.freeMin).toBe(25 * 60 - 7 * 60);
  });

  it("4. two simultaneous commitments are flagged, from the calendar as from a drag", async () => {
    const ymd = (d: number, hh: string, mm = "00") => `${isoDate(monday + d).replace(/-/g, "")}T${hh}${mm}00`;
    const ev = (title: string, s: string, e: string) => ["BEGIN:VEVENT", `SUMMARY:${title}`, `DTSTART;TZID=${ZONE}:${s}`, `DTEND;TZID=${ZONE}:${e}`, "END:VEVENT"];
    const ics = ["BEGIN:VCALENDAR", ...ev("Dentist", ymd(3, "10"), ymd(3, "11")), ...ev("Group project meeting", ymd(3, "10", "30"), ymd(3, "11", "30")), "END:VCALENDAR"].join("\r\n");
    const c = await core.planner.calendarWeek({ week, source: { kind: "ics", text: ics } });
    const u = await core.planner.usualWeek(week);
    const a = await core.planner.arithmetic({ week, blocks: [...u.blocks, ...c.blocks], base: u.blocks });
    expect(a.blocked).toBe(true);
    expect(a.conflicts).toEqual([expect.objectContaining({ a: "cal-1", b: "cal-2", kind: "overlap", minutes: 30, locked: true })]);
    expect(a.lines[0]).toBe("Appointment (Thu 10:00\u2009am–11:00\u2009am) overlaps Commitment (Thu 10:30\u2009am–11:30\u2009am) by 30 min.");
  });

  it("5. a scenario outside your experience shows its calculable effects and lists unsupported outcomes, with no invented estimate (the empty-state demonstration)", async () => {
    const u = await core.planner.usualWeek(week);
    // eighteen hours in bed from Wednesday 6 pm
    const plan = u.blocks.filter((b) => b.id !== "usual-sleep-3").concat([sleep("long", at(2, 18), at(3, 12))]);
    const a = await core.planner.arithmetic({ week, blocks: plan, base: u.blocks });
    expect(a.nights[3]!.inBedMin).toBe(18 * 60);
    expect(a.sleepChangeMin).not.toBeNull();
    const h = await core.planner.history({ week, blocks: plan, base: u.blocks });
    expect(h.nights[3]).toMatchObject({ changed: true, outsideExperience: true, outlook: [] });
    expect(h.unsupported).toEqual(h.outcomes.map((o) => o.label));
    expect(h.lines[0]).toMatch(/^Outside your experience/);
    const f = await core.planner.forecast({ week, blocks: plan, base: u.blocks });
    for (const o of f.outcomes) if (o.days.length) expect(o.days[3]).toMatchObject({ estimate: null, low: null, high: null, withheld: "outside your experience" });
  });

  it("6. a future scenario never edits historical data: the history hash is identical before and after", async () => {
    const history = async () => {
      const files = [...fs.files].filter(([p]) => !p.startsWith("stores/plans/") && !p.startsWith("journal/")).sort(([a], [b]) => a.localeCompare(b));
      const days = await core.query.days({ from: g.truth.days[0]!.date, to: isoDate(lastDay) });
      const rows = Object.entries(days.columns).map(([k, v]) => `${k}:${Array.from(v as ArrayLike<number>).join(",")}`);
      const text = files.map(([p, b]) => `${p}=${sha256Hex(b)}`).join("\n") + "\n" + rows.join("\n");
      return sha256Hex(new TextEncoder().encode(text));
    };
    const before = await history();
    const infoBefore = await core.vault.info();
    const u = await core.planner.usualWeek(week);
    const plan = u.blocks.map((b) => (b.kind === "sleep" ? { ...b, start: b.start - 30, source: "you" as const } : b));
    const s = await core.planner.save({ title: "Earlier nights", week, base: "usual", blocks: plan, baseBlocks: u.blocks, constraints: [{ type: "noOverlap" }], priorities: [{ kind: "sleep_opportunity", weight: 1 }] });
    await core.planner.history({ week, blocks: plan, base: u.blocks });
    await core.planner.forecast({ week, blocks: plan, base: u.blocks });
    await core.planner.minimumChange({ week, blocks: u.blocks, goal: { type: "sleepOpportunity", addMin: 120, maxPerNightMin: 30 } });
    await core.planner.frontier({ week, blocks: plan });
    await core.planner.setCalendarRules([{ field: "title", contains: "standup", category: "shift" }]);
    clock += 60;
    const saved = await core.planner.saveForWeek({ id: s.id });
    await core.planner.versusActual({ saved: saved.id });
    await core.planner.archive(s.id);
    expect(await history()).toBe(before);
    expect((await core.vault.info()).snapshots).toEqual(infoBefore.snapshots);
    // the planner wrote only its own files
    expect([...fs.files.keys()].filter((p) => p.startsWith("stores/plans/")).length).toBeGreaterThan(0);
  }, 120_000);
});
