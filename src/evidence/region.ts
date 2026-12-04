/**
 * Soreness region history (PLAN.md 15, A3): a body region's pins grouped into episodes, the
 * sessions near each one and the time to the next symptom-free pin (NOTES V8).
 *
 * - An episode starts at a pin with intensity above 0 and ends at the first later pin of the same
 *   region with intensity 0. A pin more than `REGION_EPISODE_GAP_DAYS` after the episode's last
 *   pin starts a new episode, and the old one stays unresolved: nothing says when it eased.
 * - Sessions are workouts from Health, and strength or climbing entries from the Log, that
 *   started in the 72 hours before the first pin or during the episode. A Log entry at the same
 *   time as a workout is the same session: its words become the workout's `detail`.
 * - Nothing here says which muscle a session loaded. A workout label cannot, so the history says
 *   so (`note`) and lists sessions by time only.
 *
 * Plain TypeScript, no DOM.
 */
import { logKeyWords } from "../engine/frame";
import type { LogEntry, RegionEpisode, RegionHistory, RegionSession, WorkoutSummary } from "../contracts/types";
import { formatClock, formatDuration, monthName, weekdayName } from "../util/format";
import { utcToLocal } from "../util/tz";

export const REGION_EPISODE_GAP_DAYS = 7;
export const REGION_SESSION_WINDOW_H = 72;
export const REGION_NOTE = "A workout label cannot tell which muscle was loaded.";

export interface RegionHistoryInput {
  region: string;
  /** The region's name as the Atlas shows it; the text says "this region" without one. */
  label?: string;
  zone: string;
  /** Current, not withdrawn soreness entries (any region; filtered here). */
  pins: LogEntry[];
  /** Current, not withdrawn strength and climbing entries. */
  logSessions: LogEntry[];
  workouts: WorkoutSummary[];
}

/** "Tue 3 Mar 18:30" in the zone. */
function when(zone: string, t: number): string {
  const l = utcToLocal(zone, t);
  return `${weekdayName(l.weekday).slice(0, 3)} ${l.day} ${monthName(l.month)} ${formatClock(l.hour * 60 + l.minute)}`;
}

const round1 = (x: number) => Math.round(x * 10) / 10;

function days(d: number): string {
  return `${d === Math.round(d) ? String(d) : d.toFixed(1)} ${d === 1 ? "day" : "days"}`;
}

/** The time a session counts as: a workout's own, or the Log entry's refersTo. */
function sessionsOf(workouts: WorkoutSummary[], logs: LogEntry[]): Omit<RegionSession, "hoursBefore">[] {
  const out: Omit<RegionSession, "hoursBefore">[] = workouts.map((w) => ({
    id: w.id,
    source: "workout",
    label: w.label,
    start: w.start,
    end: w.end,
    minutes: Math.round((w.end - w.start) / 60),
  }));
  const byStart = [...out].sort((a, b) => a.start - b.start);
  for (const e of logs) {
    if (e.kind !== "strength" && e.kind !== "climb") continue;
    const { start, end } = e.refersTo;
    const words = typeof e.value === "string" && e.value.trim() ? e.value.trim() : e.note?.trim() || undefined;
    // the same session: a workout that overlaps the entry (or holds its moment)
    const same = byStart.find((w) => w.logId === undefined && (end > start ? w.start < end && w.end > start : w.start <= start && w.end > start));
    if (same) {
      same.logId = e.id;
      if (words) same.detail = words;
      continue;
    }
    out.push({ id: e.id, source: "log", label: logKeyWords(e.key), ...(words ? { detail: words } : {}), start, end, minutes: Math.round((end - start) / 60) });
  }
  return out.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
}

export function regionHistory(q: RegionHistoryInput): RegionHistory {
  const pins = q.pins
    .filter((e) => e.kind === "soreness" && e.pin?.region === q.region && !e.withdrawn)
    .sort((a, b) => a.refersTo.start - b.refersTo.start || a.recordedAt - b.recordedAt || (a.id < b.id ? -1 : 1));
  const groups: { entries: LogEntry[]; resolved: boolean }[] = [];
  let open: { entries: LogEntry[]; resolved: boolean } | null = null;
  for (const p of pins) {
    const intensity = p.pin!.intensity;
    if (open && p.refersTo.start - open.entries[open.entries.length - 1]!.refersTo.end > REGION_EPISODE_GAP_DAYS * 86400) open = null;
    if (!open) {
      if (intensity <= 0) continue; // symptom-free with nothing to resolve
      open = { entries: [p], resolved: false };
      groups.push(open);
      continue;
    }
    open.entries.push(p);
    if (intensity <= 0) {
      open.resolved = true;
      open = null;
    }
  }

  const sessions = sessionsOf(q.workouts, q.logSessions);
  const name = q.label?.trim() || "this region";
  const episodes: RegionEpisode[] = groups.map(({ entries, resolved }) => {
    const first = entries[0]!;
    const last = entries[entries.length - 1]!;
    const start = first.refersTo.start;
    const end = last.refersTo.end;
    const resolvedAt = resolved ? last.refersTo.start : null;
    const daysToSymptomFree = resolvedAt === null ? null : round1((resolvedAt - start) / 86400);
    const peakPin = entries.reduce((a, b) => (b.pin!.intensity > a.pin!.intensity ? b : a));
    const peak = peakPin.pin!.intensity;
    const near = sessions
      .filter((s) => s.start >= start - REGION_SESSION_WINDOW_H * 3600 && s.start < Math.max(end, start + 1))
      .map((s) => ({ ...s, hoursBefore: round1((start - s.start) / 3600) }));

    const parts = [`${name[0]!.toUpperCase()}${name.slice(1)}: sore from ${when(q.zone, start)}, peak ${peak} of 10 (${peakPin.pin!.type}).`];
    if (resolvedAt !== null) parts.push(`Symptom-free ${days(daysToSymptomFree!)} later, on ${when(q.zone, resolvedAt)}.`);
    else parts.push(`No symptom-free entry yet; the last pin was ${when(q.zone, last.refersTo.start)}.`);
    const before = near.filter((s) => s.hoursBefore > 0);
    const during = near.filter((s) => s.hoursBefore <= 0);
    const list = (xs: RegionSession[]) => xs.map((s) => `${s.label} ${when(q.zone, s.start)} (${formatDuration(s.minutes)})`).join("; ");
    if (before.length) parts.push(`In the ${REGION_SESSION_WINDOW_H} hours before: ${list(before)}.`);
    else parts.push(`No session in the ${REGION_SESSION_WINDOW_H} hours before.`);
    if (during.length) parts.push(`During: ${list(during)}.`);
    return { start, end, entries: entries.map((e) => structuredClone(e)), peak, resolvedAt, daysToSymptomFree, sessions: near, text: parts.join(" ") };
  });
  return { region: q.region, episodes, windowHours: REGION_SESSION_WINDOW_H, gapDays: REGION_EPISODE_GAP_DAYS, note: REGION_NOTE };
}

/** Checks a `logs.regionHistory` query; both cores call it so they refuse the same queries. */
export function checkRegionQuery(q: unknown): { region: string; label?: string } {
  const x = q as { region?: unknown; label?: unknown } | null | undefined;
  if (!x || typeof x.region !== "string" || !x.region || x.region.length > 80) throw new RangeError("regionHistory needs a region id (text of 1 to 80 characters).");
  if (x.label !== undefined && (typeof x.label !== "string" || x.label.length > 60)) throw new RangeError("A region label is text of at most 60 characters.");
  return { region: x.region, ...(typeof x.label === "string" ? { label: x.label } : {}) };
}

/** The workouts a region history needs: those starting from 72 hours before its first pin to its last pin's end. */
export function regionWorkoutRange(pins: LogEntry[], region: string): { start: number; end: number } | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const e of pins) {
    if (e.kind !== "soreness" || e.pin?.region !== region) continue;
    lo = Math.min(lo, e.refersTo.start);
    hi = Math.max(hi, e.refersTo.end);
  }
  return lo === Infinity ? null : { start: lo - REGION_SESSION_WINDOW_H * 3600, end: hi + 1 };
}
