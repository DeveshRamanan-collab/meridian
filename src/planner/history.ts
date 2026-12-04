/**
 * The planner's history panel (PLAN.md 21.4 and 19.5, A53 and A58). Each planned night becomes a
 * feature vector: lights-out, wake time, real time in bed, and the workout minutes of the day it
 * follows with when the last one ended. Its closest recorded nights of the last year, on a Gower
 * distance with each feature scaled by its robust range, are its analogues, listed with what
 * followed them. A night is outside your experience when even its closest recorded night is
 * further away than past nights usually are from each other (the 95th percentile of each recorded
 * night's distance to its own closest night), and then no estimate is given for it.
 *
 * `loadPlanData` reads history through the contract, so the real core and the mock share it, and
 * `planData` builds what the panels need from it; everything else here is pure.
 */
import type { DayTable, IsoDate, LogEntry, MeridianCore, PlanAnalogue, PlanBlock, PlanHistory, PlanNightFeatures, PlanNightHistory, PlanOutcomeInfo, PlanOutlook, PlanQuery, SleepSession, SnapshotId, WorkoutSummary } from "../contracts";
import { addLogColumns, frameFromDayTable, logKeyWords, RATING_LABELS, type DayFrame } from "../engine/frame";
import { formatValue, lowerFirst } from "../engine/format";
import { gowerDistance, gowerOverlap, robustRange, type GowerFeature } from "../engine/stats/gower";
import { coreError } from "../util/errors";
import { monthName, weekdayName } from "../util/format";
import { median, quantile } from "../util/num";
import { civilFromDays, isoDate, localDayOf, weekdayOf } from "../util/tz";
import { checkBlocks } from "./arithmetic";
import { dayIndex, elapsed, localMinuteOfDay, mondayOf, planDuration } from "./time";

/** How far back analogues and forecasts look. */
export const HISTORY_DAYS = 365;
/** Analogues listed per night. */
export const ANALOGUES = 5;
/** Below this many recorded nights, every night counts as outside your experience. */
export const MIN_NIGHTS = 28;
const THRESHOLD_QUANTILE = 0.95;
const THRESHOLD_FLOOR = 0.05;
/** The outcomes the planner reports, in this order, when they were recorded. */
export const OUTCOMES = ["sleep.asleep", "sleep.efficiency", "hrv.night", "log.fog", "log.energy", "log.mood"] as const;
const DAY_COLUMNS = OUTCOMES.filter((c) => !c.startsWith("log."));
const FEATURE_NAMES = ["bedtime", "wake", "inBedMin", "workoutMin", "workoutEnd"] as const;

/** A night as numbers in `FEATURE_NAMES` order; NaN for a missing value (no workout, so no end time). */
export type NightVector = number[];

export interface PlanData {
  snapshot: SnapshotId;
  /** The vault's display zone: recorded nights are read in it. */
  zone: string;
  /** The first and last wake days of the window. */
  firstDay: number;
  lastDay: number;
  /** Recorded nights by wake day. */
  nights: Map<number, NightVector>;
  /** The day table and your ratings from the day before `firstDay` to `lastDay`. */
  frame: DayFrame;
  /** Outcomes with at least one recorded value in the window. */
  outcomes: PlanOutcomeInfo[];
  /** Ratings the app asks for that were never recorded (for "what to log"). */
  unrecorded: PlanOutcomeInfo[];
  feats: GowerFeature[];
  threshold: number;
  /** Changes whenever history or your ratings change: the cache key. */
  key: string;
}

// ───────────────────────────────────────────────────────────── feature vectors

const toVector = (f: PlanNightFeatures): NightVector => [f.bedtime, f.wake, f.inBedMin, f.workoutMin, f.workoutEnd ?? NaN];

const toFeatures = (v: NightVector): PlanNightFeatures => ({ bedtime: v[0]!, wake: v[1]!, inBedMin: v[2]!, workoutMin: v[3]!, workoutEnd: Number.isFinite(v[4]) ? v[4]! : null });

/**
 * The week's seven planned nights by wake date (Monday first): the longest sleep block ending
 * that day, and the workouts starting the day before. Null when no sleep is planned that night.
 */
export function planNights(week: string, zone: string, blocks: PlanBlock[]): (PlanNightFeatures | null)[] {
  const monday = mondayOf(week);
  if (monday === null) throw new Error(`"${String(week)}" is not an ISO week like 2026-W49.`);
  const out: (PlanNightFeatures | null)[] = [];
  for (let i = 0; i < 7; i++) {
    const sleep = blocks.filter((b) => b.kind === "sleep" && dayIndex(b.end - 1) === i).sort((a, b) => elapsed(zone, monday, b.start, b.end) - elapsed(zone, monday, a.start, a.end) || a.start - b.start)[0];
    if (!sleep) {
      out.push(null);
      continue;
    }
    const workouts = blocks.filter((b) => b.kind === "workout" && dayIndex(b.start) === i - 1);
    out.push({
      bedtime: sleep.start - (i - 1) * 1440,
      wake: sleep.end - i * 1440,
      inBedMin: elapsed(zone, monday, sleep.start, sleep.end),
      workoutMin: workouts.reduce((s, b) => s + elapsed(zone, monday, b.start, b.end), 0),
      workoutEnd: workouts.length ? Math.max(...workouts.map((b) => b.end - (i - 1) * 1440)) : null,
    });
  }
  return out;
}

const sameNight = (a: PlanNightFeatures | null, b: PlanNightFeatures | null) =>
  a === b || (a !== null && b !== null && a.bedtime === b.bedtime && a.wake === b.wake && a.inBedMin === b.inBedMin && a.workoutMin === b.workoutMin && a.workoutEnd === b.workoutEnd);

// ───────────────────────────────────────────────────────────── reading history

/** The outcome's label: the day table's, or the rating's. */
function outcomeInfo(frame: DayFrame, id: string): PlanOutcomeInfo {
  const info = frame.info[id];
  if (info) return { id, label: info.label, unit: info.unit };
  const key = id.slice(4);
  return { id, label: RATING_LABELS[key] ?? `${logKeyWords(key)} (0–10)`, unit: "score" };
}

/** Each recorded night's distance to its closest other night: their 95th percentile, at least 0.05. */
function experienceThreshold(vectors: NightVector[], feats: GowerFeature[]): number {
  const nearest: number[] = [];
  for (let i = 0; i < vectors.length; i++) {
    let best = Infinity;
    for (let j = 0; j < vectors.length; j++) {
      if (i === j || gowerOverlap(vectors[i]!, vectors[j]!, feats) < 0.5) continue;
      const d = gowerDistance(vectors[i]!, vectors[j]!, feats);
      if (d < best) best = d;
    }
    if (Number.isFinite(best)) nearest.push(best);
  }
  return nearest.length ? Math.max(THRESHOLD_FLOOR, quantile(nearest, THRESHOLD_QUANTILE)) : THRESHOLD_FLOOR;
}

/** What the panels are built from: the history window as the contract returns it. */
export interface PlanHistoryInput {
  snapshot: SnapshotId;
  zone: string;
  /** The last complete day (the day before the export). */
  lastDay: number;
  sessions: SleepSession[];
  workouts: WorkoutSummary[];
  /** The outcome columns, from the day before the window to `lastDay` (clipped to the data). */
  days: DayTable;
  /** Your numeric ratings. */
  ratings: LogEntry[];
  key: string;
}

/** The panels' data from history read in the display zone. Pure. */
export function planData(i: PlanHistoryInput): PlanData {
  const { zone, lastDay } = i;
  const firstDay = lastDay - HISTORY_DAYS + 1;
  const frame = addLogColumns(
    frameFromDayTable(i.days),
    i.ratings.filter((e) => typeof e.value === "number" && Number.isFinite(e.value)).map((e) => ({ at: e.refersTo.start, kind: e.kind, key: e.key, value: e.value as number })),
    zone,
  );
  // workouts by the local day they start on
  const workMin = new Map<number, number>();
  const workEnd = new Map<number, number>();
  for (const w of i.workouts) {
    const day = localDayOf(zone, w.start);
    workMin.set(day, (workMin.get(day) ?? 0) + Math.max(0, (w.end - w.start) / 60));
    const end = (localDayOf(zone, w.end) - day) * 1440 + localMinuteOfDay(zone, w.end);
    workEnd.set(day, Math.max(workEnd.get(day) ?? -Infinity, end));
  }
  // the longest main session per wake date
  const nights = new Map<number, NightVector>();
  const longest = new Map<number, number>();
  for (const s of i.sessions) {
    if (s.kind !== "main") continue;
    const d = localDayOf(zone, s.end - 1);
    if (d < firstDay || d > lastDay || (longest.get(d) ?? -1) >= s.end - s.start) continue;
    longest.set(d, s.end - s.start);
    nights.set(d, [
      (localDayOf(zone, s.start) - (d - 1)) * 1440 + localMinuteOfDay(zone, s.start),
      (localDayOf(zone, s.end) - d) * 1440 + localMinuteOfDay(zone, s.end),
      Math.round((s.end - s.start) / 60),
      Math.round(workMin.get(d - 1) ?? 0),
      workEnd.get(d - 1) ?? NaN,
    ]);
  }
  const vectors = [...nights.values()];
  const feats: GowerFeature[] = FEATURE_NAMES.map((_, k) => ({ kind: "numeric", range: robustRange(vectors.map((v) => v[k]!)) }));
  const present = (id: string) => {
    const col = frame.columns[id];
    return !!col && col.some(Number.isFinite);
  };
  const outcomes = OUTCOMES.filter(present).map((id) => outcomeInfo(frame, id));
  const unrecorded = (["log.fog", "log.energy"] as const).filter((id) => !present(id)).map((id) => outcomeInfo(frame, id));
  return { snapshot: i.snapshot, zone, firstDay, lastDay, nights, frame, outcomes, unrecorded, feats, threshold: experienceThreshold(vectors, feats), key: i.key };
}

/**
 * Reads the panels' data through the contract (both cores). `cached` is returned unchanged
 * when neither the snapshot, the zone nor your ratings changed.
 */
export async function loadPlanData(core: Pick<MeridianCore, "vault" | "query" | "logs">, o: { snapshot?: SnapshotId } = {}, cached?: PlanData | null): Promise<PlanData> {
  const [info, settings] = await Promise.all([core.vault.info(), core.vault.settings()]);
  const snapshot = o.snapshot ?? info.head;
  const snap = info.snapshots.find((s) => s.id === snapshot);
  if (!snapshot || !snap) throw coreError("no_snapshot", "There is no import yet, so there is no history to compare a plan with.");
  const zone = settings.displayZone;
  const lastDay = localDayOf(zone, snap.exportDate) - 1;
  const firstDay = lastDay - HISTORY_DAYS + 1;
  const range = { start: (firstDay - 2) * 86400, end: (lastDay + 2) * 86400 };
  const ratings = (await core.logs.list({ range, kinds: ["rating"] })).filter((e) => typeof e.value === "number" && Number.isFinite(e.value));
  let sig = 0;
  for (const e of ratings) sig = (sig * 31 + e.version * 7 + e.refersTo.start + (e.value as number) * 1009) % 2147483647;
  const key = `${snapshot}|${zone}|${ratings.length}|${sig}`;
  if (cached?.key === key) return cached;
  const available = new Set((await core.query.dayColumns(snapshot)).map((c) => c.id));
  const [sessions, workouts, days] = await Promise.all([
    core.query.sleepSessions({ from: isoDate(firstDay), to: isoDate(lastDay), snapshot }),
    core.query.workouts({ range, snapshot }),
    core.query.days({ from: isoDate(firstDay - 1), to: isoDate(lastDay), columns: DAY_COLUMNS.filter((c) => available.has(c)), snapshot }),
  ]);
  return planData({ snapshot, zone, lastDay, sessions, workouts, days, ratings, key });
}

/** The recorded value of a frame column on a day, or NaN. */
export function valueOn(data: PlanData, id: string, day: number): number {
  const col = data.frame.columns[id];
  const r = day - data.frame.firstDay;
  return col && r >= 0 && r < col.length ? col[r]! : NaN;
}

// ───────────────────────────────────────────────────────────── words

const fullDate = (day: number) => {
  const c = civilFromDays(day);
  return `${weekdayName(weekdayOf(day)).slice(0, 3)} ${c.day} ${monthName(c.month)} ${c.year}`;
};

const clockText = (m: number) => {
  const x = ((Math.round(m) % 1440) + 1440) % 1440;
  return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
};

function nightText(f: PlanNightFeatures): string {
  const work = f.workoutMin > 0 ? `${planDuration(f.workoutMin)} of workouts the day before${f.workoutEnd !== null ? `, ending ${clockText(f.workoutEnd)}` : ""}` : "no workout the day before";
  return `in bed ${clockText(f.bedtime)} to ${clockText(f.wake)} (${planDuration(f.inBedMin)}), ${work}`;
}

const outcomeValue = (o: PlanOutcomeInfo, v: number) => formatValue(o.id, o.unit, v);

/** An outcome's label without its scale or method ("Afternoon fog", "Overnight HRV"). */
export const plainLabel = (o: Pick<PlanOutcomeInfo, "label">) => o.label.replace(/ \(0–10\)$/, "").replace(/ \(median\)$/, "");

/** How the closest recorded night differs most from the planned one, in plain words. */
function biggestDifference(plan: NightVector, past: NightVector, feats: GowerFeature[]): string {
  let k = -1;
  let worst = -1;
  for (let j = 0; j < plan.length; j++) {
    const r = feats[j]!.range ?? NaN;
    if (!Number.isFinite(plan[j]) || !Number.isFinite(past[j]) || !(r > 0)) continue;
    const d = Math.abs(plan[j]! - past[j]!) / r;
    if (d > worst) [worst, k] = [d, j];
  }
  if (k < 0) return "it shares too few details to compare";
  const diff = plan[k]! - past[k]!;
  const amount = planDuration(Math.abs(diff));
  switch (FEATURE_NAMES[k]) {
    case "bedtime":
      return `its lights-out was ${amount} ${diff > 0 ? "earlier" : "later"} than planned`;
    case "wake":
      return `you got up ${amount} ${diff > 0 ? "earlier" : "later"} than planned`;
    case "inBedMin":
      return `it had ${amount} ${diff > 0 ? "less" : "more"} in bed than planned`;
    case "workoutMin":
      return `it followed ${amount} ${diff > 0 ? "less" : "more"} of workouts than planned`;
    default:
      return `its workout ended ${amount} ${diff > 0 ? "earlier" : "later"} than planned`;
  }
}

function outlookText(o: PlanOutcomeInfo, med: number, lo: number, hi: number, n: number): string {
  const when = o.id.startsWith("log.") ? "on the days after these nights" : "on these nights";
  const label = plainLabel(o);
  const range = n > 1 ? `, from ${outcomeValue(o, lo)} to ${outcomeValue(o, hi)}` : "";
  return `${label} ${when}: median ${outcomeValue(o, med)}${range} (${n} ${n === 1 ? "night" : "nights"}).`;
}

// ───────────────────────────────────────────────────────────── the panel

export interface NightMatch {
  /** Analogues, closest first. */
  picked: { day: number; dist: number }[];
  outside: boolean;
}

/** The closest recorded nights to a planned night, and whether it is outside your experience. */
export function matchNight(data: PlanData, f: PlanNightFeatures): NightMatch {
  const v = toVector(f);
  const cands: { day: number; dist: number }[] = [];
  for (const [day, hv] of data.nights) {
    if (gowerOverlap(v, hv, data.feats) < 0.5) continue;
    const dist = gowerDistance(v, hv, data.feats);
    if (Number.isFinite(dist)) cands.push({ day, dist });
  }
  cands.sort((a, b) => a.dist - b.dist || b.day - a.day);
  const picked = cands.slice(0, ANALOGUES);
  const outside = data.nights.size < MIN_NIGHTS || !picked.length || picked[0]!.dist > data.threshold;
  return { picked, outside };
}

/** The history panel for a plan. Throws a plain `Error` for blocks it cannot read. */
export function planHistory(data: PlanData, q: PlanQuery & { zone: string }): PlanHistory {
  const monday = mondayOf(q.week);
  if (monday === null) throw new Error(`"${String(q.week)}" is not an ISO week like 2026-W49.`);
  const problem = checkBlocks(q.blocks) ?? (q.base ? checkBlocks(q.base) : null);
  if (problem) throw new Error(problem);
  const planned = planNights(q.week, q.zone, q.blocks);
  const base = q.base ? planNights(q.week, q.zone, q.base) : null;

  const nights: PlanNightHistory[] = planned.map((f, i) => {
    const day = monday + i;
    const date = isoDate(day);
    const changed = base ? !sameNight(f, base[i]!) : f !== null;
    if (!f) {
      // a night without sleep that the base plan had: history cannot say what follows it
      const text = changed ? `No sleep is planned for the night ending ${fullDate(day)}, and your history cannot say what follows a night without sleep.` : `No sleep is planned for the night ending ${fullDate(day)}.`;
      return { date, changed, features: null, analogues: [], quality: null, outsideExperience: changed, outlook: [], text };
    }
    const { picked, outside } = matchNight(data, f);
    const analogues: PlanAnalogue[] = picked.map(({ day: d, dist }) => {
      const features = toFeatures(data.nights.get(d)!);
      const outcomes = Object.fromEntries(data.outcomes.map((o) => [o.id, Number.isFinite(valueOn(data, o.id, d)) ? valueOn(data, o.id, d) : null]));
      const followed = data.outcomes.filter((o) => outcomes[o.id] !== null).map((o) => `${lowerFirst(plainLabel(o))} ${outcomeValue(o, outcomes[o.id]!)}`);
      return { date: isoDate(d), distance: Math.round(dist * 1e4) / 1e4, features, outcomes, text: `${fullDate(d)}: ${nightText(features)}${followed.length ? `; ${followed.join(", ")}` : ""}.` };
    });
    const quality = picked.length ? Math.round((1 - median(picked.map((p) => p.dist))) * 100) / 100 : null;
    const outlook: PlanOutlook[] = [];
    if (!outside) {
      for (const o of data.outcomes) {
        const v = picked.map((p) => valueOn(data, o.id, p.day)).filter(Number.isFinite).sort((a, b) => a - b);
        if (!v.length) continue;
        const med = median(v);
        outlook.push({ outcome: o.id, median: med, low: v[0]!, high: v[v.length - 1]!, n: v.length, text: outlookText(o, med, v[0]!, v[v.length - 1]!, v.length) });
      }
    }
    let text: string;
    if (data.nights.size < MIN_NIGHTS) text = `Only ${data.nights.size} nights are recorded in the last year; history needs at least ${MIN_NIGHTS} to compare a plan with.`;
    else if (!picked.length) text = `No recorded night shares enough details with this one to compare.`;
    else if (outside) text = `Outside your experience: none of your ${data.nights.size} recorded nights in the last year comes close. The closest, ${fullDate(picked[0]!.day)}, differs most in that ${biggestDifference(toVector(f), data.nights.get(picked[0]!.day)!, data.feats)}.`;
    else text = `The ${picked.length} most similar of your ${data.nights.size} recorded nights; the closest is ${fullDate(picked[0]!.day)}.`;
    return { date, changed, features: f, analogues, quality, outsideExperience: outside, outlook, text };
  });

  const changed = nights.filter((n) => n.changed);
  const outsideNights = changed.filter((n) => n.outsideExperience);
  const outsideExperience = outsideNights.length > 0;
  const unsupported = outsideExperience ? data.outcomes.map((o) => o.label) : [];
  const names = (list: PlanNightHistory[]) => list.map((n) => weekdayName(weekdayOf(monday + nights.indexOf(n)))).join(", ");
  const lines: string[] = [];
  if (data.nights.size < MIN_NIGHTS) lines.push(`Only ${data.nights.size} nights are recorded in the last year, so no plan can be compared with your history yet. The arithmetic still holds.`);
  else if (!changed.length) lines.push(base ? "No night differs from the plan it is compared with." : "No sleep is planned this week.");
  else if (outsideExperience) {
    lines.push(`Outside your experience: the ${outsideNights.length === 1 ? "night ending" : "nights ending"} ${names(outsideNights)} ${outsideNights.length === 1 ? "has" : "have"} no close precedent in your last ${HISTORY_DAYS} days. Only the arithmetic is shown for this plan.`);
    if (data.outcomes.length) lines.push(`No estimate is given for: ${data.outcomes.map((o) => lowerFirst(plainLabel(o))).join(", ")}.`);
  } else lines.push(`Every changed night (${names(changed)}) has close precedents among your ${data.nights.size} recorded nights.`);

  return {
    week: q.week,
    snapshot: data.snapshot,
    zone: q.zone,
    from: isoDate(data.firstDay),
    to: isoDate(data.lastDay),
    historyNights: data.nights.size,
    outcomes: data.outcomes,
    threshold: Math.round(data.threshold * 1e4) / 1e4,
    nights,
    changedNights: changed.map((n) => n.date as IsoDate),
    outsideExperience,
    unsupported,
    lines,
  };
}
