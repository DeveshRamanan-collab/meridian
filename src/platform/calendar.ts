/**
 * Apple Calendar, read only, through `osascript` (PLAN.md 14, 21.7, X3; NOTES L11). The script is
 * a fixed constant and the only arguments are the two instants of the range, so nothing from a
 * calendar or a file name reaches the command line. The first read makes macOS ask whether
 * Meridian may control Calendar (Automation); a refusal is reported, never worked around. An
 * ICS file is the no-permission alternative.
 *
 * Calendar's scripting returns a repeating event once, at its first time, with its repeat rule;
 * the core expands the rule (src/ingest/ics.ts). Everything read is untrusted text: the core
 * checks every event, and the interface shows the words with `textContent`.
 */
import type { CalendarEventInput } from "../contracts/planner";
import type { Commands } from "./commands";

/**
 * JavaScript for Automation, run by `osascript -l JavaScript`. Properties are read in bulk per
 * calendar (one Apple event each), which keeps a busy calendar to a few seconds.
 */
export const APPLE_CALENDAR_SCRIPT = `function run(argv) {
  var from = new Date(Number(argv[0]) * 1000), to = new Date(Number(argv[1]) * 1000);
  var Cal = Application("Calendar");
  var out = [];
  var cals = Cal.calendars();
  for (var i = 0; i < cals.length; i++) {
    var q = cals[i].events.whose({ startDate: { _lessThan: to } });
    var starts = q.startDate(), ends = q.endDate(), titles = q.summary(), places = q.location(), allDay = q.alldayEvent(), rules = q.recurrence(), status = q.status();
    var name = cals[i].name();
    for (var k = 0; k < starts.length; k++) {
      var rule = rules[k] || "";
      if (ends[k] <= from && !rule) continue;
      if (String(status[k]) === "cancelled") continue;
      out.push({ title: String(titles[k] || ""), location: String(places[k] || ""), calendar: String(name || ""), start: starts[k].getTime() / 1000, end: ends[k].getTime() / 1000, allDay: allDay[k] === true, recurrence: String(rule) });
    }
  }
  return JSON.stringify(out);
}`;

export type AppleCalendarResult = { ok: true; events: CalendarEventInput[] } | { ok: false; reason: "not_allowed" | "unavailable" | "failed"; message: string };

/** Reads the events of every calendar that overlap [from, to) or repeat from before it (UTC seconds). */
export async function readAppleCalendar(commands: Commands, range: { from: number; to: number }, o: { timeoutMs?: number } = {}): Promise<AppleCalendarResult> {
  if (!Number.isFinite(range.from) || !Number.isFinite(range.to) || range.to <= range.from) return { ok: false, reason: "failed", message: "The range to read must have a start before its end." };
  let r;
  try {
    r = await commands.run("osascript", ["-l", "JavaScript", "-e", APPLE_CALENDAR_SCRIPT, String(Math.floor(range.from)), String(Math.ceil(range.to))], { timeoutMs: o.timeoutMs ?? 60_000 });
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    return { ok: false, reason: /^ENOENT|EPERM/.test(m) ? "unavailable" : "failed", message: m };
  }
  if (r.code !== 0) {
    // -1743: the person said no (or has not been asked yet) in Privacy & Security > Automation
    if (/-1743|not authori[sz]ed|not allowed/i.test(r.stderr)) return { ok: false, reason: "not_allowed", message: "Meridian may not read Calendar. Allow it in System Settings > Privacy & Security > Automation, or import an .ics file instead." };
    return { ok: false, reason: "failed", message: `Calendar could not be read (osascript exited ${r.code}).` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(r.stdout.trim() || "[]");
  } catch {
    return { ok: false, reason: "failed", message: "Calendar's answer was not readable." };
  }
  if (!Array.isArray(parsed)) return { ok: false, reason: "failed", message: "Calendar's answer was not a list of events." };
  const events: CalendarEventInput[] = [];
  for (const x of parsed as Record<string, unknown>[]) {
    if (!x || typeof x !== "object" || typeof x.start !== "number" || typeof x.end !== "number") continue;
    events.push({
      title: typeof x.title === "string" ? x.title : "",
      location: typeof x.location === "string" ? x.location : "",
      calendar: typeof x.calendar === "string" ? x.calendar : "",
      start: x.start,
      end: x.end,
      allDay: x.allDay === true,
      ...(typeof x.recurrence === "string" && x.recurrence ? { recurrence: x.recurrence } : {}),
    });
  }
  return { ok: true, events };
}
