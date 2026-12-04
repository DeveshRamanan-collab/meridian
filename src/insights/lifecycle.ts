/**
 * The insight lifecycle (PLAN.md 20.3; NOTES I1 to I6): pure functions over the stored state, so an
 * evaluation is a function of the state, the snapshot's days and the clock, and tests drive it on
 * planted frames without a core.
 *
 * Each import calls `evaluateSnapshot`: every insight that is not retired is measured again on the
 * new snapshot (all its days, the holdout weeks after it was shown, the last four weeks), the scan
 * looks for new candidates (weekly changes in the weeks not scanned yet, associations over the last
 * 120 days), the gate decides what is found and what replicated, and the rules below decide the
 * rest. Every evaluation is recorded with its numbers; every change of what the inbox shows is a
 * transition with its reason and evidence.
 */
import type {
  CanonicalUnit,
  Insight,
  InsightEstimate,
  InsightEvaluation,
  InsightGateDecision,
  InsightKind,
  InsightScore,
  InsightState,
  InsightStatus,
  InsightSummary,
  InsightTransition,
  IsoDate,
  IsoWeek,
  Maturity,
  Settings,
  SnapshotId,
  UtcSeconds,
} from "../contracts";
import { isNightly } from "../engine/data";
import { formatAmount, formatDelta, formatValue, lowerFirst, upperFirst } from "../engine/format";
import { logKeyWords } from "../engine/frame";
import { monthName } from "../util/format";
import { civilFromDays, isoDate, parseIsoDate, weekStartOf } from "../util/tz";
import { familyQ, GATE_RULE, MIN_HOLDOUT_WEEKS, type GateCandidate, type GateDecision, type HoldoutLook, type InsightGate } from "./gate";
import {
  associationEstimate,
  CHANGE_COLUMNS,
  changeEstimate,
  changeThreshold,
  defaultThreshold,
  exposuresOf,
  isoWeek,
  MIN_USUAL_WEEKS,
  MIN_WEEKS,
  newestMonday,
  outcomesFor,
  RECENT_DAYS,
  usualWeeks,
  weekMean,
  WINDOW_DAYS,
  type Reader,
} from "./scan";

export const LIFECYCLE_VERSION = 1;
/** Evaluations kept per insight. */
export const HISTORY_KEEP = 60;
/** A shown insight that has not replicated after this many holdout weeks retires. */
export const GIVE_UP_WEEKS = 12;
/** Holdout weeks before the holdout can retire an insight. */
export const RETIRE_WEEKS = 2;
/** Weeks scanned for changes at one import at most (the newest ones). */
export const SCAN_WEEKS = 4;

export type Hold = { kind: "dismissed"; at: UtcSeconds; estimate: number; threshold: number; wasReplicated: boolean } | { kind: "snoozed"; at: UtcSeconds; until: IsoDate };

export interface StoredInsight {
  id: string;
  key: string;
  kind: InsightKind;
  family: string;
  familySize: number;
  outcome: { column: string; label: string; unit: CanonicalUnit };
  exposure?: { column: string; label: string; rule: string };
  direction: 1 | -1;
  found: { snapshot: SnapshotId; at: UtcSeconds; through: IsoDate; week?: IsoWeek; monday?: IsoDate };
  /** A change: the usual weeks compared with. */
  usualWeeks?: number;
  /** The estimate on the data it was found on; fixed once shown, the latest while a candidate. */
  foundEstimate: InsightEstimate;
  q: number;
  shown: { snapshot: SnapshotId; at: UtcSeconds; through: IsoDate; monday: IsoDate } | null;
  status: InsightStatus;
  hold: Hold | null;
  pinned: boolean;
  /** Every holdout look so far, oldest first, one per import. */
  looks: (HoldoutLook & { snapshot: SnapshotId })[];
  transitions: InsightTransition[];
  history: InsightEvaluation[];
  /** Evaluations recorded (the history keeps the newest `HISTORY_KEEP`). */
  evaluations: number;
  /** The store's import count when what the inbox shows last changed, for novelty. */
  changedAtImport: number;
}

export interface LifecycleState {
  version: number;
  /** Imports evaluated, oldest first. */
  evaluated: { snapshot: SnapshotId; at: UtcSeconds; through: IsoDate }[];
  /** The newest week scanned for changes (its Monday). */
  lastMonday: IsoDate | null;
  insights: StoredInsight[];
  /** Your thresholds by column. */
  thresholds: Record<string, number>;
  /** An association that retired is found again only on days after it retired. */
  retiredKeys: Record<string, IsoDate>;
}

export function emptyState(): LifecycleState {
  return { version: LIFECYCLE_VERSION, evaluated: [], lastMonday: null, insights: [], thresholds: {}, retiredKeys: {} };
}

export const stateOf = (i: StoredInsight): InsightState => i.hold?.kind ?? i.status;
export const isOpen = (i: StoredInsight) => i.status !== "retired";

// ───────────────────────────────────────────────────────────── words

/** A value as a person reads it: a rating out of 10, everything else in its unit. */
function value(column: string, unit: CanonicalUnit, v: number): string {
  const s = formatValue(column, unit, v);
  return unit === "score" ? `${s} out of 10` : s;
}

/** The noun a bare count needs ("2,500 steps"). */
const COUNT_NOUNS: Record<string, string> = { steps: "steps", "flights.climbed": "flights", "workout.count": "workouts" };
const withNoun = (column: string, unit: CanonicalUnit, s: string) => (unit === "score" ? `${s} points` : unit === "count" && COUNT_NOUNS[column] ? `${s} ${COUNT_NOUNS[column]}` : s);
const delta = (column: string, unit: CanonicalUnit, v: number) => withNoun(column, unit, formatDelta(column, unit === "clock" ? "min" : unit, v));
const amount = (column: string, unit: CanonicalUnit, v: number) => withNoun(column, unit, formatAmount(column, unit === "clock" ? "min" : unit, v));

export function dateWords(date: IsoDate): string {
  const c = civilFromDays(parseIsoDate(date));
  return `${c.day} ${monthName(c.month)} ${c.year}`;
}

const weeksWords = (n: number) => `${n === 1 ? "one week" : `${n} weeks`}`;

/** "Energy (0–10)" → "Energy"; "Walk (tag)" → "walk". */
function plainLabel(label: string): string {
  return label.replace(/\s*\((0–10|tag)\)$/, "");
}

function exposurePhrase(i: Pick<StoredInsight, "exposure" | "outcome">): string {
  const nightly = isNightly(i.outcome.column);
  const e = i.exposure!;
  if (e.column === "short_sleep") return nightly ? "the night after a night under six hours asleep" : "after nights under six hours asleep";
  const words = logKeyWords(e.column.slice(4)).toLowerCase();
  return nightly ? `on nights after days you tagged ${words}` : `on days you tagged ${words}`;
}

export function titleOf(i: Pick<StoredInsight, "kind" | "outcome" | "exposure" | "direction">): string {
  const label = plainLabel(i.outcome.label);
  const way = i.direction > 0 ? "higher" : "lower";
  if (i.kind === "change") return `${upperFirst(label)} ${/[^s]s$/.test(label) ? "have" : "has"} been ${way} than your usual weeks`;
  return `${upperFirst(label)} ${way} ${exposurePhrase(i)}`;
}

const interval = (c: string, u: CanonicalUnit, e: InsightEstimate) => `95% interval ${formatDelta(c, u === "clock" ? "min" : u, e.low)} to ${delta(c, u, e.high)}`;

export function bodyOf(i: StoredInsight, e: InsightEstimate | null): string {
  const { column: c, unit: u } = i.outcome;
  const label = lowerFirst(plainLabel(i.outcome.label));
  if (!e) return i.kind === "change" ? `There were not enough usual weeks to compare ${label} with in this snapshot.` : `There were not enough days to compare ${label} in this snapshot.`;
  if (i.kind === "change") {
    const k = e.n.b;
    return `From the week of ${dateWords(e.from)} to ${dateWords(e.to)}, ${label} averaged ${value(c, u, e.means.a)} a day, against ${value(c, u, e.means.b)} in the ${k} usual weeks before: ${delta(c, u, e.estimate)} (${interval(c, u, e)}).`;
  }
  const exposed = exposurePhrase(i);
  return `From ${dateWords(e.from)} to ${dateWords(e.to)}, ${label} averaged ${value(c, u, e.means.a)} ${exposed} (${e.n.a} days), against ${value(c, u, e.means.b)} on the other ${e.n.b} days: ${delta(c, u, e.estimate)} (${interval(c, u, e)}). This is an association; it does not show that one causes the other.`;
}

// ───────────────────────────────────────────────────────────── scoring

const GOALS: Record<Settings["goals"][number], (c: string) => boolean> = {
  sleep: (c) => c.startsWith("sleep.") || c === "hrv.night" || c === "resp.night",
  energy_fog: (c) => c.startsWith("log."),
  training: (c) => ["steps", "distance", "exercise.min", "energy.active", "hr.resting", "hr.walking", "vo2max"].includes(c) || c.startsWith("workout."),
};

const STATUS_WEIGHT: Record<InsightStatus, number> = { replicated: 1, supported: 0.9, shown: 0.85, weakened: 0.6, candidate: 0.4, retired: 0.2 };

export function scoreOf(i: StoredInsight, imports: number, goals: Settings["goals"], threshold: number): InsightScore {
  const e = i.history.at(-1)?.full ?? i.foundEstimate;
  const r = (x: number) => Math.round(x * 1000) / 1000;
  const size = Math.min(1, Math.abs(e.estimate) / (3 * Math.max(threshold, 1e-9)));
  const confidence = Math.min(1, -Math.log10(Math.max(e.p, 1e-12)) / 6) * Math.min(1, e.days / 28);
  const robustness = i.kind === "change" ? e.weeksSeen / Math.max(1, e.n.a) : Math.min(1, e.weeksSeen / Math.max(1, e.weeks));
  const novelty = 0.5 ** Math.max(0, imports - i.changedAtImport);
  const relevance = goals.length ? (goals.some((g) => GOALS[g]?.(i.outcome.column)) ? 1 : 0.3) : 0.5;
  const actionability = i.kind === "change" ? 0.3 : i.exposure?.column === "short_sleep" ? 0.6 : 1;
  const total = (0.3 * size + 0.25 * confidence + 0.15 * robustness + 0.1 * novelty + 0.1 * relevance + 0.1 * actionability) * STATUS_WEIGHT[i.status];
  return { total: r(total), size: r(size), confidence: r(confidence), robustness: r(robustness), novelty: r(novelty), relevance: r(relevance), actionability: r(actionability) };
}

function maturityOf(i: StoredInsight): Maturity {
  return i.kind === "association" ? "association" : "calculated";
}

export function summaryOf(i: StoredInsight, s: LifecycleState, goals: Settings["goals"]): InsightSummary {
  const latest = i.history.at(-1)!;
  const out: InsightSummary = {
    id: i.id,
    key: i.key,
    kind: i.kind,
    family: i.family,
    familySize: i.familySize,
    state: stateOf(i),
    status: i.status,
    pinned: i.pinned,
    title: titleOf(i),
    body: bodyOf(i, latest.full),
    maturity: maturityOf(i),
    outcome: { ...i.outcome },
    direction: i.direction > 0 ? "up" : "down",
    found: { ...i.found },
    shown: i.shown ? { snapshot: i.shown.snapshot, at: i.shown.at, through: i.shown.through } : null,
    latest: structuredClone(latest),
    score: scoreOf(i, s.evaluated.length, goals, latest.threshold),
    evaluations: i.evaluations,
  };
  if (i.exposure) out.exposure = { ...i.exposure };
  if (i.hold?.kind === "dismissed") out.dismissed = { at: i.hold.at, estimate: i.hold.estimate, threshold: i.hold.threshold };
  if (i.hold?.kind === "snoozed") out.snoozedUntil = i.hold.until;
  return out;
}

export function insightOf(i: StoredInsight, s: LifecycleState, goals: Settings["goals"]): Insight {
  return { ...summaryOf(i, s, goals), transitions: structuredClone(i.transitions), history: structuredClone(i.history) };
}

// ───────────────────────────────────────────────────────────── evaluation

export interface EvaluateContext {
  snapshot: SnapshotId;
  at: UtcSeconds;
  reader: Reader;
  baselineDays: number;
  gate: InsightGate;
  /** Today's local day number, for snoozes. */
  today: number;
}

interface Measured {
  full: InsightEstimate | null;
  holdout: InsightEstimate | null;
  recent: InsightEstimate | null;
  threshold: number;
}

/** A column's threshold for an association: yours, else its default. */
function assocThreshold(s: LifecycleState, column: string, unit: CanonicalUnit): number | null {
  return s.thresholds[column] ?? defaultThreshold(column, unit);
}

const farEnd = (e: InsightEstimate, dir: 1 | -1) => (dir > 0 ? e.high : -e.low);

/** Measures one insight on the snapshot: all its days, the holdout weeks after it was shown and the last four weeks. */
function measure(i: StoredInsight, s: LifecycleState, r: Reader, newest: number): Measured {
  const dir = i.direction;
  if (i.kind === "change") {
    const found = parseIsoDate(i.found.monday!);
    const k = i.usualWeeks!;
    const usual = usualWeeks(r, i.outcome.column, found, k);
    const threshold = changeThreshold(i.outcome.column, i.outcome.unit, usual.spread, s.thresholds[i.outcome.column]);
    const full = changeEstimate(r, i.outcome.column, found, k, found, newest, dir, threshold);
    const hFrom = i.shown ? parseIsoDate(i.shown.monday) + 7 : NaN;
    const holdout = i.shown && hFrom <= newest ? changeEstimate(r, i.outcome.column, found, k, hFrom, newest, dir, threshold) : null;
    const recent = changeEstimate(r, i.outcome.column, found, k, Math.max(found, newest - 21), newest, dir, threshold);
    return { full, holdout, recent, threshold };
  }
  const threshold = assocThreshold(s, i.outcome.column, i.outcome.unit) ?? 0;
  const retired = s.retiredKeys[i.key];
  const from = Math.max(r.through - WINDOW_DAYS + 1, retired ? parseIsoDate(retired) + 1 : -Infinity);
  const full = associationEstimate(r, i.exposure!.column, i.outcome.column, from, r.through, dir);
  const hFrom = i.shown ? weekStartOf(parseIsoDate(i.shown.through)) + 7 : NaN;
  const holdout = i.shown && hFrom + 6 <= newest + 6 ? associationEstimate(r, i.exposure!.column, i.outcome.column, hFrom, newest + 6, dir) : null;
  const recent = associationEstimate(r, i.exposure!.column, i.outcome.column, r.through - RECENT_DAYS + 1, r.through, dir);
  return { full, holdout, recent, threshold };
}

function lookOf(e: InsightEstimate): HoldoutLook {
  return { from: e.from, to: e.to, weeks: e.weeks, days: e.days, estimate: e.estimate, low: e.low, high: e.high, p: e.p };
}

/** The gate's sentence with its dates in words. */
const plainDates = (words: string) => words.replace(/\b\d{4}-\d{2}-\d{2}\b/g, (x) => dateWords(x));

function gateWords(d: GateDecision): InsightGateDecision {
  return { found: d.found, replicated: d.promoted, q: d.q, holdoutWeeks: d.holdoutWeeks, words: plainDates(d.words), rule: GATE_RULE };
}

/** Why an insight is shown: it passed the false-discovery check and is at least the threshold. */
function shownWords(i: StoredInsight, d: GateDecision, threshold: number): string {
  const { column: c, unit: u } = i.outcome;
  const q = d.q < 0.001 ? "under 0.001" : d.q.toFixed(3);
  return `Shown: after allowing for the ${i.familySize} comparison${i.familySize === 1 ? "" : "s"} it was tested with, the chance it is a false lead is small (q ${q}), and it is at least your threshold of ${amount(c, u, threshold)}. It counts as replicated only if the weeks after it, which were not used to find it, show it again (checked once ${weeksWords(MIN_HOLDOUT_WEEKS)} have passed).`;
}

interface Test {
  key: string;
  kind: InsightKind;
  family: string;
  column: string;
  exposure?: string;
  estimate: InsightEstimate;
  threshold: number;
  monday?: number;
  usualWeeks?: number;
  q: number;
  familySize: number;
}

/**
 * Evaluates the lifecycle on one snapshot. Returns a new state; `state` is not changed. An
 * evaluation of a snapshot already evaluated returns the state as it is.
 */
export function evaluateSnapshot(state: LifecycleState, ctx: EvaluateContext): LifecycleState {
  if (state.evaluated.some((e) => e.snapshot === ctx.snapshot)) return state;
  const s: LifecycleState = structuredClone(state);
  const r = ctx.reader;
  const through = isoDate(r.through);
  const newest = newestMonday(r);
  const importNo = s.evaluated.length + 1;
  wakeSnoozes(s, ctx.today, ctx.at, ctx.snapshot);

  // ─── measure every open insight
  const measured = new Map<StoredInsight, Measured>();
  for (const i of s.insights) if (isOpen(i)) measured.set(i, measure(i, s, r, newest));

  // ─── the scan: tests by family, q-values over each whole family
  const tests: Test[] = [];
  const k = Math.max(MIN_USUAL_WEEKS, Math.round(ctx.baselineDays / 7));
  const firstScan = s.lastMonday ? parseIsoDate(s.lastMonday) + 7 : newest;
  for (let m = Math.max(firstScan, newest - 7 * (SCAN_WEEKS - 1)); m <= newest; m += 7) {
    const family: Test[] = [];
    for (const c of CHANGE_COLUMNS) {
      if (!r.has(c)) continue;
      const usual = usualWeeks(r, c, m, k);
      if (usual.means.length < MIN_USUAL_WEEKS) continue;
      const wm = weekMean(r, c, m);
      if (!Number.isFinite(wm)) continue;
      const dir: 1 | -1 = wm >= mean(usual.means) ? 1 : -1;
      const unit = r.unit(c);
      const threshold = changeThreshold(c, unit, usual.spread, s.thresholds[c]);
      const est = changeEstimate(r, c, m, k, m, m, dir, threshold);
      if (est) family.push({ key: `change:${c}:${dir > 0 ? "up" : "down"}`, kind: "change", family: `week:${isoWeek(m)}`, column: c, estimate: est, threshold, monday: m, usualWeeks: k, q: 1, familySize: 0 });
    }
    finishFamily(family);
    tests.push(...family);
  }
  const windowFrom = r.through - WINDOW_DAYS + 1;
  for (const ex of exposuresOf(r, windowFrom)) {
    const family: Test[] = [];
    for (const o of outcomesFor(r, ex)) {
      const unit = r.unit(o);
      const threshold = assocThreshold(s, o, unit);
      if (threshold === null) continue;
      const key = `assoc:${ex}>${o}`;
      const retired = s.retiredKeys[key];
      const from = Math.max(windowFrom, retired ? parseIsoDate(retired) + 1 : -Infinity);
      let est = associationEstimate(r, ex, o, from, r.through, 1);
      if (est && est.estimate < 0) est = associationEstimate(r, ex, o, from, r.through, -1);
      if (est) family.push({ key, kind: "association", family: `exposure:${ex}`, column: o, exposure: ex, estimate: est, threshold, q: 1, familySize: 0 });
    }
    finishFamily(family);
    tests.push(...family);
  }

  // ─── what the gate sees: open candidates and shown insights with their holdout looks, and new candidates
  const open = new Map(s.insights.filter(isOpen).map((i) => [i.key, i]));
  const gateIn: GateCandidate[] = [];
  const latestTest = new Map<string, Test>();
  for (const t of tests) latestTest.set(t.key, t); // the newest week's test wins for a change scanned twice
  const fresh: Test[] = [];
  for (const t of latestTest.values()) {
    const i = open.get(t.key);
    if (i) continue;
    if (Math.abs(t.estimate.estimate) < t.threshold) continue;
    if (t.kind === "association" && t.estimate.weeksSeen < MIN_WEEKS) continue;
    fresh.push(t);
    gateIn.push(candidateOf(t.key, t.family, t.familySize, t.estimate, t.q, t.threshold, []));
  }
  for (const i of s.insights) {
    if (!isOpen(i)) continue;
    const m = measured.get(i)!;
    if (i.status === "candidate") {
      // a candidate is tested again on all its days, in its family as scanned now
      const t = latestTest.get(i.key);
      const est = i.kind === "change" ? m.full : (t?.estimate ?? m.full);
      if (!est) continue;
      const q = i.kind === "change" ? requote(tests, i, est) : (t?.q ?? 1);
      gateIn.push(candidateOf(i.key, i.family, i.familySize, est, q, m.threshold, []));
    } else {
      // one look per holdout length: a second import of the same week does not get a second try at that look
      if (m.holdout && m.holdout.weeks >= 1 && !i.looks.some((l) => l.snapshot === ctx.snapshot || l.weeks === m.holdout!.weeks)) i.looks.push({ ...lookOf(m.holdout), snapshot: ctx.snapshot });
      gateIn.push(candidateOf(i.key, i.family, i.familySize, i.foundEstimate, i.q, m.threshold, i.looks.map(({ snapshot: _s, ...l }) => l), i.foundEstimate.from, i.shown!.through));
    }
  }
  const decisions = new Map(ctx.gate(gateIn).map((d) => [d.key, d]));

  // ─── new candidates
  for (const t of fresh) {
    const d = decisions.get(t.key)!;
    const dir: 1 | -1 = t.estimate.estimate >= 0 ? 1 : -1;
    const i: StoredInsight = {
      id: `ins:${t.key}@${t.kind === "change" ? isoWeek(t.monday!) : through}`,
      key: t.key,
      kind: t.kind,
      family: t.family,
      familySize: t.familySize,
      outcome: { column: t.column, label: r.label(t.column), unit: r.unit(t.column) },
      direction: dir,
      found: { snapshot: ctx.snapshot, at: ctx.at, through, ...(t.kind === "change" ? { week: isoWeek(t.monday!), monday: isoDate(t.monday!) } : {}) },
      foundEstimate: t.estimate,
      q: d.q,
      shown: null,
      status: "candidate",
      hold: null,
      pinned: false,
      looks: [],
      transitions: [],
      history: [],
      evaluations: 0,
      changedAtImport: importNo,
    };
    if (t.usualWeeks) i.usualWeeks = t.usualWeeks;
    if (t.exposure) {
      const e = r.exposure(t.exposure, t.column);
      i.exposure = { column: t.exposure, label: r.label(t.exposure), rule: e?.rule ?? "" };
    }
    s.insights.push(i);
    const m: Measured = { full: t.estimate, holdout: null, recent: null, threshold: t.threshold };
    measured.set(i, m);
    if (d.found) show(i, ctx, through, newest, d, m, importNo);
    else record(i, ctx, through, m, d, "candidate", plainDates(d.words), importNo, null);
  }

  // ─── everything that was open before this import
  for (const i of [...s.insights]) {
    if (i.found.snapshot === ctx.snapshot) continue;
    if (!isOpen(i)) continue;
    const m = measured.get(i)!;
    const d = decisions.get(i.key) ?? null;
    if (i.status === "candidate") {
      const est = i.kind === "change" ? m.full : (latestTest.get(i.key)?.estimate ?? m.full);
      if (d?.found && est) {
        i.foundEstimate = est;
        i.q = d.q;
        show(i, ctx, through, newest, d, m, importNo);
        continue;
      }
      // a candidate that stopped qualifying is dropped: retired is for what you were shown
      const stopped =
        !est ||
        Math.sign(est.estimate) !== i.direction ||
        Math.abs(est.estimate) < m.threshold ||
        (i.kind === "change" && i.direction * (weekMean(r, i.outcome.column, newest) - est.means.b) < m.threshold);
      if (stopped) {
        s.insights.splice(s.insights.indexOf(i), 1);
        continue;
      }
      if (est) i.foundEstimate = est;
      if (d) i.q = d.q;
      record(i, ctx, through, m, d, "candidate", d ? plainDates(d.words) : "It has not passed the false-discovery check yet.", importNo, null);
      continue;
    }
    const before = i.status;
    const { status, reason } = decide(i, m, d);
    const evidence = status === "retired" ? (before === "replicated" ? m.recent : m.holdout) : (m.holdout ?? m.full);
    record(i, ctx, through, m, d, status, reason, importNo, evidence);
    if (status === "retired" && i.kind === "association") s.retiredKeys[i.key] = through;
  }
  // a dismissed insight returns when its estimate moved past its threshold, or it replicated
  for (const i of s.insights) {
    if (i.hold?.kind !== "dismissed" || i.found.snapshot === ctx.snapshot) continue;
    const ev = i.history.at(-1);
    if (!ev || ev.snapshot !== ctx.snapshot || i.status === "retired") continue;
    const h = i.hold;
    const moved = ev.full ? Math.abs(ev.full.estimate - h.estimate) : 0;
    const replicatedNow = i.status === "replicated" && !h.wasReplicated;
    if (moved > ev.threshold || replicatedNow) {
      const { column: c, unit: u } = i.outcome;
      const why = replicatedNow
        ? "It came back because it replicated on weeks that were not used to find it."
        : `It came back because its estimate moved from ${delta(c, u, h.estimate)} to ${delta(c, u, ev.full!.estimate)}, more than your threshold of ${amount(c, u, ev.threshold)}.`;
      i.hold = null;
      i.transitions.push({ at: ctx.at, snapshot: ctx.snapshot, from: "dismissed", to: i.status, cause: "returned", reason: why, evidence: ev.full ? structuredClone(ev.full) : null });
      i.changedAtImport = importNo;
    }
  }
  s.evaluated.push({ snapshot: ctx.snapshot, at: ctx.at, through });
  s.lastMonday = isoDate(newest);
  return s;
}

function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

/** Fills each test's q over its whole family and the family's size. */
function finishFamily(family: Test[]): void {
  const q = familyQ(family.map((t) => t.estimate.p));
  family.forEach((t, i) => {
    t.q = q[i]!;
    t.familySize = family.length;
  });
}

/**
 * A change candidate's q: the newest week's family as scanned now, with its own column's test
 * replaced by its estimate over all its weeks. With no week scanned at this import (an import less
 * than a week after the last), its first family's size, the other tests counted at p = 1.
 */
function requote(tests: Test[], i: StoredInsight, est: InsightEstimate): number {
  const fams = tests.filter((t) => t.kind === "change");
  const newestFamily = fams.length ? fams[fams.length - 1]!.family : null;
  const family = fams.filter((t) => t.family === newestFamily);
  const at = family.findIndex((t) => t.column === i.outcome.column);
  const ps = family.map((t) => t.estimate.p);
  if (at >= 0) ps[at] = est.p;
  else ps.unshift(est.p);
  while (ps.length < i.familySize) ps.push(1);
  return familyQ(ps)[Math.max(at, 0)]!;
}

function candidateOf(key: string, family: string, familySize: number, e: InsightEstimate, q: number, threshold: number, holdout: HoldoutLook[], from = e.from, to = e.to): GateCandidate {
  const weeks = Math.max(0, Math.floor((parseIsoDate(to) - parseIsoDate(from) + 1) / 7));
  return { key, family, familySize, estimate: e.estimate, low: e.low, high: e.high, p: e.p, q, found: { from, to, weeks }, threshold, holdout };
}

function show(i: StoredInsight, ctx: EvaluateContext, through: IsoDate, newest: number, d: GateDecision, m: Measured, importNo: number): void {
  i.shown = { snapshot: ctx.snapshot, at: ctx.at, through, monday: isoDate(newest) };
  record(i, ctx, through, m, d, "shown", shownWords(i, d, m.threshold), importNo, m.full);
}

/** Appends an evaluation and, when what the inbox shows changes, a transition. */
function record(i: StoredInsight, ctx: EvaluateContext, through: IsoDate, m: Measured, d: GateDecision | null, status: InsightStatus, reason: string, importNo: number, evidence: InsightEstimate | null): void {
  const from = i.evaluations ? stateOf(i) : null;
  const was = i.status;
  i.status = status;
  i.history.push({ at: ctx.at, snapshot: ctx.snapshot, through, full: m.full, holdout: m.holdout, recent: m.recent, threshold: m.threshold, gate: d ? gateWords(d) : null, status, reason });
  if (i.history.length > HISTORY_KEEP) i.history.splice(0, i.history.length - HISTORY_KEEP);
  i.evaluations++;
  const to = stateOf(i);
  // under a dismissal or a snooze the inbox shows the same thing; the evaluations keep the status
  if (from !== to) {
    i.transitions.push({ at: ctx.at, snapshot: ctx.snapshot, from, to, cause: "import", reason, evidence: evidence ? structuredClone(evidence) : null });
    i.changedAtImport = importNo;
  }
  if (was !== status && i.hold) i.changedAtImport = importNo;
}

/**
 * The status of a shown insight after an import (NOTES I5):
 * - replicated stays replicated unless the last four weeks rule out a difference as large as the threshold (retired);
 * - the gate's replication makes it replicated;
 * - two or more holdout weeks that rule out a difference as large as the threshold retire it, and so does a holdout of twelve weeks that never replicated;
 * - otherwise supported when the holdout (or, before there is one, all its days) points its way at the threshold, else weakened.
 */
function decide(i: StoredInsight, m: Measured, d: GateDecision | null): { status: InsightStatus; reason: string } {
  const dir = i.direction;
  const { column: c, unit: u } = i.outcome;
  const thr = amount(c, u, m.threshold);
  const said = (e: InsightEstimate) => `${delta(c, u, e.estimate)} (${interval(c, u, e)})`;
  if (i.status === "replicated") {
    if (m.recent && m.recent.weeks >= 3 && farEnd(m.recent, dir) < m.threshold) return { status: "retired", reason: `In the last four weeks it was ${said(m.recent)}, which rules out a difference as large as your threshold of ${thr}.` };
    return { status: "replicated", reason: m.recent ? `It still holds: ${said(m.recent)} in the last four weeks.` : "It still holds; the last four weeks had too few days to check." };
  }
  if (d?.promoted) return { status: "replicated", reason: plainDates(d.words) };
  const h = m.holdout;
  if (h && h.weeks >= RETIRE_WEEKS && farEnd(h, dir) < m.threshold) return { status: "retired", reason: `In the ${weeksWords(h.weeks)} since it was shown it was ${said(h)}, which rules out a difference as large as your threshold of ${thr}.` };
  if (h && h.weeks >= GIVE_UP_WEEKS) return { status: "retired", reason: `It did not reproduce in the ${weeksWords(h.weeks)} since it was shown (${said(h)}).` };
  if (h && h.weeks >= 1) {
    if (dir * h.estimate >= 0.5 * m.threshold) return { status: "supported", reason: `The ${weeksWords(h.weeks)} since it was shown ${h.weeks === 1 ? "points" : "point"} the same way: ${said(h)}. ${h.weeks < MIN_HOLDOUT_WEEKS ? `It is checked for replication once ${weeksWords(MIN_HOLDOUT_WEEKS)} have passed.` : "Not clearly enough yet to count as replicated."}` };
    return { status: "weakened", reason: `The ${weeksWords(h.weeks)} since it was shown ${h.weeks === 1 ? "shows" : "show"} less than your threshold of ${thr} its way: ${said(h)}.` };
  }
  const f = m.full;
  if (f && dir * f.estimate >= m.threshold) return { status: i.status === "shown" ? "shown" : "supported", reason: `The newest data still show it: ${said(f)}. No complete week has passed since it was shown.` };
  return { status: "weakened", reason: f ? `It is now ${said(f)}, less than your threshold of ${thr}.` : "The newest data have too few days to measure it." };
}

/** Ends snoozes whose last day is before `today`. */
export function wakeSnoozes(s: LifecycleState, today: number, at: UtcSeconds, snapshot: SnapshotId | null = null): boolean {
  let woke = false;
  for (const i of s.insights) {
    if (i.hold?.kind !== "snoozed" || parseIsoDate(i.hold.until) >= today) continue;
    const until = i.hold.until;
    i.hold = null;
    i.transitions.push({ at, snapshot, from: "snoozed", to: i.status, cause: "snooze_ended", reason: `Your snooze ended on ${dateWords(until)}.`, evidence: null });
    i.changedAtImport = s.evaluated.length;
    woke = true;
  }
  return woke;
}

// ───────────────────────────────────────────────────────────── what you do

export function dismiss(s: LifecycleState, i: StoredInsight, at: UtcSeconds): void {
  const ev = i.history.at(-1);
  const est = ev?.full?.estimate ?? i.foundEstimate.estimate;
  const threshold = ev?.threshold ?? 0;
  const from = stateOf(i);
  i.hold = { kind: "dismissed", at, estimate: est, threshold, wasReplicated: i.status === "replicated" };
  i.pinned = false;
  const { column: c, unit: u } = i.outcome;
  i.transitions.push({ at, snapshot: null, from, to: "dismissed", cause: "dismiss", reason: `You dismissed it at ${delta(c, u, est)}. It comes back if its estimate moves by more than ${amount(c, u, threshold)}${i.status === "replicated" ? "" : ", or if it replicates"}.`, evidence: ev?.full ? structuredClone(ev.full) : null });
  i.changedAtImport = s.evaluated.length;
}

export function snooze(s: LifecycleState, i: StoredInsight, until: IsoDate, at: UtcSeconds): void {
  const from = stateOf(i);
  i.hold = { kind: "snoozed", at, until };
  i.transitions.push({ at, snapshot: null, from, to: "snoozed", cause: "snooze", reason: `You snoozed it until the end of ${dateWords(until)}.`, evidence: null });
  i.changedAtImport = s.evaluated.length;
}

export function restore(s: LifecycleState, i: StoredInsight, at: UtcSeconds): void {
  const from = stateOf(i);
  i.hold = null;
  i.transitions.push({ at, snapshot: null, from, to: i.status, cause: "restore", reason: "You brought it back.", evidence: null });
  i.changedAtImport = s.evaluated.length;
}
