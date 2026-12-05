/**
 * Plan versus actual (PLAN.md 21.6, A59; NOTES L10). Each day of a saved plan's week becomes
 * three tracks: what you intended (the saved blocks), what was recorded (the main sleep that
 * ended that morning and the workouts that started that day), and how the saved forecast did
 * against the recorded outcome. The saved forecast is read from the saved plan and never
 * recomputed, so a new import or a model update cannot change what it said.
 *
 * `loadActualWeek` reads the recorded week through the contract (both cores); everything else
 * here is pure.
 */
import type {
  DayTable,
  MeridianCore,
  PlanActualDay,
  PlanBlock,
  PlanForecastCheck,
  PlanNightTiming,
  PlanOutcomeCheck,
  PlanSessionTiming,
  PlanSleepAccount,
  PlanVersions,
  PlanVersusActual,
  PlanWorkoutMatch,
  SavedPlan,
  SleepSession,
  SnapshotId,
  UtcSeconds,
  WorkoutSummary,
} from "../contracts";
import { addLogColumns, frameFromDayTable, type DayFrame } from "../engine/frame";
import { formatAmount, formatValue } from "../engine/format";
import { coreError } from "../util/errors";
import { monthName, weekdayName } from "../util/format";
import { civilFromDays, dayStartUtc, isoDate, localDayOf, parseIsoDate, weekdayOf } from "../util/tz";
import { OUTCOMES, planNights, plainLabel } from "./history";
import { dayIndex, elapsed, localMinuteOfDay, mondayOf, planDuration, planUtc } from "./time";

/** A recorded workout that starts this close to the planned one is "as planned". */
export const AS_PLANNED_MIN = 30;

/** The recorded week a saved plan is compared with, read in the plan's zone. */
export interface ActualWeek {
  snapshot: SnapshotId;
  zone: string;
  /** The plan week's Monday (day number). */
  monday: number;
  /** The snapshot's last full day in the plan's zone. */
  lastDay: number;
  /** Main sleep sessions ending in the week. */
  sessions: SleepSession[];
  /** Workouts starting in the week. */
  workouts: WorkoutSummary[];
  /** The outcome columns and your ratings over the week's recorded days; null when none is recorded yet. */
  frame: DayFrame | null;
}

/** Reads the recorded week through the contract (both cores). */
export async function loadActualWeek(core: Pick<MeridianCore, "vault" | "query" | "logs">, q: { week: string; zone: string; snapshot?: SnapshotId; exportDate?: UtcSeconds }): Promise<ActualWeek> {
  const monday = mondayOf(q.week);
  if (monday === null) throw coreError("invalid_query", `"${String(q.week)}" is not an ISO week like 2026-W49.`);
  let snapshot = q.snapshot ?? null;
  let exportDate = q.exportDate;
  // the core's evidence passes a snapshot it is still preparing, with its export date
  if (snapshot === null || exportDate === undefined) {
    const info = await core.vault.info();
    snapshot = q.snapshot ?? info.head;
    const snap = info.snapshots.find((s) => s.id === snapshot);
    if (!snapshot || !snap) throw coreError("no_snapshot", q.snapshot === undefined ? "There is no import yet, so nothing has been recorded to compare the plan with." : `No snapshot ${String(q.snapshot)}.`);
    exportDate = snap.exportDate;
  }
  const zone = q.zone;
  const lastDay = localDayOf(zone, exportDate) - 1;
  const empty: ActualWeek = { snapshot, zone, monday, lastDay, sessions: [], workouts: [], frame: null };
  if (lastDay < monday) return empty;
  const last = Math.min(monday + 6, lastDay);
  const range = { start: dayStartUtc(zone, monday), end: dayStartUtc(zone, last + 1) };
  const available = new Set((await core.query.dayColumns(snapshot)).map((c) => c.id));
  const [sessions, workouts, days, ratings] = await Promise.all([
    // session dates are labelled in the display zone: read a day either side and place them here
    core.query.sleepSessions({ from: isoDate(monday - 1), to: isoDate(last + 1), snapshot }),
    core.query.workouts({ range, snapshot }),
    core.query.days({ from: isoDate(monday), to: isoDate(last), columns: OUTCOMES.filter((c) => !c.startsWith("log.") && available.has(c)), snapshot }),
    core.logs.list({ range, kinds: ["rating"] }),
  ]);
  const frame = addLogColumns(
    frameFromDayTable(days as DayTable),
    ratings.filter((e) => typeof e.value === "number" && Number.isFinite(e.value)).map((e) => ({ at: e.refersTo.start, kind: e.kind, key: e.key, value: e.value as number })),
    zone,
  );
  return {
    ...empty,
    sessions: sessions.filter((s) => s.kind === "main"),
    workouts: workouts.filter((w) => w.start >= range.start && w.start < range.end),
    frame,
  };
}

// ───────────────────────────────────────────────────────────── words

const dayLabel = (day: number) => {
  const c = civilFromDays(day);
  return `${weekdayName(weekdayOf(day)).slice(0, 3)} ${c.day} ${monthName(c.month)}`;
};

const clockText = (m: number) => {
  const x = ((Math.round(m) % 1440) + 1440) % 1440;
  return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
};

const nightWords = (n: PlanNightTiming) => `${clockText(n.bedtime)} to ${clockText(n.wake)} (${planDuration(n.inBedMin)})`;

/** "40 min later", "5 min earlier", "on time". */
const shift = (d: number, later: string, earlier: string) => (d === 0 ? "on time" : `${planDuration(d)} ${d > 0 ? later : earlier}`);

const amount = (o: { outcome: string; unit: PlanForecastCheck["unit"] }, v: number) => `${formatAmount(o.outcome, o.unit, v)}${o.unit === "score" ? " points" : ""}`;

const rd = (x: number) => Math.round(x * 100) / 100;

// ───────────────────────────────────────────────────────────── the three tracks

/** The plan minute of an instant (wall clock from the plan week's Monday). */
const planMinuteOf = (zone: string, monday: number, t: number) => (localDayOf(zone, t) - monday) * 1440 + localMinuteOfDay(zone, t);

/** The longest main sleep ending on `day`, if any. */
function recordedSession(a: ActualWeek, day: number): SleepSession | undefined {
  return a.sessions.filter((x) => localDayOf(a.zone, x.end - 1) === day).sort((x, y) => y.end - y.start - (x.end - x.start) || x.start - y.start)[0];
}

function recordedNight(a: ActualWeek, day: number): PlanNightTiming | null {
  const s = recordedSession(a, day);
  if (!s) return null;
  return {
    bedtime: (localDayOf(a.zone, s.start) - (day - 1)) * 1440 + localMinuteOfDay(a.zone, s.start),
    wake: (localDayOf(a.zone, s.end) - day) * 1440 + localMinuteOfDay(a.zone, s.end),
    inBedMin: Math.round((s.end - s.start) / 60),
  };
}

function plannedWorkouts(p: SavedPlan, monday: number, i: number): PlanSessionTiming[] {
  return p.blocks
    .filter((b: PlanBlock) => b.kind === "workout" && dayIndex(b.start) === i)
    .sort((x, y) => x.start - y.start || x.id.localeCompare(y.id))
    .map((b) => ({ id: b.id, label: b.label ?? "Workout", start: b.start, end: b.end, minutes: elapsed(p.zone, monday, b.start, b.end) }));
}

function recordedWorkouts(a: ActualWeek, day: number): (PlanSessionTiming & { startUtc: number })[] {
  return a.workouts
    .filter((w) => localDayOf(a.zone, w.start) === day)
    .sort((x, y) => x.start - y.start || x.id.localeCompare(y.id))
    .map((w) => ({ id: w.id, label: w.label, start: planMinuteOf(a.zone, a.monday, w.start), end: planMinuteOf(a.zone, a.monday, w.end), minutes: Math.round((w.end - w.start) / 60), startUtc: w.start }));
}

/** Pairs planned and recorded workouts on one day, closest start first. */
function matchWorkouts(p: SavedPlan, monday: number, planned: PlanSessionTiming[], recorded: (PlanSessionTiming & { startUtc: number })[]): PlanWorkoutMatch[] {
  const pairs: { i: number; j: number; d: number }[] = [];
  planned.forEach((b, i) => recorded.forEach((w, j) => pairs.push({ i, j, d: Math.round((w.startUtc - planUtc(p.zone, monday, b.start)) / 60) })));
  pairs.sort((x, y) => Math.abs(x.d) - Math.abs(y.d) || x.i - y.i || x.j - y.j);
  const usedP = new Set<number>();
  const usedR = new Set<number>();
  const out: PlanWorkoutMatch[] = [];
  const strip = ({ startUtc: _s, ...w }: PlanSessionTiming & { startUtc: number }): PlanSessionTiming => w;
  for (const { i, j, d } of pairs) {
    if (usedP.has(i) || usedR.has(j)) continue;
    usedP.add(i);
    usedR.add(j);
    const b = planned[i]!;
    const w = recorded[j]!;
    const status = Math.abs(d) <= AS_PLANNED_MIN ? "as_planned" : "moved";
    const when = d === 0 ? "at the planned time" : `${planDuration(d)} ${d > 0 ? "later" : "earlier"}`;
    out.push({ status, planned: b, actual: strip(w), startDiffMin: d, text: `${b.label} planned ${clockText(b.start)} to ${clockText(b.end)}: recorded ${w.label} ${clockText(w.start)} to ${clockText(w.end)} (${planDuration(w.minutes)}), ${when}.` });
  }
  planned.forEach((b, i) => {
    if (!usedP.has(i)) out.push({ status: "skipped", planned: b, actual: null, startDiffMin: null, text: `${b.label} planned ${clockText(b.start)} to ${clockText(b.end)}: no workout recorded that day.` });
  });
  recorded.forEach((w, j) => {
    if (!usedR.has(j)) out.push({ status: "unplanned", planned: null, actual: strip(w), startDiffMin: null, text: `${w.label} ${clockText(w.start)} to ${clockText(w.end)} (${planDuration(w.minutes)}) was not planned.` });
  });
  const at = (m: PlanWorkoutMatch) => (m.planned ?? m.actual)!.start;
  return out.sort((x, y) => at(x) - at(y));
}

function frameValue(frame: DayFrame | null, id: string, day: number): number | null {
  const col = frame?.columns[id];
  const r = frame ? day - frame.firstDay : -1;
  const v = col && r >= 0 && r < col.length ? col[r]! : NaN;
  return Number.isFinite(v) ? v : null;
}

/** The saved forecast's estimates for day `i`, each against the recorded outcome. */
function forecastChecks(p: SavedPlan, a: ActualWeek, i: number, recorded: boolean): PlanForecastCheck[] {
  const out: PlanForecastCheck[] = [];
  for (const o of p.forecast?.outcomes ?? []) {
    const f = o.days[i];
    if (!f || f.estimate === null || f.low === null || f.high === null) continue;
    const info = { outcome: o.outcome, unit: o.unit };
    const actual = recorded ? frameValue(a.frame, o.outcome, a.monday + i) : null;
    const error = actual === null ? null : rd(actual - f.estimate);
    const inside = actual === null ? null : actual >= f.low && actual <= f.high;
    const said = `${plainLabel(o)}: forecast ${formatValue(o.outcome, o.unit, f.estimate)} (${formatValue(o.outcome, o.unit, f.low)} to ${formatValue(o.outcome, o.unit, f.high)})`;
    const text =
      !recorded ? `${said}; not recorded yet.`
      : actual === null ? `${said}; not recorded that day.`
      : `${said}, recorded ${formatValue(o.outcome, o.unit, actual)}: ${error === 0 ? "exactly as forecast" : `${amount(info, error!)} ${error! > 0 ? "above" : "below"}`}, ${inside ? "inside" : "outside"} the 80% range.`;
    out.push({ outcome: o.outcome, label: o.label, unit: o.unit, estimate: f.estimate, low: f.low, high: f.high, actual, error, inside, text });
  }
  return out;
}

function dayOf(p: SavedPlan, a: ActualWeek, i: number, nights: ReturnType<typeof planNights>): PlanActualDay {
  const day = a.monday + i;
  const recorded = day <= a.lastDay;
  const f = nights[i];
  const intended = { night: f ? { bedtime: f.bedtime, wake: f.wake, inBedMin: f.inBedMin } : null, workouts: plannedWorkouts(p, a.monday, i) };
  const forecast = forecastChecks(p, a, i, recorded);
  const parts: string[] = [];
  if (!recorded) {
    parts.push(intended.night ? `planned in bed ${nightWords(intended.night)}` : "no night planned");
    if (intended.workouts.length) parts.push(`planned ${intended.workouts.map((w) => `${w.label} at ${clockText(w.start)}`).join(", ")}`);
    return {
      date: isoDate(day),
      status: "not_yet",
      intended,
      actual: null,
      bedtimeDiffMin: null,
      wakeDiffMin: null,
      inBedDiffMin: null,
      nightAsPlanned: null,
      sleep: { plannedInBedMin: intended.night?.inBedMin ?? null, recordedInBedMin: null, asleepMin: null, unaccountedMin: null },
      workouts: [],
      forecast,
      text: [`${dayLabel(day)}: ${parts.join("; ")}; not recorded yet.`, ...forecast.map((c) => c.text)].join(" "),
    };
  }
  const rec = recordedWorkouts(a, day);
  const actual = { night: recordedNight(a, day), workouts: rec.map(({ startUtc: _s, ...w }) => w) };
  const both = intended.night && actual.night;
  const bedtimeDiffMin = both ? actual.night!.bedtime - intended.night!.bedtime : null;
  const wakeDiffMin = both ? actual.night!.wake - intended.night!.wake : null;
  const inBedDiffMin = both ? actual.night!.inBedMin - intended.night!.inBedMin : null;
  if (intended.night && actual.night) {
    parts.push(`planned in bed ${nightWords(intended.night)}, recorded ${nightWords(actual.night)}: lights-out ${shift(bedtimeDiffMin!, "later", "earlier")}, up ${shift(wakeDiffMin!, "later", "earlier")}`);
  } else if (intended.night) {
    parts.push(`planned in bed ${nightWords(intended.night)}; no main sleep recorded`);
  } else if (actual.night) {
    parts.push(`no night planned; recorded in bed ${nightWords(actual.night)}`);
  } else {
    parts.push("no night planned or recorded");
  }
  const workouts = matchWorkouts(p, a.monday, intended.workouts, rec);
  const text = [`${dayLabel(day)}: ${parts.join("; ")}.`, ...workouts.map((w) => w.text), ...forecast.map((c) => c.text)].join(" ");
  const nightAsPlanned = both ? Math.abs(bedtimeDiffMin!) <= AS_PLANNED_MIN && Math.abs(wakeDiffMin!) <= AS_PLANNED_MIN : null;
  const sleep = sleepAccount(intended.night, recordedSession(a, day));
  return { date: isoDate(day), status: "recorded", intended, actual, bedtimeDiffMin, wakeDiffMin, inBedDiffMin, nightAsPlanned, sleep, workouts, forecast, text };
}

/**
 * A night's four quantities (A13). Recorded time in bed is the main sleep's span, the same span
 * the night's timing uses; asleep is the session's own estimate; unaccounted is the difference,
 * never below zero.
 */
function sleepAccount(planned: PlanNightTiming | null, s: SleepSession | undefined): PlanSleepAccount {
  const recordedInBedMin = s ? Math.round((s.end - s.start) / 60) : null;
  const asleepMin = s && s.asleepMin !== null ? Math.round(s.asleepMin) : null;
  const unaccountedMin = recordedInBedMin !== null && asleepMin !== null ? Math.max(0, recordedInBedMin - asleepMin) : null;
  return { plannedInBedMin: planned?.inBedMin ?? null, recordedInBedMin, asleepMin, unaccountedMin };
}

/** The week's sleep opportunity over its recorded days, each quantity summed where it exists. */
function weekSleep(days: PlanActualDay[]): PlanVersusActual["sleep"] {
  const rec = days.filter((d) => d.status === "recorded");
  if (!rec.length) return null;
  const sum = (k: keyof PlanSleepAccount) => {
    const xs = rec.map((d) => d.sleep[k]).filter((v): v is number => v !== null);
    return xs.length ? xs.reduce((s, v) => s + v, 0) : null;
  };
  const nights = rec.filter((d) => d.sleep.plannedInBedMin !== null && d.sleep.recordedInBedMin !== null && d.sleep.asleepMin !== null).length;
  const w = { plannedInBedMin: sum("plannedInBedMin"), recordedInBedMin: sum("recordedInBedMin"), asleepMin: sum("asleepMin"), unaccountedMin: sum("unaccountedMin") };
  const n = rec.length;
  const parts = [
    w.plannedInBedMin === null ? "no time in bed planned" : `planned in bed ${planDuration(w.plannedInBedMin)}`,
    w.recordedInBedMin === null ? "no main sleep recorded" : `recorded in bed ${planDuration(w.recordedInBedMin)}`,
  ];
  if (w.asleepMin !== null) parts.push(`recorded asleep ${planDuration(w.asleepMin)} (the watch's estimate)`);
  if (w.unaccountedMin !== null) parts.push(`${planDuration(w.unaccountedMin)} in bed not recorded as asleep`);
  const list = `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return { ...w, nights, text: `Sleep opportunity over the ${n} recorded ${n === 1 ? "day" : "days"}: ${list}.` };
}

/** How each outcome's saved forecasts did over the week's recorded days. */
function outcomeChecks(p: SavedPlan, days: PlanActualDay[]): PlanOutcomeCheck[] {
  const out: PlanOutcomeCheck[] = [];
  for (const o of p.forecast?.outcomes ?? []) {
    if (!o.days.some((d) => d.estimate !== null)) continue;
    const checks = days.flatMap((d) => d.forecast.filter((c) => c.outcome === o.outcome && c.error !== null).map((c) => ({ ...c, kept: d.nightAsPlanned === true })));
    const n = checks.length;
    const inside = checks.filter((c) => c.inside).length;
    const daysAsPlanned = checks.filter((c) => c.kept).length;
    const insideAsPlanned = checks.filter((c) => c.kept && c.inside).length;
    const kept = daysAsPlanned < n ? ` (${daysAsPlanned ? `${insideAsPlanned} of the ${daysAsPlanned} ${daysAsPlanned === 1 ? "night" : "nights"} kept to the plan` : "no night was kept to the plan, and the forecast assumed it would be"})` : "";
    const meanAbsError = n ? rd(checks.reduce((s, c) => s + Math.abs(c.error!), 0) / n) : null;
    const bias = n ? rd(checks.reduce((s, c) => s + c.error!, 0) / n) : null;
    const info = { outcome: o.outcome, unit: o.unit };
    const text = n
      ? `${plainLabel(o)}: ${inside} of ${n} recorded ${n === 1 ? "day" : "days"} inside the saved 80% range${kept}; the forecast missed by ${amount(info, meanAbsError!)} on average${bias === 0 ? "" : `, and outcomes ran ${amount(info, bias!)} ${bias! > 0 ? "above" : "below"} it`}.`
      : `${plainLabel(o)}: no recorded day to check the saved forecast against yet.`;
    out.push({ outcome: o.outcome, label: o.label, unit: o.unit, days: n, inside, meanAbsError, bias, daysAsPlanned, insideAsPlanned, text });
  }
  return out;
}

/**
 * Plan versus actual for a saved plan and the recorded week. `now` holds the code's current
 * stamps, to say when the forecast was made by an earlier model. Pure.
 */
export function planVersusActual(p: SavedPlan, a: ActualWeek, now: Pick<PlanVersions, "planner" | "forecast">): PlanVersusActual {
  const nights = planNights(p.week, p.zone, p.blocks);
  const days = Array.from({ length: 7 }, (_, i) => dayOf(p, a, i, nights));
  const outcomes = outcomeChecks(p, days);
  const modelChanged = p.versions.forecast !== now.forecast || p.versions.planner !== now.planner;
  const sleep = weekSleep(days);
  const lines: string[] = [];
  const compared = days.filter((d) => d.bedtimeDiffMin !== null);
  const plannedRecorded = days.filter((d) => d.status === "recorded" && d.intended.night);
  if (compared.length) {
    const kept = compared.filter((d) => d.nightAsPlanned).length;
    const mean = Math.round(compared.reduce((s, d) => s + d.bedtimeDiffMin!, 0) / compared.length);
    const missing = plannedRecorded.length - compared.length;
    lines.push(
      `Nights: kept to the plan (lights-out and waking within ${AS_PLANNED_MIN} minutes) on ${kept} of ${compared.length} recorded ${compared.length === 1 ? "night" : "nights"}; lights-out was ${mean === 0 ? "on time on average" : `${planDuration(mean)} ${mean > 0 ? "later" : "earlier"} than planned on average`}${missing ? `; ${missing} planned ${missing === 1 ? "night has" : "nights have"} no main sleep recorded` : ""}.`,
    );
  } else if (plannedRecorded.length) {
    lines.push(`Nights: no main sleep was recorded on the ${plannedRecorded.length} planned ${plannedRecorded.length === 1 ? "night" : "nights"} so far.`);
  }
  const matches = days.flatMap((d) => d.workouts);
  const plannedSoFar = matches.filter((m) => m.planned).length;
  if (plannedSoFar || matches.length) {
    const count = (s: PlanWorkoutMatch["status"]) => matches.filter((m) => m.status === s).length;
    const done = count("as_planned") + count("moved");
    const extra = [count("moved") ? `${count("moved")} at another time` : "", count("unplanned") ? `${count("unplanned")} not planned` : ""].filter(Boolean);
    lines.push(`Workouts: ${done} of ${plannedSoFar} planned ${plannedSoFar === 1 ? "was" : "were"} recorded${extra.length ? ` (${extra.join("; ")})` : ""}.`);
  }
  if (sleep) lines.push(sleep.text);
  for (const o of outcomes) lines.push(o.text);
  if (!p.forecast) lines.push(`No forecast was saved with this plan: ${p.withheld ?? "there was nothing to read"}`.replace(/\.?$/, "."));
  if (modelChanged) lines.push("The forecast is shown as it was saved; the model has changed since.");
  const notYet = days.filter((d) => d.status === "not_yet");
  if (notYet.length === 7) lines.push(`Nothing in this week has been recorded yet; the import read ends ${dayLabel(a.lastDay)}.`);
  else if (notYet.length) {
    const first = dayLabel(parseIsoDate(notYet[0]!.date));
    lines.push(`${notYet.length === 1 ? `${first} is` : `The days from ${first} are`} after the import read, which ends ${dayLabel(a.lastDay)}.`);
  }
  return { saved: p.id, scenarioId: p.scenarioId, title: p.title, week: p.week, zone: p.zone, savedAt: p.savedAt, snapshot: a.snapshot, recordedThrough: isoDate(a.lastDay), modelChanged, days, outcomes, sleep, lines };
}
