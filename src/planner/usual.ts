/**
 * The usual week (PLAN.md 21.2): for each weekday, the median bedtime, wake time and workout
 * slots of the last eight comparable weeks, each with the middle half of the weeks as its spread,
 * so "usual" is visibly a range. A week with a travel day or an "exam" tag is left out unless
 * asked for, and so is a week with fewer than four nights recorded.
 *
 * `usualWeek` is pure; `usualWeekVia` reads what it needs through the core's contract, so the
 * real core and the mock share it.
 */
import type { IsoDate, IsoWeek, MeridianCore, PlanBlock, SleepSession, SnapshotId, Spread, UsualNight, UsualWeek, UsualWorkout, WorkoutSummary } from "../contracts";
import { coreError } from "../util/errors";
import { isoWeekLabel } from "../util/format";
import { median, quantile } from "../util/num";
import { isoDate, isoWeekOf, localDayOf, offsetAt, parseIsoDate, weekdayOf, weekStartOf } from "../util/tz";
import { mondayOf } from "./time";

export const USUAL_WEEKS = 8;
/** How far back to look for comparable weeks. */
export const USUAL_LOOKBACK_WEEKS = 26;
/** Workouts on the same weekday starting within this many minutes of each other are one slot. */
const SLOT_MIN = 90;

export interface UsualInput {
  week: IsoWeek;
  zone: string;
  snapshot: SnapshotId;
  /** The last day with complete data (the day before the export). */
  lastDay: number;
  /** Main sleep sessions, labelled by wake date. */
  sessions: SleepSession[];
  workouts: WorkoutSummary[];
  travelDays: Set<IsoDate>;
  examDays: Set<IsoDate>;
  includeMarked?: boolean;
}

function spread(v: number[], n: number): Spread {
  const s = [...v].sort((a, b) => a - b);
  return { median: median(s), low: quantile(s, 0.25), high: quantile(s, 0.75), n };
}

const minuteOfDay = (zone: string, t: number) => {
  const local = t + offsetAt(zone, t);
  return Math.floor((((local % 86400) + 86400) % 86400) / 60);
};

const round15 = (m: number) => Math.round(m / 15) * 15;

export function usualWeek(i: UsualInput): UsualWeek {
  const target = mondayOf(i.week);
  if (target === null) throw coreError("invalid_query", `"${String(i.week)}" is not an ISO week like 2026-W49.`);
  // the newest week that ends on or before the last complete day and before the target week
  let monday = weekStartOf(Math.min(target - 1, i.lastDay));
  while (monday + 6 > i.lastDay) monday -= 7;

  const byWake = new Map<number, SleepSession[]>();
  for (const s of i.sessions) {
    if (s.kind !== "main") continue;
    const d = parseIsoDate(s.date);
    const list = byWake.get(d) ?? [];
    list.push(s);
    byWake.set(d, list);
  }

  const weeks: number[] = [];
  const excluded: UsualWeek["excluded"] = [];
  const label = (m: number) => {
    const w = isoWeekOf(m);
    return isoWeekLabel(w.isoYear, w.week);
  };
  for (let k = 0; k < USUAL_LOOKBACK_WEEKS && weeks.length < USUAL_WEEKS; k++, monday -= 7) {
    const days = Array.from({ length: 7 }, (_, j) => monday + j);
    const iso = days.map(isoDate);
    if (!i.includeMarked && iso.some((d) => i.travelDays.has(d))) excluded.push({ week: label(monday), reason: "travel" });
    else if (!i.includeMarked && iso.some((d) => i.examDays.has(d))) excluded.push({ week: label(monday), reason: "exam tag" });
    else if (days.filter((d) => byWake.has(d)).length < 4) excluded.push({ week: label(monday), reason: "fewer than four nights recorded" });
    else weeks.push(monday);
  }

  // nights by wake weekday: bedtime from the evening's midnight, wake from the wake day's midnight
  const nights: UsualNight[] = [];
  for (let w = 0; w < 7; w++) {
    const beds: number[] = [];
    const wakes: number[] = [];
    for (const m of weeks) {
      const day = m + w;
      const s = (byWake.get(day) ?? []).sort((a, b) => b.end - b.start - (a.end - a.start))[0];
      if (!s) continue;
      beds.push((localDayOf(i.zone, s.start) - (day - 1)) * 1440 + minuteOfDay(i.zone, s.start));
      wakes.push((localDayOf(i.zone, s.end) - day) * 1440 + minuteOfDay(i.zone, s.end));
    }
    nights.push({ wakeWeekday: w, bedtime: beds.length ? spread(beds, beds.length) : null, wake: wakes.length ? spread(wakes, wakes.length) : null });
  }

  // workout slots by weekday
  const inWeeks = new Set(weeks.flatMap((m) => Array.from({ length: 7 }, (_, j) => m + j)));
  const workouts: UsualWorkout[] = [];
  for (let wd = 0; wd < 7; wd++) {
    const list = i.workouts
      .map((x) => ({ x, day: localDayOf(i.zone, x.start), start: minuteOfDay(i.zone, x.start) }))
      .filter((o) => inWeeks.has(o.day) && weekdayOf(o.day) === wd)
      .sort((a, b) => a.start - b.start);
    const slots: (typeof list)[] = [];
    for (const o of list) {
      const last = slots[slots.length - 1];
      if (last && o.start - last[0]!.start <= SLOT_MIN) last.push(o);
      else slots.push([o]);
    }
    for (const slot of slots) {
      const perWeek = new Map<number, (typeof slot)[number]>();
      for (const o of slot) {
        const wk = o.day - weekdayOf(o.day);
        const have = perWeek.get(wk);
        if (!have || o.x.durationMin > have.x.durationMin) perWeek.set(wk, o);
      }
      const n = perWeek.size;
      if (n < Math.max(2, Math.ceil(weeks.length / 2))) continue;
      const picked = [...perWeek.values()];
      const mode = (f: (o: (typeof picked)[number]) => string) => {
        const c = new Map<string, number>();
        for (const o of picked) c.set(f(o), (c.get(f(o)) ?? 0) + 1);
        return [...c.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0];
      };
      workouts.push({
        weekday: wd,
        activity: mode((o) => o.x.activity),
        label: mode((o) => o.x.label),
        start: spread(picked.map((o) => o.start), n),
        durationMin: spread(picked.map((o) => o.x.durationMin), n),
        weeks: n,
      });
    }
  }

  // the usual week as blocks: seven nights plus the night that ends the Monday after
  const blocks: PlanBlock[] = [];
  for (let w = 0; w < 8; w++) {
    const n = nights[w % 7]!;
    if (!n.bedtime || !n.wake) continue;
    const start = (w - 1) * 1440 + round15(n.bedtime.median);
    const end = w * 1440 + round15(n.wake.median);
    if (end > start) blocks.push({ id: `usual-sleep-${w}`, kind: "sleep", start, end, locked: false, source: "usual" });
  }
  workouts.forEach((u, k) => {
    const start = u.weekday * 1440 + round15(u.start.median);
    blocks.push({ id: `usual-workout-${u.weekday}-${k}`, kind: "workout", start, end: start + Math.max(15, round15(u.durationMin.median)), locked: false, source: "usual", label: u.label, activity: u.activity });
  });

  return { week: i.week, snapshot: i.snapshot, zone: i.zone, fromWeeks: weeks.map(label), excluded, nights, workouts, blocks };
}

/** The usual week through the core's contract (both cores). */
export async function usualWeekVia(core: Pick<MeridianCore, "vault" | "query" | "logs">, week: IsoWeek, o: { includeMarked?: boolean; snapshot?: SnapshotId } = {}): Promise<UsualWeek> {
  const target = mondayOf(week);
  if (target === null) throw coreError("invalid_query", `"${String(week)}" is not an ISO week like 2026-W49.`);
  const [info, settings] = await Promise.all([core.vault.info(), core.vault.settings()]);
  const snapshot = o.snapshot ?? info.head;
  const snap = info.snapshots.find((s) => s.id === snapshot);
  if (!snapshot || !snap) throw coreError("no_snapshot", "There is no import yet, so there is no usual week to start from.");
  const zone = settings.displayZone;
  const lastDay = localDayOf(zone, snap.exportDate) - 1;
  const from = Math.min(target, lastDay + 1) - 7 * (USUAL_LOOKBACK_WEEKS + 1);
  const to = Math.min(target - 1, lastDay);
  const range = { start: from * 86400 - 86400, end: (to + 2) * 86400 };
  const [sessions, workouts, travel, tags] = await Promise.all([
    core.query.sleepSessions({ from: isoDate(from), to: isoDate(to), snapshot }),
    core.query.workouts({ range, snapshot }),
    core.query.events({ range, kinds: ["travel"], snapshot }),
    core.logs.list({ range, kinds: ["tag"] }),
  ]);
  const days = (start: number, end: number) => {
    const out: IsoDate[] = [];
    for (let d = localDayOf(zone, start); d <= localDayOf(zone, Math.max(start, end - 1)); d++) out.push(isoDate(d));
    return out;
  };
  const travelDays = new Set(travel.flatMap((e) => days(e.start, e.end)));
  const examDays = new Set(tags.filter((t) => /^exams?$/i.test(t.key)).flatMap((t) => days(t.refersTo.start, t.refersTo.end)));
  return usualWeek({ week, zone, snapshot, lastDay, sessions, workouts, travelDays, examDays, includeMarked: o.includeMarked });
}
