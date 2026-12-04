/**
 * Apple Calendar through `osascript` (PLAN.md 21.7, X3; NOTES L11), against the stand-in Mac: a
 * fixed script with only the range as arguments, and a refusal reported in plain words.
 */
import { afterEach, describe, expect, it } from "vitest";
import { Commands } from "@/platform/commands";
import { APPLE_CALENDAR_SCRIPT, readAppleCalendar } from "@/platform/calendar";
import { openMacPlatform } from "@/platform/mac";
import { fakeMac, type FakeMac } from "./fake-mac";

const macs: FakeMac[] = [];
afterEach(async () => {
  for (const m of macs.splice(0)) await m.cleanup();
});
async function mac() {
  const m = await fakeMac();
  macs.push(m);
  return m;
}

const T = 1_804_000_000;
const ev = (title: string, start: number, minutes: number, extra: Partial<FakeMac["calendar"]["events"][number]> = {}) => ({ title, location: "", calendar: "Uni", start, end: start + minutes * 60, allDay: false, recurrence: "", ...extra });

describe("Apple Calendar", () => {
  it("runs one fixed script with the range as its only arguments, and returns the events", async () => {
    const m = await mac();
    m.calendar.events = [
      ev("Lecture; rm -rf ~", T + 3600, 60, { location: "Hall $(whoami)" }),
      ev("Old dinner", T - 86400, 90),
      ev("Tutorial", T - 30 * 86400, 60, { recurrence: "FREQ=WEEKLY;BYDAY=TU" }),
      ev("Next year", T + 400 * 86400, 60),
    ];
    const r = await readAppleCalendar(new Commands(m.desktop), { from: T, to: T + 7 * 86400 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.events.map((e) => [e.title, e.location, e.recurrence ?? null])).toEqual([
      ["Lecture; rm -rf ~", "Hall $(whoami)", null],
      ["Tutorial", "", "FREQ=WEEKLY;BYDAY=TU"], // a repeat from before the range comes with its rule
    ]);
    expect(m.spawned).toHaveLength(1);
    expect(m.spawned[0]!.program).toBe("/usr/bin/osascript");
    expect(m.spawned[0]!.args).toEqual(["-l", "JavaScript", "-e", APPLE_CALENDAR_SCRIPT, String(T), String(T + 7 * 86400)]);
  });

  it("says so when macOS refuses Automation, and points to the file instead", async () => {
    const m = await mac();
    m.calendar.refused = true;
    const r = await readAppleCalendar(new Commands(m.desktop), { from: T, to: T + 86400 });
    expect(r).toEqual({ ok: false, reason: "not_allowed", message: "Meridian may not read Calendar. Allow it in System Settings > Privacy & Security > Automation, or import an .ics file instead." });
  });

  it("refuses an unreadable answer or range, and drops events without times", async () => {
    const m = await mac();
    m.programs["/usr/bin/osascript"] = async () => ({ code: 0, stdout: "not json" });
    expect(await readAppleCalendar(new Commands(m.desktop), { from: T, to: T + 86400 })).toMatchObject({ ok: false, reason: "failed" });
    m.programs["/usr/bin/osascript"] = async () => ({ code: 0, stdout: JSON.stringify([{ title: "No time" }, { title: 3, start: T, end: T + 60 }]) });
    const r = await readAppleCalendar(new Commands(m.desktop), { from: T, to: T + 86400 });
    expect(r).toEqual({ ok: true, events: [{ title: "", location: "", calendar: "", start: T, end: T + 60, allDay: false }] });
    expect(await readAppleCalendar(new Commands(m.desktop), { from: T, to: T })).toMatchObject({ ok: false, reason: "failed" });
  });

  it("is on the Mac platform", async () => {
    const m = await mac();
    m.calendar.events = [ev("Shift", T + 7200, 480)];
    const p = (await openMacPlatform(m.desktop))!;
    expect(await p.readCalendar({ from: T, to: T + 86400 })).toMatchObject({ ok: true, events: [{ title: "Shift" }] });
  });
});
